"""Avisos al comprador: confirmación del pago (correo con el balance en PDF y/o WhatsApp) y
envío del balance a mano.

Un aviso nunca tumba ni revierte el pago: se encola con `transaction.on_commit` y cada canal
queda registrado (`SaleNotification`) como `enviado`, `omitido` (con el motivo) o `fallido`
(con el error). Nada sale a la red: correo en memoria y Meta simulado con `monkeypatch`.
"""
import smtplib
from datetime import date
from decimal import Decimal as D

import pytest
from django.core.mail import EmailMessage
from django.db import connection
from django.utils import timezone
from djmoney.money import Money
from rest_framework.test import APIClient

from apps.audit.models import AuditLog
from apps.cashbox.models import BankAccount, CashRegister, CashSession
from apps.constructora import notifications
from apps.constructora.models import Project, Sale, SaleNotification, SalePayment
from apps.constructora.notifications import channels_for, notify_payment, send_balance
from apps.constructora.payments import confirm_deposit, register_payment, void_payment
from apps.constructora.plan import build_plan
from apps.constructora.sales import create_sale
from apps.core.models import ReferenceRate
from apps.tenants.models import Tenant
from tests.factories import BuildingFactory, CustomerFactory, ProjectFactory, UnitFactory

BASE = '/api/constructora'
HOST = 'tenant.test.localhost'
WABA = '4687006278248765'
PHONE_ID = '1256661814204576'
TOKEN = 'token-secreto-de-prueba'
TASA_VENTA = D('61.1019')
UNIDAD = 'Gabriel III · Ed. 3 · 302'


def _hoy():
    return timezone.localdate()


def _lineas():
    """133,894.00 al 25 %: 1,000 + 2,000 + 2 × 5,000 y 40 cuotas de 511.84."""
    return build_plan(
        price=D('133894.00'), initial_pct=D('25'), reservation=D('1000'), signing=D('2000'),
        extras=[(date(2027, 6, 15), D('5000')), (date(2027, 12, 15), D('5000'))],
        installments=40, first_due=date(2026, 9, 30), reservation_date=date(2026, 6, 1),
        signing_date=date(2026, 8, 1), delivery_date=date(2029, 1, 31),
    )


def _nueva_venta(user, *, currency='USD', **project):
    proyecto = ProjectFactory(currency=currency, name='Gabriel III', **project)
    unidad = UnitFactory(building=BuildingFactory(project=proyecto, name='Ed. 3'), number='302',
                         list_price=D('133894.00'))
    cliente = CustomerFactory(first_name='Laura', last_name='Peña', email='laura@correo.do',
                              phone='+18095550142')
    return create_sale(
        customer=cliente, unit=unidad, seller=user, agreed_price=D('133894.00'),
        initial_pct=D('25'), lines=_lineas(), reservation_date=date(2026, 6, 1), user=user,
    )


@pytest.fixture
def venta(constructora_on, tenant_schema, admin_user):
    return _nueva_venta(admin_user)


@pytest.fixture
def turno(tenant_schema, admin_user):
    caja = CashRegister.objects.create(name='Caja principal', code='CAJA-01')
    return CashSession.objects.create(register=caja, cashier=admin_user, opening_balance=Money(D('0'), 'DOP'))


@pytest.fixture
def cuenta_usd(tenant_schema):
    return BankAccount.objects.create(bank_name='Banco Popular', name='Operativa US$', number_last4='1234',
                                      currency='USD')


@pytest.fixture
def tasa(tenant_schema):
    return ReferenceRate.objects.create(date=_hoy(), buy=D('60.6460'), sell=TASA_VENTA)


@pytest.fixture
def wa_tenant(tenant_schema):
    """El tenant con credenciales de WhatsApp y las dos plantillas de la venta aprobadas."""
    from apps.communications.models import WhatsAppTemplate

    Tenant.objects.filter(pk=tenant_schema.pk).update(
        whatsapp_phone_id=PHONE_ID, whatsapp_token=TOKEN, whatsapp_business_account_id=WABA,
        enable_whatsapp_reminders=True,
    )
    for key in ('venta_pago_recibido', 'venta_balance'):
        WhatsAppTemplate.objects.update_or_create(
            name=f'crediflux_{key}', language='es', defaults={'key': key, 'status': 'APPROVED'},
        )
    return Tenant.objects.get(pk=tenant_schema.pk)


