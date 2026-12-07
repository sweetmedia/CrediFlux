"""Plan 3b, tarea 3: galería de fotos del proyecto y bloqueo que se libera solo."""
import io
import logging
from datetime import timedelta
from decimal import Decimal as D

import pytest
from django.core.cache import cache
from django.core.files.storage import default_storage
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from djmoney.money import Money
from PIL import Image
from rest_framework.test import APIClient

from apps.audit.models import AuditLog
from apps.constructora import holds
from apps.constructora.models import (
    Commission,
    ConstructoraSettings,
    Project,
    ProjectPhoto,
    Sale,
    SalePayment,
    Unit,
)
from apps.constructora.sales import create_sale
from apps.constructora.settings_api import rotate_public_key
from apps.constructora.tasks import release_expired_holds
from tests.factories import BuildingFactory, CustomerFactory, ProjectFactory, UnitFactory

from .test_payments import _lineas

BASE = '/api/constructora'
PUBLIC = '/api/public/v1/projects/'
ORIGEN = 'https://martinsa.com.do'


def _hoy():
    return timezone.localdate()


@pytest.fixture(autouse=True)
def _cache_limpia():
    cache.clear()
    yield
    cache.clear()


def _png(nombre='foto.png', color=(200, 30, 30)):
    buf = io.BytesIO()
    Image.new('RGB', (8, 8), color).save(buf, format='PNG')
    return SimpleUploadedFile(nombre, buf.getvalue(), content_type='image/png')


def _ajustes(**campos):
    obj, _ = ConstructoraSettings.objects.get_or_create(singleton=1)
    for campo, valor in campos.items():
        setattr(obj, campo, valor)
    obj.save()
    return obj


def _subir(client, proyecto, nombre='foto.png', **extra):
    return client.post(f'{BASE}/projects/{proyecto.pk}/photos/', {'image': _png(nombre), **extra}, format='multipart')


@pytest.fixture
def proyecto(constructora_on, tenant_schema):
    return ProjectFactory(code='GAB3', status=Project.Status.EN_VENTA)


# ---------------------------------------------------------------------------
# Galería
# ---------------------------------------------------------------------------


def test_sube_dos_fotos_y_las_lista_en_orden(auth_client, proyecto):
    r1 = _subir(auth_client, proyecto, 'a.png', caption='Fachada')
    r2 = _subir(auth_client, proyecto, 'b.png')
    assert r1.status_code == 201, r1.content
    assert r2.status_code == 201, r2.content
    assert set(r1.json()) == {'id', 'url', 'caption', 'order'}
    assert r1.json()['caption'] == 'Fachada'
    assert r1.json()['url'].startswith('http') and '/media/s/' in r1.json()['url']

    lista = auth_client.get(f'{BASE}/projects/{proyecto.pk}/photos/')
    assert lista.status_code == 200
    assert [f['id'] for f in lista.json()] == [r1.json()['id'], r2.json()['id']]
    assert [f['order'] for f in lista.json()] == [0, 1]


def test_la_primera_foto_se_vuelve_portada_si_no_habia(auth_client, proyecto):
    assert not proyecto.photo
    assert _subir(auth_client, proyecto, 'a.png').status_code == 201
    proyecto.refresh_from_db()
    portada = proyecto.photo.name
    assert portada
    # La portada es una copia propia: no comparte archivo con la foto de la galería.
    assert portada != ProjectPhoto.objects.get().image.name
    assert _subir(auth_client, proyecto, 'b.png').status_code == 201
    proyecto.refresh_from_db()
    assert proyecto.photo.name == portada


def test_una_portada_existente_no_se_toca(auth_client, proyecto):
    proyecto.photo = _png('portada.png')
    proyecto.save()
    antes = Project.objects.get(pk=proyecto.pk).photo.name
    assert _subir(auth_client, proyecto, 'a.png').status_code == 201
    assert Project.objects.get(pk=proyecto.pk).photo.name == antes


