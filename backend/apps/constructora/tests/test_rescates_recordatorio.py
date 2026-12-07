"""Recordatorio al comprador antes del vencimiento (R6): diario, apagado por defecto, por los canales
del proyecto, sin repetir por (cuota, canal) y sin enviar nada a la red (correo en memoria, Meta simulado)."""
from datetime import timedelta
from decimal import Decimal as D

import pytest
from django.core.cache import cache
from django.db.models import F

from apps.constructora import notifications
from apps.constructora.models import ConstructoraSettings, PlanItem, Project, Sale, SaleNotification
from apps.constructora.tasks import send_due_reminders as send_due_reminders_task
from apps.tenants.models import Tenant

from .test_notifications import (  # noqa: F401 — fixtures y ayudas compartidas
    BASE,
    PHONE_ID,
    TOKEN,
    WABA,
    _canal,
    _nueva_venta,
    meta_envios,
    venta,
)


@pytest.fixture(autouse=True)
def _cache_limpia():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def wa_recordatorio(tenant_schema):
    from apps.communications.models import WhatsAppTemplate

    Tenant.objects.filter(pk=tenant_schema.pk).update(
        whatsapp_phone_id=PHONE_ID, whatsapp_token=TOKEN, whatsapp_business_account_id=WABA,
        enable_whatsapp_reminders=True,
    )
    WhatsAppTemplate.objects.update_or_create(
        name='crediflux_venta_recordatorio', language='es',
        defaults={'key': 'venta_recordatorio', 'status': 'APPROVED'},
    )
    return Tenant.objects.get(pk=tenant_schema.pk)


def _ajustes(**campos):
    obj, _ = ConstructoraSettings.objects.get_or_create(singleton=1)
    for campo, valor in campos.items():
        setattr(obj, campo, valor)
    obj.save()
    return obj


def _cuota(venta, n):
    """La cuota número `n` (1-based) del plan."""
    return venta.items.filter(kind=PlanItem.Kind.CUOTA).order_by('order')[n - 1]


def _hoy_para(item, dias=3):
    return item.due_date - timedelta(days=dias)


def _registros(**filtros):
    return SaleNotification.objects.filter(kind='recordatorio', **filtros)


def test_apagado_por_defecto_no_envia_ni_registra(venta, mailoutbox):
    _canal(venta, 'email')
    cuota = _cuota(venta, 7)
    assert notifications.send_due_reminders(today=_hoy_para(cuota)) == {'sent': 0, 'skipped': 0, 'failed': 0}
    assert len(mailoutbox) == 0 and not _registros().exists()
    assert ConstructoraSettings.objects.filter(singleton=1).first() is None  # ni siquiera crea la fila


def test_avisa_la_cuota_que_vence_en_3_dias_y_no_la_de_2_ni_la_de_4(venta, mailoutbox):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    cuota = _cuota(venta, 7)
    for dias in (2, 4):
        assert notifications.send_due_reminders(today=cuota.due_date - timedelta(days=dias))['sent'] == 0
    assert len(mailoutbox) == 0
    assert notifications.send_due_reminders(today=_hoy_para(cuota)) == {'sent': 1, 'skipped': 0, 'failed': 0}
    assert len(mailoutbox) == 1
    m = mailoutbox[0]
    assert m.to == ['laura@correo.do']
    assert 'Cuota 7 / 40' in m.body and 'US$ 511.84' in m.body
    assert 'Gabriel III · Ed. 3 · 302' in m.body
    for codigo in ('USD', 'DOP'):
        assert codigo not in m.body and codigo not in m.subject
    aviso = _registros().get()
    assert (aviso.channel, aviso.status, aviso.item, aviso.sale, aviso.payment) == (
        'email', 'enviado', cuota, venta, None)


def test_respeta_reminder_days(venta, mailoutbox):
    _ajustes(reminder_enabled=True, reminder_days=5)
    _canal(venta, 'email')
    cuota = _cuota(venta, 7)
    assert notifications.send_due_reminders(today=_hoy_para(cuota, 3))['sent'] == 0
    assert notifications.send_due_reminders(today=_hoy_para(cuota, 5))['sent'] == 1