@pytest.fixture
def meta_envios(monkeypatch):
    from apps.communications import meta_whatsapp

    envios = []

    def falso(phone_id, token, to, name, language, components):
        envios.append({'to': to, 'name': name, 'values': [p['text'] for p in components[0]['parameters']]})
        return f'wamid.{len(envios)}'

    monkeypatch.setattr(meta_whatsapp, 'send_template', falso)
    return envios


def _canal(venta, channel):
    Project.objects.filter(pk=venta.unit.building.project_id).update(notify_channel=channel)


def _pago_caja(venta, user, usd='511.84'):
    """Efectivo en RD$ que, a la tasa de venta, aplica exacto `usd` dólares."""
    pesos = (D(usd) * TASA_VENTA).quantize(D('0.01'))
    return register_payment(
        sale=venta, amount=Money(pesos, 'DOP'), date=_hoy(), method='cash', destination='caja',
        bank_account=None, reference='', rate=TASA_VENTA, item_ids=None, user=user,
    )


def _pago_banco(venta, user, cuenta, monto='511.84'):
    return register_payment(
        sale=venta, amount=Money(D(monto), 'USD'), date=_hoy(), method='transfer', destination='banco',
        bank_account=cuenta, reference='TRX-1', rate=None, item_ids=None, user=user,
    )


def _cliente(user):
    client = APIClient(HTTP_HOST=HOST)
    client.force_authenticate(user=user)
    client.user = user
    return client


# ---------------------------------------------------------------------------
# Aviso automático del pago
# ---------------------------------------------------------------------------


def test_pago_en_caja_avisa_por_correo_con_el_balance_adjunto(venta, admin_user, turno, tasa,
                                                             django_capture_on_commit_callbacks, mailoutbox):
    _canal(venta, 'email')
    with django_capture_on_commit_callbacks(execute=True):
        pago = _pago_caja(venta, admin_user)
    tenant = Tenant.objects.get(schema_name=connection.schema_name)
    assert len(mailoutbox) == 1
    m = mailoutbox[0]
    assert m.to == ['laura@correo.do'] and m.reply_to == [tenant.email]
    assert m.subject == f'Recibimos su pago — {UNIDAD}'
    assert m.attachments[0][0] == f'balance-{venta.number}.pdf'
    assert m.attachments[0][1].startswith(b'%PDF') and m.attachments[0][2] == 'application/pdf'
    # Recibido en pesos, aplicado y lo que falta en dólares (la moneda de la venta).
    assert 'RD$ 31,274.40' in m.body and 'US$ 511.84' in m.body
    assert pago.number in m.body and 'US$ 32,961.66' in m.body
    assert tenant.business_name in m.body and 'CrediFlux' not in m.body
    for codigo in ('USD', 'DOP'):
        assert codigo not in m.body and codigo not in m.subject
    aviso = SaleNotification.objects.get(channel='email')
    assert (aviso.status, aviso.kind, aviso.to, aviso.payment, aviso.sale) == (
        'enviado', 'pago', 'laura@correo.do', pago, venta)
    assert aviso.created_by == admin_user


def test_pago_a_banco_no_avisa_hasta_confirmar(venta, admin_user, cuenta_usd,
                                              django_capture_on_commit_callbacks, mailoutbox):
    _canal(venta, 'email')
    with django_capture_on_commit_callbacks(execute=True):
        pago = _pago_banco(venta, admin_user, cuenta_usd)
    assert len(mailoutbox) == 0 and not SaleNotification.objects.exists()
    with django_capture_on_commit_callbacks(execute=True):
        confirm_deposit(pago, admin_user)
    assert len(mailoutbox) == 1
    assert 'US$ 511.84' in mailoutbox[0].body
    assert SaleNotification.objects.get().payment == pago