def test_reordena_las_fotos(auth_client, proyecto):
    ids = [_subir(auth_client, proyecto, f'{n}.png').json()['id'] for n in 'abc']
    r = auth_client.post(f'{BASE}/projects/{proyecto.pk}/photos/reorder/', {'ids': ids[::-1]}, format='json')
    assert r.status_code == 200, r.content
    assert [f['id'] for f in r.json()] == ids[::-1]
    lista = auth_client.get(f'{BASE}/projects/{proyecto.pk}/photos/').json()
    assert [f['id'] for f in lista] == ids[::-1]
    assert [f['order'] for f in lista] == [0, 1, 2]


def test_reorder_con_id_ajeno_o_incompleto_da_400(auth_client, proyecto):
    ids = [_subir(auth_client, proyecto, f'{n}.png').json()['id'] for n in 'ab']
    otro = ProjectFactory(code='OTRO')
    ajena = _subir(auth_client, otro, 'x.png').json()['id']
    url = f'{BASE}/projects/{proyecto.pk}/photos/reorder/'
    for cuerpo in (
        {'ids': [ids[0], ajena]},          # una ajena
        {'ids': [*ids, ajena]},            # de más
        {'ids': [ids[0]]},                 # falta una
        {'ids': [ids[0], ids[0]]},         # repetida
        {'ids': []},
        {},
    ):
        r = auth_client.post(url, cuerpo, format='json')
        assert r.status_code == 400, (cuerpo, r.content)
    # El orden no cambió.
    assert [f['id'] for f in auth_client.get(f'{BASE}/projects/{proyecto.pk}/photos/').json()] == ids


def test_la_foto_13_da_400(auth_client, proyecto):
    for n in range(12):
        assert _subir(auth_client, proyecto, f'{n}.png').status_code == 201
    r = _subir(auth_client, proyecto, 'trece.png')
    assert r.status_code == 400
    assert r.json()['code'] == 'demasiadas_fotos'
    assert ProjectPhoto.objects.filter(project=proyecto).count() == 12


def test_solo_imagenes_png_jpg_webp(auth_client, proyecto):
    svg = SimpleUploadedFile('dibujo.svg', b'<svg xmlns="http://www.w3.org/2000/svg"/>', content_type='image/svg+xml')
    r = auth_client.post(f'{BASE}/projects/{proyecto.pk}/photos/', {'image': svg}, format='multipart')
    assert r.status_code == 400
    pdf = SimpleUploadedFile('plano.pdf', b'%PDF-1.4', content_type='application/pdf')
    assert auth_client.post(
        f'{BASE}/projects/{proyecto.pk}/photos/', {'image': pdf}, format='multipart',
    ).status_code == 400
    # Sin archivo también.
    assert auth_client.post(f'{BASE}/projects/{proyecto.pk}/photos/', {}, format='multipart').status_code == 400
    assert not ProjectPhoto.objects.exists()


def test_edita_el_pie_y_borra_la_foto_y_su_archivo(auth_client, proyecto, django_capture_on_commit_callbacks):
    foto = _subir(auth_client, proyecto, 'a.png').json()
    url = f'{BASE}/projects/{proyecto.pk}/photos/{foto["id"]}/'
    r = auth_client.patch(url, {'caption': 'Piscina'}, format='json')
    assert r.status_code == 200 and r.json()['caption'] == 'Piscina'
    assert auth_client.patch(url, {'caption': 'x' * 121}, format='json').status_code == 400

    proyecto.refresh_from_db()
    portada = proyecto.photo.name
    nombre = ProjectPhoto.objects.get().image.name
    assert default_storage.exists(nombre)
    with django_capture_on_commit_callbacks(execute=True):
        assert auth_client.delete(url).status_code == 204
    assert not ProjectPhoto.objects.exists()
    assert not default_storage.exists(nombre)
    # Borrar la foto no quita la portada.
    proyecto.refresh_from_db()
    assert proyecto.photo.name == portada and default_storage.exists(portada)
    # Una foto de otro proyecto no se alcanza por esta ruta.
    assert auth_client.delete(url).status_code == 404