def test_por_correo_y_whatsapp(venta, wa_recordatorio, meta_envios, mailoutbox):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'ambos')
    cuota = _cuota(venta, 7)
    assert notifications.send_due_reminders(today=_hoy_para(cuota)) == {'sent': 2, 'skipped': 0, 'failed': 0}
    assert len(mailoutbox) == 1 and len(meta_envios) == 1
    envio = meta_envios[0]
    assert envio['name'] == 'crediflux_venta_recordatorio'
    assert 'Cuota 7 / 40' in envio['values'] and 'US$ 511.84' in envio['values']
    assert not any('USD' in v for v in envio['values'])
    assert {r.channel for r in _registros(status='enviado')} == {'email', 'whatsapp'}


def test_segunda_corrida_el_mismo_dia_no_repite(venta, wa_recordatorio, meta_envios, mailoutbox):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'ambos')
    hoy = _hoy_para(_cuota(venta, 7))
    notifications.send_due_reminders(today=hoy)
    assert notifications.send_due_reminders(today=hoy) == {'sent': 0, 'skipped': 2, 'failed': 0}
    assert len(mailoutbox) == 1 and len(meta_envios) == 1 and _registros().count() == 2


def test_un_canal_omitido_o_fallido_no_bloquea_el_reintento_del_mismo_dia(venta, mailoutbox, monkeypatch):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'ambos')  # sin credenciales de WhatsApp: ese canal queda omitido
    hoy = _hoy_para(_cuota(venta, 7))
    assert notifications.send_due_reminders(today=hoy) == {'sent': 1, 'skipped': 1, 'failed': 0}
    assert _registros(channel='whatsapp').get().status == 'omitido'
    # El correo ya salió y no se repite; el canal omitido se intenta otra vez.
    assert notifications.send_due_reminders(today=hoy) == {'sent': 0, 'skipped': 2, 'failed': 0}
    assert len(mailoutbox) == 1 and _registros(channel='whatsapp').count() == 2


def test_un_fallo_de_envio_queda_fallido_y_se_reintenta_solo_si_la_fecha_coincide(venta, mailoutbox, monkeypatch):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    cuota = _cuota(venta, 7)
    hoy = _hoy_para(cuota)
    monkeypatch.setattr(notifications, '_send_email', lambda *a, **k: ('fallido', 'laura@correo.do', 'SMTPError: caído'))
    assert notifications.send_due_reminders(today=hoy) == {'sent': 0, 'skipped': 0, 'failed': 1}
    assert _registros().get().status == 'fallido'
    monkeypatch.undo()
    # Al día siguiente la fecha ya no coincide: no hay reintento retroactivo.
    assert notifications.send_due_reminders(today=hoy + timedelta(days=1)) == {'sent': 0, 'skipped': 0, 'failed': 0}
    assert len(mailoutbox) == 0
    # El mismo día sí se reintenta.
    assert notifications.send_due_reminders(today=hoy)['sent'] == 1
    assert len(mailoutbox) == 1


def test_cuota_pagada_no_avisa_y_la_parcial_avisa_por_el_pendiente(venta, mailoutbox):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    pagada, parcial = _cuota(venta, 7), _cuota(venta, 8)
    PlanItem.objects.filter(pk=pagada.pk).update(paid_amount=pagada.amount, status='pagado')
    PlanItem.objects.filter(pk=parcial.pk).update(paid_amount=D('200.00'), status='parcial')
    assert notifications.send_due_reminders(today=_hoy_para(pagada))['sent'] == 0
    assert notifications.send_due_reminders(today=_hoy_para(parcial))['sent'] == 1
    assert 'US$ 311.84' in mailoutbox[0].body and 'Cuota 8 / 40' in mailoutbox[0].body