def test_anular_no_avisa(venta, admin_user, turno, tasa, django_capture_on_commit_callbacks, mailoutbox):
    _canal(venta, 'email')
    with django_capture_on_commit_callbacks(execute=True):
        pago = _pago_caja(venta, admin_user)
    assert len(mailoutbox) == 1
    with django_capture_on_commit_callbacks(execute=True):
        void_payment(pago, reason='Error de digitación', authorizer=admin_user, user=admin_user)
    assert len(mailoutbox) == 1 and SaleNotification.objects.count() == 1
    assert SalePayment.objects.get(pk=pago.pk).status == 'anulado'


def test_pago_anulado_antes_de_la_tarea_no_avisa(venta, admin_user, turno, tasa,
                                                django_capture_on_commit_callbacks, mailoutbox):
    _canal(venta, 'ambos')
    with django_capture_on_commit_callbacks(execute=False) as callbacks:
        pago = _pago_caja(venta, admin_user)
    void_payment(pago, reason='Error', authorizer=admin_user, user=admin_user)
    for callback in callbacks:
        callback()  # la tarea corre después de la anulación
    assert len(mailoutbox) == 0 and not SaleNotification.objects.exists()


def test_proyecto_con_aviso_apagado_no_envia_ni_registra(venta, admin_user, turno, tasa, wa_tenant, meta_envios,
                                                         django_capture_on_commit_callbacks, mailoutbox):
    Project.objects.filter(pk=venta.unit.building.project_id).update(notify_buyer=False)
    venta.refresh_from_db()
    assert channels_for(Sale.objects.select_related('unit__building__project').get(pk=venta.pk)) == []
    with django_capture_on_commit_callbacks(execute=True):
        _pago_caja(venta, admin_user)
    assert len(mailoutbox) == 0 and meta_envios == [] and not SaleNotification.objects.exists()


def test_venta_con_aviso_apagado_no_envia(venta, admin_user, turno, tasa, wa_tenant, meta_envios,
                                         django_capture_on_commit_callbacks, mailoutbox):
    Sale.objects.filter(pk=venta.pk).update(notify_buyer=False)
    with django_capture_on_commit_callbacks(execute=True):
        _pago_caja(venta, admin_user)
    assert len(mailoutbox) == 0 and meta_envios == [] and not SaleNotification.objects.exists()


def test_canales_segun_el_proyecto(venta):
    venta = Sale.objects.select_related('unit__building__project').get(pk=venta.pk)
    assert channels_for(venta) == ['email', 'whatsapp']  # por defecto: ambos
    for canal, esperado in (('email', ['email']), ('whatsapp', ['whatsapp'])):
        venta.unit.building.project.notify_channel = canal
        assert channels_for(venta) == esperado


def test_canal_solo_whatsapp_no_manda_correo(venta, admin_user, turno, tasa, wa_tenant, meta_envios,
                                            django_capture_on_commit_callbacks, mailoutbox):
    _canal(venta, 'whatsapp')
    with django_capture_on_commit_callbacks(execute=True):
        _pago_caja(venta, admin_user)
    assert len(mailoutbox) == 0
    assert len(meta_envios) == 1
    aviso = SaleNotification.objects.get()
    assert (aviso.channel, aviso.status, aviso.to) == ('whatsapp', 'enviado', '18095550142')


def test_ambos_canales_avisan_por_los_dos(venta, admin_user, turno, tasa, wa_tenant, meta_envios,
                                         django_capture_on_commit_callbacks, mailoutbox):
    with django_capture_on_commit_callbacks(execute=True):
        _pago_caja(venta, admin_user)
    assert len(mailoutbox) == 1 and len(meta_envios) == 1
    assert sorted(SaleNotification.objects.values_list('channel', 'status')) == [
        ('email', 'enviado'), ('whatsapp', 'enviado')]


def test_whatsapp_envia_la_plantilla_con_7_valores(venta, admin_user, cuenta_usd, wa_tenant, meta_envios,
                                                   django_capture_on_commit_callbacks):
    _canal(venta, 'whatsapp')
    pago = _pago_banco(venta, admin_user, cuenta_usd)
    with django_capture_on_commit_callbacks(execute=True):
        confirm_deposit(pago, admin_user)
    envio = meta_envios[0]
    assert envio['name'] == 'crediflux_venta_pago_recibido' and envio['to'] == '18095550142'
    values = envio['values']
    assert len(values) == 7
    assert values[0] == 'Laura' and values[1] == wa_tenant.business_name
    assert values[2] == 'US$ 511.84'
    assert values[3] == notifications.fmt_long_date(_hoy())
    assert values[4] == UNIDAD and values[5] == pago.number
    assert values[6] == 'US$ 32,961.66'
    assert all('USD' not in v and 'DOP' not in v for v in values)