def test_una_foto_ajena_no_se_edita_por_otro_proyecto(auth_client, proyecto):
    otro = ProjectFactory(code='OTRO')
    ajena = _subir(auth_client, otro, 'x.png').json()['id']
    assert auth_client.patch(
        f'{BASE}/projects/{proyecto.pk}/photos/{ajena}/', {'caption': 'x'}, format='json',
    ).status_code == 404
    assert auth_client.delete(f'{BASE}/projects/{proyecto.pk}/photos/{ajena}/').status_code == 404
    assert ProjectPhoto.objects.filter(pk=ajena).exists()


def test_el_proyecto_trae_sus_fotos_ordenadas(auth_client, proyecto):
    ids = [_subir(auth_client, proyecto, f'{n}.png', caption=n).json()['id'] for n in 'ab']
    detalle = auth_client.get(f'{BASE}/projects/{proyecto.pk}/').json()
    assert [f['id'] for f in detalle['photos']] == ids
    assert set(detalle['photos'][0]) == {'id', 'url', 'caption', 'order'}
    en_lista = next(p for p in auth_client.get(f'{BASE}/projects/').json()['results'] if p['id'] == str(proyecto.pk))
    assert en_lista['photos'] == detalle['photos']


def test_lista_de_proyectos_no_hace_consultas_por_fila(auth_client, proyecto):
    def consultas():
        with CaptureQueriesContext(connection) as ctx:
            assert auth_client.get(f'{BASE}/projects/').status_code == 200
        return len(ctx)

    _subir(auth_client, proyecto, 'a.png')
    base = consultas()
    for n in range(4):
        otro = ProjectFactory(code=f'P{n}X')
        for m in range(2):
            ProjectPhoto.objects.create(project=otro, image=_png(f'{n}{m}.png').name, order=m)
    assert consultas() == base


def test_borrar_el_proyecto_borra_los_archivos_de_la_galeria(
    auth_client, proyecto, django_capture_on_commit_callbacks,
):
    _subir(auth_client, proyecto, 'a.png')
    nombre = ProjectPhoto.objects.get().image.name
    with django_capture_on_commit_callbacks(execute=True):
        assert auth_client.delete(f'{BASE}/projects/{proyecto.pk}/').status_code == 204
    assert not default_storage.exists(nombre)


# ---------------------------------------------------------------------------
# API pública
# ---------------------------------------------------------------------------


@pytest.fixture
def key(constructora_on, tenant_schema, admin_user):
    return {'HTTP_X_CREDIFLUX_KEY': rotate_public_key(admin_user)}


def test_la_api_publica_trae_las_fotos_solo_de_proyectos_publicados(
    api_client, auth_client, proyecto, key,
):
    ids = [_subir(auth_client, proyecto, f'{n}.png').json()['id'] for n in 'ab']
    cerrado = ProjectFactory(code='CRR', status=Project.Status.CERRADO)
    _subir(auth_client, cerrado, 'z.png')
    unauth = APIClient(HTTP_HOST='tenant.test.localhost')

    r = unauth.get(PUBLIC, **key)
    assert r.status_code == 200
    assert [p['code'] for p in r.json()] == ['GAB3']
    fotos = r.json()[0]['photos']
    assert len(fotos) == 2
    assert all(isinstance(u, str) and u.startswith('http') and '/media/s/' in u for u in fotos)
    assert ids  # el orden de la galería es el de las fotos
    detalle = unauth.get(f'{PUBLIC}GAB3/units/', **key).json()
    assert detalle['project']['photos'] == fotos
    # El proyecto cerrado no se lista ni se alcanza.
    assert unauth.get(f'{PUBLIC}CRR/units/', **key).status_code == 404


def test_la_api_publica_sin_fotos_trae_lista_vacia(constructora_on, tenant_schema, proyecto, key):
    r = APIClient(HTTP_HOST='tenant.test.localhost').get(PUBLIC, **key)
    assert r.json()[0]['photos'] == []


# ---------------------------------------------------------------------------
# Ajuste hold_days
# ---------------------------------------------------------------------------