def test_venta_o_proyecto_con_avisos_apagados_no_avisa_ni_registra(venta, mailoutbox):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    hoy = _hoy_para(_cuota(venta, 7))
    Sale.objects.filter(pk=venta.pk).update(notify_buyer=False)
    assert notifications.send_due_reminders(today=hoy) == {'sent': 0, 'skipped': 0, 'failed': 0}
    Sale.objects.filter(pk=venta.pk).update(notify_buyer=True)
    Project.objects.filter(pk=venta.unit.building.project_id).update(notify_buyer=False)
    assert notifications.send_due_reminders(today=hoy) == {'sent': 0, 'skipped': 0, 'failed': 0}
    assert len(mailoutbox) == 0 and not _registros().exists()


@pytest.mark.parametrize('estado', ['cancelada', 'entregada', 'borrador'])
def test_venta_que_no_esta_viva_no_avisa(venta, mailoutbox, estado):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    Sale.objects.filter(pk=venta.pk).update(status=estado)
    assert notifications.send_due_reminders(today=_hoy_para(_cuota(venta, 7)))['sent'] == 0
    assert len(mailoutbox) == 0 and not _registros().exists()


def test_la_venta_activa_tambien_avisa(venta, mailoutbox):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    Sale.objects.filter(pk=venta.pk).update(status='activa')
    assert notifications.send_due_reminders(today=_hoy_para(_cuota(venta, 7)))['sent'] == 1


def test_la_entrega_nunca_se_avisa(venta, mailoutbox):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    entrega = venta.items.get(kind=PlanItem.Kind.ENTREGA)
    assert notifications.send_due_reminders(today=_hoy_para(entrega))['sent'] == 0


def test_la_tarea_recorre_los_tenants_con_el_modulo_y_el_recordatorio_encendido(venta, mailoutbox):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    cuota = _cuota(venta, 7)
    assert send_due_reminders_task.run(today=_hoy_para(cuota).isoformat()) == {'sent': 1, 'skipped': 0, 'failed': 0}
    assert len(mailoutbox) == 1


def test_la_tarea_salta_el_tenant_con_el_recordatorio_apagado(venta, mailoutbox):
    _canal(venta, 'email')
    assert send_due_reminders_task.run(today=_hoy_para(_cuota(venta, 7)).isoformat()) == {
        'sent': 0, 'skipped': 0, 'failed': 0}
    assert len(mailoutbox) == 0


@pytest.mark.parametrize('campos', [{'is_active': False}, {'provisioning_pending': True}])
def test_la_tarea_no_toca_un_tenant_inactivo_o_pendiente(venta, tenant, mailoutbox, campos):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    Tenant.objects.filter(pk=tenant.pk).update(**campos)  # la transacción del test lo deshace
    assert send_due_reminders_task.run(today=_hoy_para(_cuota(venta, 7)).isoformat()) == {
        'sent': 0, 'skipped': 0, 'failed': 0}
    assert len(mailoutbox) == 0


def test_la_tarea_corre_en_la_zona_del_tenant(venta, tenant, monkeypatch):
    from django.utils import timezone

    zonas = []
    monkeypatch.setattr(
        notifications, 'send_due_reminders',
        lambda today=None: zonas.append(str(timezone.get_current_timezone())) or {'sent': 0, 'skipped': 0, 'failed': 0},
    )
    Tenant.objects.filter(pk=tenant.pk).update(timezone='Asia/Tokyo')  # la transacción del test lo deshace
    send_due_reminders_task.run()
    assert zonas == ['Asia/Tokyo']


def test_la_tarea_sigue_si_un_tenant_falla(venta, mailoutbox, monkeypatch):
    _ajustes(reminder_enabled=True)

    def roto(today=None):
        raise RuntimeError('datos del comprador: Laura')

    monkeypatch.setattr(notifications, 'send_due_reminders', roto)
    assert send_due_reminders_task.run() == {'sent': 0, 'skipped': 0, 'failed': 0}


def test_la_tarea_no_pone_datos_del_comprador_en_el_log(venta, caplog, monkeypatch):
    _ajustes(reminder_enabled=True)

    def roto(today=None):
        raise RuntimeError('Laura Peña laura@correo.do')

    monkeypatch.setattr(notifications, 'send_due_reminders', roto)
    send_due_reminders_task.run()
    assert 'Laura' not in caplog.text and 'laura@correo.do' not in caplog.text


# ---------------------------------------------------------------------------
# API: lista de avisos, ajustes y next_reminder
# ---------------------------------------------------------------------------