def test_valores_de_whatsapp_se_sanean(venta, admin_user, cuenta_usd, wa_tenant, meta_envios):
    _canal(venta, 'whatsapp')
    venta.customer.__class__.objects.filter(pk=venta.customer_id).update(first_name='Laura\n\n  María\t')
    pago = _pago_banco(venta, admin_user, cuenta_usd)
    connection.set_tenant(wa_tenant)
    notify_payment(pago)
    assert meta_envios[0]['values'][0] == 'Laura María'


def test_pago_en_pesos_a_proyecto_en_dolares_muestra_las_dos_monedas(venta, admin_user, turno, tasa,
                                                                     django_capture_on_commit_callbacks,
                                                                     mailoutbox):
    _canal(venta, 'email')
    with django_capture_on_commit_callbacks(execute=True):
        register_payment(
            sale=venta, amount=Money(D('31990.00'), 'DOP'), date=_hoy(), method='cash', destination='caja',
            bank_account=None, reference='', rate=TASA_VENTA, item_ids=None, user=admin_user,
        )
    body = mailoutbox[0].body
    assert 'RD$ 31,990.00' in body  # lo recibido, en su moneda
    aplicado = (D('31990.00') / TASA_VENTA).quantize(D('0.01'))
    assert f'US$ {aplicado:,.2f}' in body  # lo aplicado, en la moneda de la venta
    falta = D('33473.50') - aplicado
    assert f'US$ {falta:,.2f}' in body


def test_pago_en_la_moneda_de_la_venta_no_repite_el_monto_aplicado(constructora_on, tenant_schema, admin_user,
                                                                    turno, django_capture_on_commit_callbacks,
                                                                    mailoutbox):
    venta_rd = _nueva_venta(admin_user, currency='DOP', notify_channel='email')
    with django_capture_on_commit_callbacks(execute=True):
        register_payment(
            sale=venta_rd, amount=Money(D('1000.00'), 'DOP'), date=_hoy(), method='cash', destination='caja',
            bank_account=None, reference='', rate=None, item_ids=None, user=admin_user,
        )
    body = mailoutbox[0].body
    assert 'RD$ 1,000.00' in body and 'aplicado' not in body.lower()
    assert 'US$' not in body


def test_cliente_sin_correo_queda_omitido(venta, admin_user, turno, tasa,
                                          django_capture_on_commit_callbacks, mailoutbox):
    _canal(venta, 'email')
    venta.customer.__class__.objects.filter(pk=venta.customer_id).update(email='')
    with django_capture_on_commit_callbacks(execute=True):
        _pago_caja(venta, admin_user)
    assert len(mailoutbox) == 0
    aviso = SaleNotification.objects.get()
    assert (aviso.channel, aviso.status, aviso.to) == ('email', 'omitido', '')
    assert 'correo' in aviso.detail


def test_cliente_sin_telefono_queda_omitido(venta, admin_user, turno, tasa, wa_tenant, meta_envios,
                                            django_capture_on_commit_callbacks):
    _canal(venta, 'whatsapp')
    venta.customer.__class__.objects.filter(pk=venta.customer_id).update(phone='')
    with django_capture_on_commit_callbacks(execute=True):
        _pago_caja(venta, admin_user)
    assert meta_envios == []
    aviso = SaleNotification.objects.get()
    assert (aviso.channel, aviso.status) == ('whatsapp', 'omitido')
    assert 'teléfono' in aviso.detail


def test_whatsapp_sin_credenciales_queda_omitido(venta, admin_user, turno, tasa, meta_envios,
                                                 django_capture_on_commit_callbacks):
    _canal(venta, 'whatsapp')
    with django_capture_on_commit_callbacks(execute=True):
        _pago_caja(venta, admin_user)
    assert meta_envios == []
    aviso = SaleNotification.objects.get()
    assert aviso.status == 'omitido' and 'credenciales' in aviso.detail