def test_hold_days_por_defecto_es_cero_y_se_edita_de_0_a_90(auth_client, constructora_on):
    assert auth_client.get(f'{BASE}/settings/').json()['hold_days'] == 0
    assert auth_client.patch(f'{BASE}/settings/', {'hold_days': 7}, format='json').json()['hold_days'] == 7
    assert ConstructoraSettings.objects.get(singleton=1).hold_days == 7
    assert AuditLog.objects.filter(model_name='ConstructoraSettings', changes__has_key='hold_days').exists()
    assert auth_client.patch(f'{BASE}/settings/', {'hold_days': 90}, format='json').status_code == 200
    for malo in (91, -1, 'siete'):
        assert auth_client.patch(f'{BASE}/settings/', {'hold_days': malo}, format='json').status_code == 400


# ---------------------------------------------------------------------------
# Bloqueo que se libera solo
# ---------------------------------------------------------------------------


def _venta(user, dias, *, comision=False):
    """Venta `separada` con la fecha de separación hace `dias` días."""
    proyecto = ProjectFactory(
        **(
            {'commission_enabled': True, 'commission_type': 'fijo', 'commission_value': D('500'),
             'commission_earned_on': 'al_firmar'}
            if comision else {}
        ),
    )
    unidad = UnitFactory(building=BuildingFactory(project=proyecto), list_price=D('133894.00'))
    venta = create_sale(
        customer=CustomerFactory(), unit=unidad, seller=user, agreed_price=D('133894.00'),
        initial_pct=D('25'), lines=_lineas(), reservation_date=_hoy() - timedelta(days=dias), user=user,
    )
    return venta


def _pago(venta, *, destino='banco', confirmado=False, estado='completado'):
    return SalePayment.objects.create(
        number=f'PV-T3-{SalePayment.objects.count() + 1:06d}', sale=venta, date=_hoy(),
        amount=Money(D('100.00'), 'USD'), rate=D('1'), rate_source='none',
        converted_amount=Money(D('100.00'), 'USD'), method='transfer',
        destination=destino, deposit_confirmed=confirmado, status=estado,
    )


@pytest.fixture
def usuario(constructora_on, tenant_schema, admin_user):
    return admin_user


def test_calculo_de_la_fecha_de_vencimiento(usuario):
    venta = _venta(usuario, 3)
    assert holds.hold_expires_on(venta, 0) is None
    assert holds.hold_expires_on(venta, 7) == venta.reservation_date + timedelta(days=7)
    activa = _venta(usuario, 3)
    Sale.objects.filter(pk=activa.pk).update(status=Sale.Status.ACTIVA)
    activa.refresh_from_db()
    assert holds.hold_expires_on(activa, 7) is None
    # El último día de la separación todavía vale; vence al día siguiente.
    en_el_limite = _venta(usuario, 7)
    assert holds.is_hold_expired(en_el_limite, 7) is False
    pasada = _venta(usuario, 8)
    assert holds.is_hold_expired(pasada, 7) is True
    assert holds.is_hold_expired(pasada, 0) is False


def test_con_hold_days_cero_no_se_cancela_nada(usuario):
    vieja = _venta(usuario, 400)
    _ajustes(hold_days=0)
    assert release_expired_holds.run() == {'released': 0, 'pending_review': 0}
    assert holds.release_expired() == {'released': 0, 'pending_review': 0}
    vieja.refresh_from_db()
    assert vieja.status == Sale.Status.SEPARADA


def test_sin_fila_de_ajustes_no_crea_nada_ni_cancela(usuario):
    vieja = _venta(usuario, 400)
    ConstructoraSettings.objects.all().delete()
    assert holds.release_expired() == {'released': 0, 'pending_review': 0}
    assert not ConstructoraSettings.objects.exists()
    vieja.refresh_from_db()
    assert vieja.status == Sale.Status.SEPARADA