def test_la_lista_de_avisos_trae_item_y_etiqueta(venta, auth_client, mailoutbox):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    cuota = _cuota(venta, 7)
    notifications.send_due_reminders(today=_hoy_para(cuota))
    filas = auth_client.get(f'{BASE}/sales/{venta.pk}/notifications/').json()
    fila = next(f for f in filas if f['kind'] == 'recordatorio')
    assert fila['item'] == str(cuota.pk) and fila['item_label'] == 'Cuota 7 / 40'
    assert {'id', 'sale', 'payment', 'payment_number', 'kind', 'channel', 'status', 'to', 'detail',
            'created_by', 'created_at'} <= set(fila)


def test_los_avisos_sin_cuota_llevan_item_nulo(venta, auth_client):
    notifications.send_balance(venta, channels=['email'], user=None)
    fila = auth_client.get(f'{BASE}/sales/{venta.pk}/notifications/').json()[0]
    assert fila['item'] is None and fila['item_label'] is None


def test_ajustes_exponen_y_validan_los_dos_campos(auth_client, constructora_on):
    datos = auth_client.get(f'{BASE}/settings/').json()
    assert datos['reminder_enabled'] is False and datos['reminder_days'] == 3
    r = auth_client.patch(f'{BASE}/settings/', {'reminder_enabled': True, 'reminder_days': 7}, format='json')
    assert r.status_code == 200 and r.json()['reminder_days'] == 7 and r.json()['reminder_enabled'] is True
    for malo in (0, 16, 20, -1):
        assert auth_client.patch(f'{BASE}/settings/', {'reminder_days': malo}, format='json').status_code == 400
    assert ConstructoraSettings.objects.get(singleton=1).reminder_days == 7


def test_next_reminder_del_detalle(venta, auth_client):
    def detalle():
        return auth_client.get(f'{BASE}/sales/{venta.pk}/').json()

    assert detalle()['next_reminder'] is None  # apagado en el tenant
    _ajustes(reminder_enabled=True)
    proximo = detalle()['next_reminder']
    assert set(proximo) == {'item', 'item_label', 'date'}
    # El próximo es el primer ítem cobrable cuya fecha de aviso (3 días antes) todavía no pasó.
    hoy = notifications.timezone.localdate()
    candidatos = [
        i for i in venta.items.exclude(kind=PlanItem.Kind.ENTREGA).order_by('due_date', 'order')
        if i.due_date - timedelta(days=3) >= hoy
    ]
    esperado = candidatos[0]
    assert proximo['item'] == str(esperado.pk)
    assert proximo['date'] == (esperado.due_date - timedelta(days=3)).isoformat()
    _canal(venta, 'email')
    Project.objects.filter(pk=venta.unit.building.project_id).update(notify_buyer=False)
    assert detalle()['next_reminder'] is None
    Project.objects.filter(pk=venta.unit.building.project_id).update(notify_buyer=True)
    Sale.objects.filter(pk=venta.pk).update(notify_buyer=False)
    assert detalle()['next_reminder'] is None
    Sale.objects.filter(pk=venta.pk).update(notify_buyer=True, status='cancelada')
    assert detalle()['next_reminder'] is None
    Sale.objects.filter(pk=venta.pk).update(status='separada')
    ConstructoraSettings.objects.filter(singleton=1).update(reminder_enabled=False)
    assert detalle()['next_reminder'] is None


def test_next_reminder_es_nulo_si_no_queda_nada_pendiente(venta, auth_client):
    _ajustes(reminder_enabled=True)
    PlanItem.objects.filter(sale=venta).update(paid_amount=F('amount'), status='pagado')
    assert auth_client.get(f'{BASE}/sales/{venta.pk}/').json()['next_reminder'] is None


def test_la_lista_de_ventas_no_suma_consultas_por_el_recordatorio(venta, auth_client):
    from django.db import connection as con
    from django.test.utils import CaptureQueriesContext

    with CaptureQueriesContext(con) as sin:
        auth_client.get(f'{BASE}/sales/')
    _ajustes(reminder_enabled=True)
    with CaptureQueriesContext(con) as con_recordatorio:
        auth_client.get(f'{BASE}/sales/')
    assert len(con_recordatorio) == len(sin)
    assert 'next_reminder' not in auth_client.get(f'{BASE}/sales/').json()['results'][0]