def test_whatsapp_apagado_en_la_financiera_queda_omitido(venta, admin_user, turno, tasa, wa_tenant, meta_envios,
                                                         django_capture_on_commit_callbacks):
    _canal(venta, 'whatsapp')
    Tenant.objects.filter(pk=wa_tenant.pk).update(enable_whatsapp_reminders=False)
    with django_capture_on_commit_callbacks(execute=True):
        _pago_caja(venta, admin_user)
    assert meta_envios == []
    aviso = SaleNotification.objects.get()
    assert aviso.status == 'omitido' and 'apagado' in aviso.detail


def test_plantilla_sin_aprobar_queda_omitida(venta, admin_user, turno, tasa, wa_tenant, meta_envios,
                                             django_capture_on_commit_callbacks):
    from apps.communications.models import WhatsAppTemplate

    _canal(venta, 'whatsapp')
    WhatsAppTemplate.objects.filter(name='crediflux_venta_pago_recibido').update(status='PENDING')
    with django_capture_on_commit_callbacks(execute=True):
        _pago_caja(venta, admin_user)
    assert meta_envios == []
    aviso = SaleNotification.objects.get()
    assert aviso.status == 'omitido' and 'crediflux_venta_pago_recibido' in aviso.detail


def test_falla_del_correo_queda_fallido_y_el_pago_existe(monkeypatch, venta, admin_user, turno, tasa,
                                                         django_capture_on_commit_callbacks, mailoutbox):
    _canal(venta, 'email')

    def revienta(self, fail_silently=False):
        raise smtplib.SMTPServerDisconnected('Conexión cerrada por el servidor')

    monkeypatch.setattr(EmailMessage, 'send', revienta)
    with django_capture_on_commit_callbacks(execute=True):
        pago = _pago_caja(venta, admin_user)
    assert SalePayment.objects.filter(pk=pago.pk, status='completado').exists()
    aviso = SaleNotification.objects.get()
    assert (aviso.channel, aviso.status, aviso.to) == ('email', 'fallido', 'laura@correo.do')
    assert 'Conexión cerrada' in aviso.detail


def test_falla_de_meta_queda_fallido(monkeypatch, venta, admin_user, turno, tasa, wa_tenant,
                                     django_capture_on_commit_callbacks, caplog):
    from apps.communications import meta_whatsapp

    def rechaza(*args, **kwargs):
        raise meta_whatsapp.MetaAPIError(f'Número no válido (token {TOKEN})', code=131026)

    monkeypatch.setattr(meta_whatsapp, 'send_template', rechaza)
    _canal(venta, 'whatsapp')
    with django_capture_on_commit_callbacks(execute=True):
        pago = _pago_caja(venta, admin_user)
    assert SalePayment.objects.filter(pk=pago.pk).exists()
    aviso = SaleNotification.objects.get()
    assert aviso.status == 'fallido' and 'Número no válido' in aviso.detail
    assert TOKEN not in aviso.detail  # el detalle nunca lleva credenciales


def test_whatsapp_que_lanza_queda_fallido(monkeypatch, venta, admin_user, turno, tasa, wa_tenant,
                                          django_capture_on_commit_callbacks, mailoutbox):
    from apps.communications import whatsapp_template_service

    def revienta(*args, **kwargs):
        raise RuntimeError('fallo inesperado')

    monkeypatch.setattr(whatsapp_template_service, 'send_template', revienta)
    with django_capture_on_commit_callbacks(execute=True):
        _pago_caja(venta, admin_user)
    # El correo sale aunque el WhatsApp falle.
    assert len(mailoutbox) == 1
    assert sorted(SaleNotification.objects.values_list('channel', 'status')) == [
        ('email', 'enviado'), ('whatsapp', 'fallido')]


def test_el_error_del_aviso_no_tumba_la_peticion_del_pago(monkeypatch, auth_client, venta, turno, tasa,
                                                          django_capture_on_commit_callbacks):
    from apps.constructora import tasks

    def revienta(*args, **kwargs):
        raise OSError('broker caído')

    monkeypatch.setattr(tasks.notify_buyer_payment, 'delay', revienta)
    pesos = (D('511.84') * TASA_VENTA).quantize(D('0.01'))
    with django_capture_on_commit_callbacks(execute=True):
        r = auth_client.post(f'{BASE}/sales/{venta.pk}/payments/', {
            'amount': str(pesos), 'currency': 'DOP', 'method': 'cash', 'destination': 'caja',
            'date': _hoy().isoformat(), 'rate': str(TASA_VENTA),
        }, format='json')
    assert r.status_code == 201, r.json()
    assert SalePayment.objects.filter(pk=r.json()['id']).exists()