def test_libera_la_venta_vencida_sin_pagos(usuario):
    _ajustes(hold_days=7)
    venta = _venta(usuario, 8, comision=True)
    unidad = Unit.objects.get(pk=venta.unit_id)
    assert unidad.status == Unit.Status.BLOQUEADA
    assert Commission.objects.get(sale=venta).status == Commission.Status.PENDIENTE

    assert release_expired_holds.run() == {'released': 1, 'pending_review': 0}

    venta.refresh_from_db()
    unidad.refresh_from_db()
    assert venta.status == Sale.Status.CANCELADA
    assert venta.cancel_reason == 'Separación vencida: 7 días sin pago'
    assert venta.cancelled_by is None and venta.cancelled_at is not None
    assert unidad.status == Unit.Status.DISPONIBLE
    assert Commission.objects.get(sale=venta).status == Commission.Status.CANCELADA
    auditoria = AuditLog.objects.filter(model_name='Sale', object_id=str(venta.pk)).order_by('-timestamp').first()
    assert auditoria.user is None
    assert auditoria.extra_data['automatic'] is True
    assert auditoria.extra_data['reason'] == 'Separación vencida: 7 días sin pago'


def test_la_liberacion_automatica_no_pasa_por_el_totp(usuario):
    _ajustes(hold_days=7, cancel_requires_totp=True)
    venta = _venta(usuario, 8)
    assert release_expired_holds.run() == {'released': 1, 'pending_review': 0}
    venta.refresh_from_db()
    assert venta.status == Sale.Status.CANCELADA
    assert AuditLog.objects.filter(
        model_name='Sale', object_id=str(venta.pk), extra_data__automatic=True,
    ).exists()


def test_una_venta_con_pago_a_banco_sin_confirmar_no_se_cancela(usuario):
    """Regla de dinero (R7): con cualquier pago `completado` la venta no se suelta sola."""
    _ajustes(hold_days=7)
    venta = _venta(usuario, 8)
    _pago(venta, destino='banco', confirmado=False)

    assert holds.release_expired() == {'released': 0, 'pending_review': 1}

    venta.refresh_from_db()
    assert venta.status == Sale.Status.SEPARADA
    assert venta.unit.status == Unit.Status.BLOQUEADA


def test_una_venta_con_pago_en_caja_o_confirmado_tampoco_se_cancela(usuario):
    _ajustes(hold_days=7)
    en_caja = _venta(usuario, 20)
    _pago(en_caja, destino='caja')
    confirmada = _venta(usuario, 20)
    _pago(confirmada, destino='banco', confirmado=True)

    assert holds.release_expired() == {'released': 0, 'pending_review': 2}
    for venta in (en_caja, confirmada):
        venta.refresh_from_db()
        assert venta.status == Sale.Status.SEPARADA


def test_un_pago_anulado_no_cuenta_y_la_venta_si_se_libera(usuario):
    _ajustes(hold_days=7)
    venta = _venta(usuario, 8)
    _pago(venta, estado='anulado')
    assert holds.release_expired() == {'released': 1, 'pending_review': 0}
    venta.refresh_from_db()
    assert venta.status == Sale.Status.CANCELADA


def test_el_pago_llega_antes_de_cancelar_no_se_cancela(usuario, monkeypatch):
    """El chequeo de pagos se hace con la venta bloqueada, justo antes de cancelar."""
    _ajustes(hold_days=7)
    venta = _venta(usuario, 8)
    original = holds._completed_payments

    def con_pago_tardio(sale):
        _pago(venta)  # el pago entra entre la lectura de las vencidas y la cancelación
        return original(sale)

    monkeypatch.setattr(holds, '_completed_payments', con_pago_tardio)
    assert holds.release_expired() == {'released': 0, 'pending_review': 1}
    venta.refresh_from_db()
    assert venta.status == Sale.Status.SEPARADA


def test_separada_hace_seis_dias_o_en_el_limite_queda_intacta(usuario):
    _ajustes(hold_days=7)
    seis = _venta(usuario, 6)
    siete = _venta(usuario, 7)  # hoy es el último día: vence mañana
    assert holds.release_expired() == {'released': 0, 'pending_review': 0}
    for venta in (seis, siete):
        venta.refresh_from_db()
        assert venta.status == Sale.Status.SEPARADA
    # Mañana, la de siete días ya está vencida.
    manana = _hoy() + timedelta(days=1)
    assert holds.release_expired(today=manana) == {'released': 1, 'pending_review': 0}
    siete.refresh_from_db()
    assert siete.status == Sale.Status.CANCELADA