# ---------------------------------------------------------------------------
# Reclamo antes de enviar (corridas superpuestas) y next_reminder tras el envío
# ---------------------------------------------------------------------------


def test_con_el_reclamo_tomado_no_envia_ni_registra(venta, mailoutbox):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    cuota = _cuota(venta, 7)
    hoy = _hoy_para(cuota)
    assert notifications.claim_reminder(venta.pk, cuota.pk, 'email', hoy)
    assert notifications.send_due_reminders(today=hoy) == {'sent': 0, 'skipped': 1, 'failed': 0}
    assert len(mailoutbox) == 0 and not _registros().exists()


def test_corridas_superpuestas_envian_una_sola_vez(venta, mailoutbox, monkeypatch):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    hoy = _hoy_para(_cuota(venta, 7))
    original = notifications._send_email
    anidado = []

    def enviando(*args, **kwargs):
        if not anidado:  # mientras la primera corrida envía, arranca la segunda
            anidado.append(notifications.send_due_reminders(today=hoy))
        return original(*args, **kwargs)

    monkeypatch.setattr(notifications, '_send_email', enviando)
    primera = notifications.send_due_reminders(today=hoy)
    assert anidado == [{'sent': 0, 'skipped': 1, 'failed': 0}]
    assert primera['sent'] == 1
    assert len(mailoutbox) == 1 and _registros().count() == 1


def test_tras_un_fallido_se_suelta_el_reclamo_y_otra_corrida_reintenta(venta, mailoutbox, monkeypatch):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    cuota = _cuota(venta, 7)
    hoy = _hoy_para(cuota)
    monkeypatch.setattr(notifications, '_send_email', lambda *a, **k: ('fallido', 'laura@correo.do', 'caído'))
    assert notifications.send_due_reminders(today=hoy)['failed'] == 1
    assert cache.add(notifications.reminder_claim_key(venta.pk, cuota.pk, 'email', hoy), 1)  # sin reclamo
    cache.delete(notifications.reminder_claim_key(venta.pk, cuota.pk, 'email', hoy))
    monkeypatch.undo()
    assert notifications.send_due_reminders(today=hoy)['sent'] == 1
    assert len(mailoutbox) == 1


def test_un_enviado_en_bd_no_se_repite_aunque_se_vacie_el_cache(venta, mailoutbox):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    hoy = _hoy_para(_cuota(venta, 7))
    notifications.send_due_reminders(today=hoy)
    cache.clear()
    assert notifications.send_due_reminders(today=hoy) == {'sent': 0, 'skipped': 1, 'failed': 0}
    assert len(mailoutbox) == 1


def test_next_reminder_salta_la_cuota_ya_avisada_por_todos_los_canales(venta, auth_client, mailoutbox):
    _ajustes(reminder_enabled=True)
    _canal(venta, 'email')
    hoy = notifications.timezone.localdate()
    candidata = next(
        i for i in venta.items.exclude(kind=PlanItem.Kind.ENTREGA).order_by('due_date', 'order')
        if i.due_date - timedelta(days=3) >= hoy
    )
    assert auth_client.get(f'{BASE}/sales/{venta.pk}/').json()['next_reminder']['item'] == str(candidata.pk)
    # Ya se avisó por correo (el único canal del proyecto): el próximo es otro.
    SaleNotification.objects.create(
        sale=venta, item=candidata, kind='recordatorio', channel='email', status='enviado', to='x@y.do',
    )
    siguiente = auth_client.get(f'{BASE}/sales/{venta.pk}/').json()['next_reminder']
    assert siguiente['item'] != str(candidata.pk)
    # Con un canal más aplicable y sin enviar por él, la cuota sigue siendo la próxima.
    _canal(venta, 'ambos')
    assert auth_client.get(f'{BASE}/sales/{venta.pk}/').json()['next_reminder']['item'] == str(candidata.pk)