def test_notify_payment_nunca_lanza(monkeypatch, venta, admin_user, turno, tasa, caplog):
    pago = _pago_caja(venta, admin_user)

    def revienta(*args, **kwargs):
        raise RuntimeError('sin base')

    monkeypatch.setattr(notifications, 'channels_for', revienta)
    assert notify_payment(pago) == []
    assert str(pago.pk) in caplog.text
    assert 'Laura' not in caplog.text and 'laura@correo.do' not in caplog.text


def test_tarea_entra_al_schema_del_tenant(venta, admin_user, turno, tasa, mailoutbox):
    from django_tenants.utils import schema_context

    from apps.constructora.tasks import notify_buyer_payment

    _canal(venta, 'email')
    pago = _pago_caja(venta, admin_user)
    schema = connection.schema_name
    with schema_context('public'):
        assert notify_buyer_payment.run(str(pago.pk), schema) == [{'channel': 'email', 'status': 'enviado'}]
        assert notify_buyer_payment.run('00000000-0000-0000-0000-000000000000', schema) == []
        assert notify_buyer_payment.run(str(pago.pk), 'no_existe') == []
    assert len(mailoutbox) == 1


# ---------------------------------------------------------------------------
# Envío del balance a mano
# ---------------------------------------------------------------------------


def test_enviar_balance_a_mano_aunque_el_aviso_este_apagado(auth_client, venta, admin_user, wa_tenant,
                                                           meta_envios, mailoutbox):
    Project.objects.filter(pk=venta.unit.building.project_id).update(notify_buyer=False)
    Sale.objects.filter(pk=venta.pk).update(notify_buyer=False)
    r = auth_client.post(f'{BASE}/sales/{venta.pk}/send-balance/', {}, format='json')
    assert r.status_code == 200, r.json()
    assert sorted((n['channel'], n['status'], n['kind']) for n in r.json()) == [
        ('email', 'enviado', 'balance'), ('whatsapp', 'enviado', 'balance')]
    m = mailoutbox[0]
    assert m.subject == f'Balance de cuotas — {UNIDAD}'
    assert m.attachments[0][0] == f'balance-{venta.number}.pdf' and m.attachments[0][1].startswith(b'%PDF')
    assert 'US$ 33,473.50' in m.body and 'USD' not in m.body
    envio = meta_envios[0]
    assert envio['name'] == 'crediflux_venta_balance'
    assert envio['values'] == ['Laura', wa_tenant.business_name, UNIDAD, 'US$ 0.00', 'US$ 33,473.50']
    assert SaleNotification.objects.filter(kind='balance', payment=None, created_by=admin_user).count() == 2


def test_enviar_balance_solo_por_un_canal(auth_client, venta, wa_tenant, meta_envios, mailoutbox):
    r = auth_client.post(f'{BASE}/sales/{venta.pk}/send-balance/', {'channels': ['email']}, format='json')
    assert r.status_code == 200
    assert [n['channel'] for n in r.json()] == ['email']
    assert len(mailoutbox) == 1 and meta_envios == []


def test_enviar_balance_sin_canal_usa_el_del_proyecto(auth_client, venta, mailoutbox):
    _canal(venta, 'email')
    r = auth_client.post(f'{BASE}/sales/{venta.pk}/send-balance/', {'channels': []}, format='json')
    assert r.status_code == 200 and [n['channel'] for n in r.json()] == ['email']


def test_enviar_balance_que_falla_no_lanza(monkeypatch, auth_client, venta, mailoutbox):
    _canal(venta, 'email')

    def revienta(self, fail_silently=False):
        raise smtplib.SMTPException('caído')

    monkeypatch.setattr(EmailMessage, 'send', revienta)
    r = auth_client.post(f'{BASE}/sales/{venta.pk}/send-balance/', {}, format='json')
    assert r.status_code == 200
    assert [(n['channel'], n['status']) for n in r.json()] == [('email', 'fallido')]