def test_una_venta_activa_vieja_queda_intacta(usuario):
    _ajustes(hold_days=7)
    venta = _venta(usuario, 90)
    Sale.objects.filter(pk=venta.pk).update(status=Sale.Status.ACTIVA)
    Unit.objects.filter(pk=venta.unit_id).update(status=Unit.Status.VENDIDA)
    assert release_expired_holds.run() == {'released': 0, 'pending_review': 0}
    venta.refresh_from_db()
    assert venta.status == Sale.Status.ACTIVA


def test_correrlo_dos_veces_no_falla(usuario):
    _ajustes(hold_days=7)
    _venta(usuario, 8)
    assert release_expired_holds.run() == {'released': 1, 'pending_review': 0}
    assert release_expired_holds.run() == {'released': 0, 'pending_review': 0}


def test_una_venta_que_falla_no_detiene_a_las_demas_ni_llega_al_log(usuario, monkeypatch, caplog):
    _ajustes(hold_days=7)
    mala = _venta(usuario, 9)
    buena = _venta(usuario, 8)
    import apps.constructora.holds as modulo

    original = modulo.cancel_sale

    def a_veces_falla(sale, **kwargs):
        if sale.pk == mala.pk:
            raise RuntimeError(f'falla con datos del comprador {mala.customer.get_full_name()}')
        return original(sale, **kwargs)

    monkeypatch.setattr(modulo, 'cancel_sale', a_veces_falla)
    with caplog.at_level(logging.DEBUG):
        resultado = holds.release_expired()
    assert resultado == {'released': 1, 'pending_review': 0}
    buena.refresh_from_db()
    mala.refresh_from_db()
    assert buena.status == Sale.Status.CANCELADA and mala.status == Sale.Status.SEPARADA
    registro = caplog.text
    assert mala.customer.get_full_name() not in registro
    assert 'RuntimeError' in registro


def test_un_tenant_sin_el_modulo_se_salta(usuario, tenant, tenant_modules):
    _ajustes(hold_days=7)
    venta = _venta(usuario, 8)
    tenant_modules([])
    connection.set_tenant(tenant)
    assert release_expired_holds.run() == {'released': 0, 'pending_review': 0}
    venta.refresh_from_db()
    assert venta.status == Sale.Status.SEPARADA


@pytest.mark.parametrize('campos', [{'is_active': False}, {'provisioning_pending': True}])
def test_un_tenant_inactivo_o_pendiente_no_se_toca(usuario, tenant, campos):
    from apps.tenants.models import Tenant

    _ajustes(hold_days=7)
    venta = _venta(usuario, 8)
    Tenant.objects.filter(pk=tenant.pk).update(**campos)  # la transacción del test lo deshace
    assert release_expired_holds.run() == {'released': 0, 'pending_review': 0}
    venta.refresh_from_db()
    assert venta.status == Sale.Status.SEPARADA


def test_la_tarea_corre_en_la_zona_del_tenant(usuario, tenant, monkeypatch):
    from django.utils import timezone

    zonas = []
    monkeypatch.setattr(
        holds, 'release_expired',
        lambda today=None: zonas.append(str(timezone.get_current_timezone())) or {'released': 0, 'pending_review': 0},
    )
    from apps.tenants.models import Tenant

    Tenant.objects.filter(pk=tenant.pk).update(timezone='Asia/Tokyo')  # la transacción del test lo deshace
    release_expired_holds.run()
    assert zonas == ['Asia/Tokyo']


def test_un_tenant_que_falla_no_detiene_a_los_demas(usuario, tenant, other_tenant, monkeypatch, caplog):
    connection.set_tenant(tenant)  # `other_tenant` deja el schema en `public`
    _ajustes(hold_days=7)
    venta = _venta(usuario, 8)
    connection.set_schema_to_public()
    other_tenant.modules = ['constructora']
    other_tenant.save(update_fields=['modules'])
    connection.set_tenant(tenant)

    original = holds.release_expired

    def falla_en_other(today=None):
        if connection.schema_name == 'other':
            raise RuntimeError('boom')
        return original(today)

    monkeypatch.setattr(holds, 'release_expired', falla_en_other)
    with caplog.at_level(logging.DEBUG):
        resultado = release_expired_holds.run()
    assert resultado == {'released': 1, 'pending_review': 0}
    venta.refresh_from_db()
    assert venta.status == Sale.Status.CANCELADA
    assert 'RuntimeError' in caplog.text and 'boom' not in caplog.text


# ---------------------------------------------------------------------------
# Impacto de cambiar los días de bloqueo (settings/hold-impact/)
# ---------------------------------------------------------------------------

IMPACTO = f'{BASE}/settings/hold-impact/'


def test_impacto_cuenta_las_separaciones_vencidas_sin_pago_con_ese_valor(auth_client, usuario):
    _venta(usuario, 3)                    # vigente con 7 días
    _venta(usuario, 8)                    # vencida con 7, sin pago
    _venta(usuario, 20)                   # vencida con 7 y con 15, sin pago
    con_pago = _venta(usuario, 30)        # vencida, pero con dinero recibido: la libera una persona
    _pago(con_pago, destino='banco', confirmado=False)
    activa = _venta(usuario, 40)
    Sale.objects.filter(pk=activa.pk).update(status=Sale.Status.ACTIVA)

    assert auth_client.get(IMPACTO, {'days': 7}).json() == {'count': 2}
    assert auth_client.get(IMPACTO, {'days': 15}).json() == {'count': 1}
    assert auth_client.get(IMPACTO, {'days': 90}).json() == {'count': 0}
    # No depende del valor guardado ni cambia nada.
    assert not ConstructoraSettings.objects.exists()
    assert Sale.objects.filter(status=Sale.Status.SEPARADA).count() == 4


def test_impacto_con_cero_dias_es_cero(auth_client, usuario):
    _venta(usuario, 80)
    r = auth_client.get(IMPACTO, {'days': 0})
    assert r.status_code == 200 and r.json() == {'count': 0}


def test_impacto_cuenta_con_la_fecha_de_la_corrida_de_manana(auth_client, usuario):
    # Separada hace 7 días: hoy todavía vale con 7 días de bloqueo, pero la corrida de mañana la cancela.
    _venta(usuario, 7)
    assert auth_client.get(IMPACTO, {'days': 8}).json() == {'count': 0}
    assert auth_client.get(IMPACTO, {'days': 7}).json() == {'count': 1}


@pytest.mark.parametrize('valor', [None, '', 'abc', '-1', '91', '7.5', '1e1', ' 7', '+7', '٧'])
def test_impacto_con_dias_no_validos_da_400(auth_client, usuario, valor):
    r = auth_client.get(IMPACTO, {} if valor is None else {'days': valor})
    assert r.status_code == 400
    assert r.json() == {'days': ['Escribe un número entero de días entre 0 y 90.']}


def test_impacto_exige_el_permiso_de_configuracion_y_el_modulo(usuario, user_factory, tenant, tenant_modules):
    gerente = APIClient(HTTP_HOST='tenant.test.localhost')
    gerente.force_authenticate(user=user_factory(role='manager'))
    r = gerente.get(IMPACTO, {'days': 7})
    assert r.status_code == 403 and r.json()['required_permission'] == 'constructora.settings'

    dueno = APIClient(HTTP_HOST='tenant.test.localhost')
    dueno.force_authenticate(user=usuario)
    assert dueno.get(IMPACTO, {'days': 7}).status_code == 200
    tenant_modules([])
    assert dueno.get(IMPACTO, {'days': 7}).status_code == 404


# ---------------------------------------------------------------------------
# Serializers y filtro
# ---------------------------------------------------------------------------