@pytest.mark.parametrize('cuerpo', [{'channels': ['fax']}, {'channels': 'email'}, {'channels': ['email', 3]}])
def test_canal_desconocido_da_400(auth_client, venta, mailoutbox, cuerpo):
    r = auth_client.post(f'{BASE}/sales/{venta.pk}/send-balance/', cuerpo, format='json')
    assert r.status_code == 400
    assert len(mailoutbox) == 0 and not SaleNotification.objects.exists()


def test_send_balance_rechaza_canal_desconocido(venta, admin_user):
    with pytest.raises(ValueError):
        send_balance(venta, channels=['sms'], user=admin_user)


def test_cajero_envia_balance_viewer_no(venta, user_factory, mailoutbox):
    _canal(venta, 'email')
    cajero = _cliente(user_factory(role='cashier'))
    assert cajero.post(f'{BASE}/sales/{venta.pk}/send-balance/', {}, format='json').status_code == 200
    viewer = _cliente(user_factory(role='viewer'))
    assert viewer.post(f'{BASE}/sales/{venta.pk}/send-balance/', {}, format='json').status_code == 403
    assert len(mailoutbox) == 1


# ---------------------------------------------------------------------------
# Interruptor por venta y lista de avisos
# ---------------------------------------------------------------------------


def test_apagar_el_aviso_de_una_venta_audita(auth_client, venta, admin_user):
    assert auth_client.get(f'{BASE}/sales/{venta.pk}/').json()['notify_buyer'] is True
    r = auth_client.post(f'{BASE}/sales/{venta.pk}/notify-buyer/', {'enabled': False}, format='json')
    assert r.status_code == 200, r.json()
    assert r.json()['notify_buyer'] is False
    assert Sale.objects.get(pk=venta.pk).notify_buyer is False
    log = AuditLog.objects.get(model_name='Sale', object_id=str(venta.pk), action='update',
                               changes__has_key='notify_buyer')
    assert log.changes['notify_buyer'] == {'old': True, 'new': False}
    assert log.user == admin_user
    # Repetir el mismo valor no deja otra entrada.
    auth_client.post(f'{BASE}/sales/{venta.pk}/notify-buyer/', {'enabled': False}, format='json')
    assert AuditLog.objects.filter(model_name='Sale', changes__has_key='notify_buyer').count() == 1


@pytest.mark.parametrize('cuerpo', [{}, {'enabled': 'quizás'}, []])
def test_notify_buyer_exige_enabled(auth_client, venta, cuerpo):
    r = auth_client.post(f'{BASE}/sales/{venta.pk}/notify-buyer/', cuerpo, format='json')
    assert r.status_code == 400
    assert Sale.objects.get(pk=venta.pk).notify_buyer is True


def test_cajero_no_cambia_el_aviso(venta, user_factory):
    cajero = _cliente(user_factory(role='cashier'))
    r = cajero.post(f'{BASE}/sales/{venta.pk}/notify-buyer/', {'enabled': False}, format='json')
    assert r.status_code == 403
    assert Sale.objects.get(pk=venta.pk).notify_buyer is True


def test_lista_de_avisos_de_la_venta(auth_client, venta, admin_user, turno, tasa, user_factory,
                                     django_capture_on_commit_callbacks, mailoutbox):
    _canal(venta, 'email')
    with django_capture_on_commit_callbacks(execute=True):
        pago = _pago_caja(venta, admin_user)
    send_balance(venta, channels=['email'], user=admin_user)
    otra = _nueva_venta(admin_user)
    send_balance(otra, channels=['email'], user=admin_user)

    r = auth_client.get(f'{BASE}/sales/{venta.pk}/notifications/')
    assert r.status_code == 200
    data = r.json()
    assert [n['kind'] for n in data] == ['balance', 'pago']  # más recientes primero
    assert data[1]['payment'] == str(pago.pk) and data[1]['payment_number'] == pago.number
    assert data[1]['status'] == 'enviado' and data[1]['to'] == 'laura@correo.do'
    assert data[0]['payment'] is None
    assert set(data[0]) >= {'id', 'sale', 'payment', 'kind', 'channel', 'status', 'to', 'detail', 'created_at'}
    # El cajero (sales.view) también la ve.
    cajero = _cliente(user_factory(role='cashier'))
    assert cajero.get(f'{BASE}/sales/{venta.pk}/notifications/').status_code == 200