def test_la_venta_trae_su_vencimiento(auth_client, usuario):
    _ajustes(hold_days=7)
    vencida = _venta(usuario, 8)
    vigente = _venta(usuario, 2)
    for venta, expirada in ((vencida, True), (vigente, False)):
        d = auth_client.get(f'{BASE}/sales/{venta.pk}/').json()
        assert d['hold_expires_on'] == (venta.reservation_date + timedelta(days=7)).isoformat()
        assert d['hold_expired'] is expirada
    filas = {f['id']: f for f in auth_client.get(f'{BASE}/sales/').json()['results']}
    assert filas[str(vencida.pk)]['hold_expired'] is True
    assert filas[str(vigente.pk)]['hold_expired'] is False


def test_sin_hold_days_o_si_no_es_separada_no_hay_vencimiento(auth_client, usuario):
    venta = _venta(usuario, 30)
    d = auth_client.get(f'{BASE}/sales/{venta.pk}/').json()
    assert d['hold_expires_on'] is None and d['hold_expired'] is False
    _ajustes(hold_days=7)
    Sale.objects.filter(pk=venta.pk).update(status=Sale.Status.ACTIVA)
    d = auth_client.get(f'{BASE}/sales/{venta.pk}/').json()
    assert d['hold_expires_on'] is None and d['hold_expired'] is False


def test_la_unidad_bloqueada_trae_su_vencimiento(auth_client, usuario):
    _ajustes(hold_days=7)
    venta = _venta(usuario, 8)
    libre = UnitFactory(building=venta.unit.building)
    filas = {f['id']: f for f in auth_client.get(f'{BASE}/units/').json()['results']}
    bloqueada = filas[str(venta.unit_id)]
    assert bloqueada['hold_expires_on'] == (venta.reservation_date + timedelta(days=7)).isoformat()
    assert bloqueada['hold_expired'] is True
    assert filas[str(libre.pk)]['hold_expires_on'] is None and filas[str(libre.pk)]['hold_expired'] is False
    mapa = auth_client.get(f'{BASE}/projects/{venta.unit.building.project_id}/units/').json()
    assert next(u for u in mapa if u['id'] == str(venta.unit_id))['hold_expired'] is True


def test_filtro_hold_de_ventas(auth_client, usuario):
    _ajustes(hold_days=7)
    vencida = _venta(usuario, 8)
    vigente = _venta(usuario, 2)
    activa = _venta(usuario, 40)
    Sale.objects.filter(pk=activa.pk).update(status=Sale.Status.ACTIVA)

    def ids(valor):
        r = auth_client.get(f'{BASE}/sales/', {'hold': valor})
        assert r.status_code == 200, r.content
        return {f['id'] for f in r.json()['results']}

    assert ids('expired') == {str(vencida.pk)}
    assert ids('active') == {str(vigente.pk)}
    assert auth_client.get(f'{BASE}/sales/', {'hold': 'otro'}).status_code == 400
    # Sin hold_days nada vence: todas las separadas están «vigentes».
    _ajustes(hold_days=0)
    assert ids('expired') == set()
    assert ids('active') == {str(vencida.pk), str(vigente.pk)}


def test_lista_de_ventas_y_unidades_no_hacen_consultas_por_fila(auth_client, usuario):
    _ajustes(hold_days=7)
    _venta(usuario, 8)

    def consultas(ruta):
        with CaptureQueriesContext(connection) as ctx:
            assert auth_client.get(f'{BASE}/{ruta}/').status_code == 200
        return len(ctx)

    ventas, unidades = consultas('sales'), consultas('units')
    for n in range(4):
        _venta(usuario, n)
    assert consultas('sales') == ventas
    assert consultas('units') == unidades


@pytest.mark.parametrize('raro', ['a' * 36, '-' * 36])
def test_una_foto_con_id_mal_formado_da_404_y_no_500(auth_client, proyecto, raro):
    url = f'{BASE}/projects/{proyecto.pk}/photos/{raro}/'
    assert auth_client.patch(url, {'caption': 'x'}, format='json').status_code == 404
    assert auth_client.delete(url).status_code == 404