# ---------------------------------------------------------------------------
# Ola final: B1 (nombre del tenant) y B3 (send-balance cerrado y con espera)
# ---------------------------------------------------------------------------


def test_sin_business_name_el_aviso_firma_con_el_nombre(venta, admin_user, cuenta_usd, wa_tenant, meta_envios,
                                                       django_capture_on_commit_callbacks, mailoutbox):
    Tenant.objects.filter(pk=wa_tenant.pk).update(business_name='')
    pago = _pago_banco(venta, admin_user, cuenta_usd)
    with django_capture_on_commit_callbacks(execute=True):
        confirm_deposit(pago, admin_user)
    nombre = wa_tenant.name
    assert nombre == 'Financiera de Prueba'
    cuerpo = mailoutbox[0].body
    assert cuerpo.rstrip().endswith(nombre)  # firma
    assert f'{nombre} confirma que recibió su pago' in cuerpo
    assert meta_envios[0]['values'][1] == nombre  # {{2}} de la plantilla
    Tenant.objects.filter(pk=wa_tenant.pk).update(business_name='Financiera de Prueba SRL')


@pytest.mark.parametrize('estado', ['cancelada', 'borrador'])
def test_send_balance_de_venta_cerrada_da_400(auth_client, venta, mailoutbox, estado):
    Sale.objects.filter(pk=venta.pk).update(status=estado)
    r = auth_client.post(f'{BASE}/sales/{venta.pk}/send-balance/', {}, format='json')
    assert r.status_code == 400
    assert r.json()['code'] == 'venta_cerrada' and r.json()['detail']
    assert len(mailoutbox) == 0 and not SaleNotification.objects.exists()


def test_send_balance_repetido_da_429(auth_client, venta, mailoutbox):
    from django.core.cache import cache

    _canal(venta, 'email')
    url = f'{BASE}/sales/{venta.pk}/send-balance/'
    assert auth_client.post(url, {}, format='json').status_code == 200
    r = auth_client.post(url, {'channels': ['email']}, format='json')
    assert r.status_code == 429
    assert r.json()['code'] == 'muy_pronto' and r.json()['detail']
    assert len(mailoutbox) == 1 and SaleNotification.objects.count() == 1
    # La espera es por canal: WhatsApp sigue pudiendo enviarse (y no gasta la del correo).
    r = auth_client.post(url, {'channels': ['whatsapp']}, format='json')
    assert r.status_code == 200
    # La clave es por schema, venta y canal.
    clave = notifications.balance_cooldown_key(venta.pk, 'email')
    assert connection.schema_name in clave and str(venta.pk) in clave and clave.endswith(':email')
    assert cache.get(clave) is not None
    assert notifications.BALANCE_COOLDOWN == 120


def test_send_balance_rechazado_por_espera_no_gasta_los_otros_canales(auth_client, venta, wa_tenant, meta_envios,
                                                                     mailoutbox):
    url = f'{BASE}/sales/{venta.pk}/send-balance/'
    assert auth_client.post(url, {'channels': ['email']}, format='json').status_code == 200
    # Pide los dos: el correo está en espera → 429 y WhatsApp no queda marcado.
    assert auth_client.post(url, {'channels': ['email', 'whatsapp']}, format='json').status_code == 429
    assert meta_envios == []
    assert auth_client.post(url, {'channels': ['whatsapp']}, format='json').status_code == 200
    assert len(meta_envios) == 1


def test_send_balance_pasada_la_espera_vuelve_a_enviar(auth_client, venta, mailoutbox):
    from django.core.cache import cache

    _canal(venta, 'email')
    url = f'{BASE}/sales/{venta.pk}/send-balance/'
    assert auth_client.post(url, {}, format='json').status_code == 200
    cache.delete(notifications.balance_cooldown_key(venta.pk, 'email'))
    assert auth_client.post(url, {}, format='json').status_code == 200
    assert len(mailoutbox) == 2
