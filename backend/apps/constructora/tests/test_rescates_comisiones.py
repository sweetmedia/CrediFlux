"""Plan 3b, tarea 5: ficha del vendedor (externo/oficina), pago de comisiones en lote y código opcional."""
import threading
from types import SimpleNamespace
from unittest import mock
from uuid import uuid4

import pyotp
import pytest
from django.core.cache import cache
from django.db import connections
from django.test.utils import CaptureQueriesContext
from django.db import connection

from apps.audit.models import AuditLog
from apps.cashbox.models import BankMovement, CashMovement
from apps.constructora.commissions import CommissionError, pay_commissions_batch
from apps.constructora.models import Commission, ConstructoraSettings, SellerProfile

from .test_commissions import (  # noqa: F401 — `comision_ganada` es fixture
    BASE,
    _cliente,
    _comision,
    _cuenta,
    _ganada,
    _hoy,
    _venta,
    comision_ganada,
    turno,
)

URL = f'{BASE}/commissions/'
LOTE = f'{URL}pay-batch/'
SELLERS = f'{BASE}/sellers/'
AHORA = 1_900_000_015


@pytest.fixture(autouse=True)
def _cache_limpia():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def admin(constructora_on, tenant_schema, admin_user):
    return admin_user


@pytest.fixture
def reloj():
    estado = SimpleNamespace(t=AHORA)
    with mock.patch('apps.users.totp.time', SimpleNamespace(time=lambda: estado.t)):
        yield estado


def _codigo(user, reloj):
    return pyotp.TOTP(user.totp_secret).at(reloj.t)


def _malo(user, reloj):
    return f'{(int(_codigo(user, reloj)) + 1) % 1_000_000:06d}'


@pytest.fixture
def autorizador(user_factory):
    return user_factory(role='admin', is_2fa_enabled=True, totp_secret=pyotp.random_base32())


def _ajustes(**campos):
    obj, _ = ConstructoraSettings.objects.get_or_create(singleton=1)
    for campo, valor in campos.items():
        setattr(obj, campo, valor)
    obj.save()
    return obj


def _ganadas(admin, n, **proyecto):
    return [_ganada(_venta(admin, **proyecto), admin) for _ in range(n)]


# ---------------------------------------------------------------------------
# Ficha del vendedor
# ---------------------------------------------------------------------------


def test_sin_ficha_el_vendedor_es_de_oficina(admin, auth_client):
    venta = _venta(admin)
    comision = _comision(venta)
    assert auth_client.get(f'{BASE}/sales/{venta.pk}/').json()['seller_kind'] == 'oficina'
    assert auth_client.get(f'{BASE}/sales/').json()['results'][0]['seller_kind'] == 'oficina'
    assert auth_client.get(f'{URL}{comision.pk}/').json()['seller_kind'] == 'oficina'


def _sid(user):
    """Id del vendedor de un usuario del equipo (lo da de alta si aún no lo es)."""
    return str(SellerProfile.for_user(user).pk)


def _fila(client, sid):
    return next(f for f in client.get(SELLERS).json() if f['id'] == sid)


FICHA = {
    'kind': 'externo', 'notes': '', 'id_type': 'cedula', 'id_number': '031-0123456-7', 'phone': '809-555-0101',
    'address': 'Calle 5 #12, Santiago', 'bank_name': 'Banco Popular', 'bank_account_type': 'ahorros',
    'bank_account_number': '790123456',
}


def test_put_a_externo_cambia_el_tipo_en_venta_y_comision(admin, auth_client):
    venta = _venta(admin)
    comision = _comision(venta)
    r = auth_client.put(f'{SELLERS}{_sid(admin)}/', {'kind': 'externo', 'notes': 'Corredor independiente'}, format='json')
    assert r.status_code == 200, r.json()
    assert r.json()['kind'] == 'externo' and r.json()['user'] == admin.pk and r.json()['active_sales'] == 1
    assert SellerProfile.objects.get(user=admin).notes == 'Corredor independiente'
    assert auth_client.get(f'{BASE}/sales/{venta.pk}/').json()['seller_kind'] == 'externo'
    assert auth_client.get(f'{BASE}/sales/').json()['results'][0]['seller_kind'] == 'externo'
    assert auth_client.get(f'{URL}{comision.pk}/').json()['seller_kind'] == 'externo'
    assert auth_client.get(URL).json()['results'][0]['seller_kind'] == 'externo'


def test_alta_de_un_vendedor_que_no_entra_al_sistema(admin, auth_client):
    r = auth_client.post(SELLERS, {**FICHA, 'name': '  Corredora Luna  ', 'email': 'luna@corredores.do'}, format='json')
    assert r.status_code == 201, r.json()
    fila = r.json()
    assert (fila['name'], fila['user'], fila['has_access'], fila['is_active']) == ('Corredora Luna', None, False, True)
    assert fila['email'] == 'luna@corredores.do' and fila['id_number'] == '03101234567'
    vendedor = SellerProfile.objects.get(pk=fila['id'])
    assert vendedor.user_id is None and str(vendedor) == 'Corredora Luna'
    log = AuditLog.objects.get(model_name='SellerProfile')
    assert log.action == 'create' and log.changes['bank_account_number']['new'] == '…3456'
    assert _fila(auth_client, fila['id'])['name'] == 'Corredora Luna'

    # Vende y cobra comisión como cualquier otro.
    venta = _venta(admin, seller=vendedor)
    comision = _comision(venta)
    detalle = auth_client.get(f'{BASE}/sales/{venta.pk}/').json()
    assert (detalle['seller'], detalle['seller_name'], detalle['seller_kind']) == (fila['id'], 'Corredora Luna', 'externo')
    assert auth_client.get(f'{URL}{comision.pk}/').json()['seller_name'] == 'Corredora Luna'
    resumen = auth_client.get(f'{URL}summary/', {'seller': fila['id']}).json()
    assert [(f['seller'], f['seller_name']) for f in resumen] == [(fila['id'], 'Corredora Luna')]
    assert _fila(auth_client, fila['id'])['active_sales'] == 1


def test_alta_de_un_vendedor_que_ya_es_del_equipo(admin, auth_client, user_factory):
    ana = user_factory(role='manager', first_name='Ana', last_name='Activa')
    r = auth_client.post(SELLERS, {'kind': 'oficina', 'user': ana.pk, 'name': 'se ignora'}, format='json')
    assert r.status_code == 201, r.json()
    assert (r.json()['name'], r.json()['user'], r.json()['has_access']) == ('Ana Activa', ana.pk, True)
    assert SellerProfile.objects.get(user=ana).name == ''
    # Ni dos veces, ni de otra financiera, ni uno dado de baja.
    assert 'user' in auth_client.post(SELLERS, {'kind': 'oficina', 'user': ana.pk}, format='json').json()
    ajeno = user_factory(tenant=None, role='admin')
    baja = user_factory(role='manager', is_active=False)
    for usuario in (ajeno, baja):
        r = auth_client.post(SELLERS, {'kind': 'oficina', 'user': usuario.pk}, format='json')
        assert r.status_code == 400 and 'user' in r.json()
    assert SellerProfile.objects.count() == 1


def test_alta_valida_el_cuerpo_y_exige_ajustes(admin, auth_client, user_factory):
    r = auth_client.post(SELLERS, {'kind': 'externo'}, format='json')
    assert r.status_code == 400 and 'name' in r.json()  # sin usuario hace falta el nombre
    assert auth_client.post(SELLERS, {'name': 'Sin tipo'}, format='json').status_code == 400
    assert auth_client.post(SELLERS, {'kind': 'externo', 'name': 'x' * 151}, format='json').status_code == 400
    assert auth_client.post(SELLERS, [1], format='json').status_code == 400
    gerente = _cliente(user_factory(role='manager'))
    assert gerente.post(SELLERS, {'kind': 'externo', 'name': 'Luna'}, format='json').status_code == 403
    assert not SellerProfile.objects.exists()


def test_candidatos_son_los_del_equipo_que_aun_no_son_vendedores(admin, auth_client, user_factory):
    ana = user_factory(role='manager', first_name='Ana', last_name='Activa')
    ya = user_factory(role='manager')
    SellerProfile.objects.create(user=ya)
    user_factory(role='manager', is_active=False)
    user_factory(tenant=None, role='admin')
    filas = auth_client.get(f'{SELLERS}candidates/').json()
    assert {f['id'] for f in filas} == {admin.pk, ana.pk}
    assert next(f for f in filas if f['id'] == ana.pk) == {'id': ana.pk, 'name': 'Ana Activa', 'email': ana.email}
    assert _cliente(user_factory(role='manager')).get(f'{SELLERS}candidates/').status_code == 403


def test_put_cambia_y_audita(admin, auth_client):
    sid = _sid(admin)
    assert auth_client.put(f'{SELLERS}{sid}/', {'kind': 'externo'}, format='json').status_code == 200
    r = auth_client.put(f'{SELLERS}{sid}/', {'kind': 'oficina', 'notes': 'Pasó a planilla'}, format='json')
    assert r.status_code == 200 and r.json()['kind'] == 'oficina'
    assert SellerProfile.objects.count() == 1
    logs = AuditLog.objects.filter(model_name='SellerProfile').order_by('timestamp')
    assert [log.action for log in logs] == ['update', 'update']
    assert logs[1].changes == {'kind': {'old': 'externo', 'new': 'oficina'}, 'notes': {'old': '', 'new': 'Pasó a planilla'}}


def test_put_valida_el_cuerpo_y_el_vendedor(admin, auth_client, user_factory):
    sid = _sid(admin)
    assert auth_client.put(f'{SELLERS}{sid}/', {'kind': 'otro'}, format='json').status_code == 400
    assert auth_client.put(f'{SELLERS}{sid}/', {}, format='json').status_code == 400
    assert auth_client.put(f'{SELLERS}{sid}/', {'kind': 'externo', 'notes': 'x' * 256}, format='json').status_code == 400
    assert auth_client.put(f'{SELLERS}{sid}/', [1], format='json').status_code == 400
    assert auth_client.put(f'{SELLERS}{uuid4()}/', {'kind': 'externo'}, format='json').status_code == 404
    assert auth_client.put(f'{SELLERS}999999999/', {'kind': 'externo'}, format='json').status_code == 404
    # El vendedor de un usuario de otra financiera no existe para ésta.
    ajeno = SellerProfile.objects.create(user=user_factory(tenant=None, role='admin'))
    assert auth_client.put(f'{SELLERS}{ajeno.pk}/', {'kind': 'externo'}, format='json').status_code == 404
    assert str(ajeno.pk) not in {f['id'] for f in auth_client.get(SELLERS).json()}
    assert SellerProfile.objects.get(user=admin).kind == 'oficina'
    assert not AuditLog.objects.filter(model_name='SellerProfile').exists()


def test_cambiar_al_vendedor_exige_ajustes(admin, user_factory):
    gerente = _cliente(user_factory(role='manager'))
    r = gerente.put(f'{SELLERS}{_sid(admin)}/', {'kind': 'externo'}, format='json')
    assert r.status_code == 403
    assert SellerProfile.objects.get(user=admin).kind == 'oficina'


def test_a_un_vendedor_sin_acceso_se_le_enlaza_su_usuario_y_no_se_cambia_por_otro(admin, auth_client, user_factory):
    luna = SellerProfile.objects.create(name='Corredora Luna', kind='externo')
    assert auth_client.put(f'{SELLERS}{luna.pk}/', {'kind': 'externo'}, format='json').status_code == 400  # sin nombre
    r = auth_client.put(f'{SELLERS}{luna.pk}/', {'kind': 'externo', 'name': 'Luna Pérez'}, format='json')
    assert r.status_code == 200 and r.json()['name'] == 'Luna Pérez'

    nueva = user_factory(role='viewer', first_name='Luna', last_name='Con Acceso')
    otro = user_factory(role='viewer')
    SellerProfile.objects.create(user=otro)
    r = auth_client.put(f'{SELLERS}{luna.pk}/', {'kind': 'externo', 'name': 'Luna Pérez', 'user': otro.pk}, format='json')
    assert r.status_code == 400 and 'user' in r.json()  # ese ya es vendedor
    r = auth_client.put(f'{SELLERS}{luna.pk}/', {'kind': 'externo', 'name': 'Luna Pérez', 'user': nueva.pk}, format='json')
    assert r.status_code == 200, r.json()
    assert (r.json()['user'], r.json()['name'], r.json()['has_access']) == (nueva.pk, 'Luna Con Acceso', True)
    luna.refresh_from_db()
    assert luna.user_id == nueva.pk and luna.name == ''
    assert AuditLog.objects.filter(model_name='SellerProfile').latest('timestamp').changes['user'] == {
        'old': None, 'new': nueva.pk,
    }
    # Con usuario ya no se cambia por otro; mandar el mismo (o ninguno) no molesta.
    libre = user_factory(role='viewer')
    r = auth_client.put(f'{SELLERS}{luna.pk}/', {'kind': 'externo', 'user': libre.pk}, format='json')
    assert r.status_code == 400 and 'user' in r.json()
    assert auth_client.put(f'{SELLERS}{luna.pk}/', {'kind': 'externo', 'user': nueva.pk}, format='json').status_code == 200
    assert auth_client.put(f'{SELLERS}{luna.pk}/', {'kind': 'externo'}, format='json').status_code == 200


def test_dar_de_baja_a_un_vendedor(admin, auth_client, user_factory):
    luna = SellerProfile.objects.create(name='Corredora Luna', kind='externo')
    _venta(admin, seller=luna)
    r = auth_client.put(f'{SELLERS}{luna.pk}/', {'kind': 'externo', 'name': 'Corredora Luna', 'is_active': False}, format='json')
    assert r.status_code == 200 and r.json()['is_active'] is False and r.json()['active_sales'] == 1
    assert _fila(auth_client, str(luna.pk))['is_active'] is False  # sigue en la lista, con sus ventas
    # Un vendedor cuyo usuario se dio de baja tampoco está activo.
    baja = SellerProfile.objects.create(user=user_factory(role='manager', is_active=False))
    fila = _fila(auth_client, str(baja.pk))
    assert (fila['is_active'], fila['has_access'], fila['is_selling']) == (False, False, True)


def test_lista_de_vendedores(admin, auth_client, user_factory):
    activo = user_factory(role='manager', first_name='Ana', last_name='Activa')
    user_factory(role='manager')  # del equipo, pero no es vendedor: no sale
    _venta(admin, seller=activo)
    _venta(admin, seller=activo)
    SellerProfile.objects.filter(user=activo).update(kind='externo')
    luna = SellerProfile.objects.create(name='Corredora Luna', kind='externo')

    filas = auth_client.get(SELLERS).json()
    por_id = {fila['id']: fila for fila in filas}
    assert set(por_id) == {_sid(activo), str(luna.pk)}
    assert [fila['name'] for fila in filas] == ['Ana Activa', 'Corredora Luna']
    assert por_id[_sid(activo)] == {
        'id': _sid(activo), 'user': activo.pk, 'name': 'Ana Activa', 'kind': 'externo', 'notes': '',
        'email': activo.email, 'photo': None, 'id_type': '', 'id_number': '', 'phone': '', 'address': '',
        'bank_name': '', 'bank_account_type': '', 'bank_account_number': '',
        'active_sales': 2, 'has_access': True, 'is_active': True, 'is_selling': True,
    }
    assert (por_id[str(luna.pk)]['user'], por_id[str(luna.pk)]['email'], por_id[str(luna.pk)]['active_sales']) == (None, '', 0)


def test_ficha_completa_del_vendedor_se_guarda_y_la_auditoria_no_lleva_la_cuenta(admin, auth_client):
    sid = _sid(admin)
    r = auth_client.put(f'{SELLERS}{sid}/', FICHA, format='json')
    assert r.status_code == 200, r.json()
    fila = r.json()
    assert fila['id_number'] == '03101234567' and fila['bank_account_number'] == '790123456'
    ficha = SellerProfile.objects.get(user=admin)
    assert (ficha.id_type, ficha.phone, ficha.bank_name) == ('cedula', '809-555-0101', 'Banco Popular')
    log = AuditLog.objects.get(model_name='SellerProfile')
    assert log.changes['bank_account_number']['new'] == '…3456'
    # Sin tocar nada, no hay cambio ni segunda entrada de auditoría.
    assert auth_client.put(f'{SELLERS}{sid}/', FICHA, format='json').status_code == 200
    assert AuditLog.objects.filter(model_name='SellerProfile').count() == 1


@pytest.mark.parametrize('cambio,campo', [
    ({'id_number': '123'}, 'id_number'),
    ({'id_type': ''}, 'id_type'),
    ({'id_number': ''}, 'id_number'),
    ({'id_type': 'rnc'}, 'id_number'),
    ({'bank_name': ''}, 'bank_name'),
    ({'bank_account_type': 'otra'}, 'bank_account_type'),
])
def test_ficha_del_vendedor_valida_documento_y_cuenta(admin, auth_client, cambio, campo):
    r = auth_client.put(f'{SELLERS}{_sid(admin)}/', {**FICHA, **cambio}, format='json')
    assert r.status_code == 400 and campo in r.json()
    assert SellerProfile.objects.get(user=admin).kind == 'oficina'


def test_documento_y_cuenta_del_vendedor_solo_los_ve_quien_administra(admin, auth_client, user_factory):
    sid = _sid(admin)
    auth_client.put(f'{SELLERS}{sid}/', FICHA, format='json')
    propio = _fila(auth_client, sid)
    assert propio['id_number'] == '03101234567' and propio['bank_account_number'] == '790123456'
    fila = _fila(_cliente(user_factory(role='manager')), sid)
    assert fila['kind'] == 'externo'
    assert (fila['id_number'], fila['phone'], fila['address'], fila['bank_account_number']) == ('', '', '', '')


def test_comprobante_de_comision_lleva_los_datos_del_vendedor(admin, auth_client):
    from apps.constructora.printouts import commission_receipt_data, render_commission_receipt

    auth_client.put(f'{SELLERS}{_sid(admin)}/', FICHA, format='json')
    datos = commission_receipt_data(_comision(_venta(admin)))
    assert 'Cédula 03101234567' in datos['seller_lines'] and 'Tel. 809-555-0101' in datos['seller_lines']
    assert datos['seller_account'] == 'Banco Popular · Ahorros · 790123456'
    assert admin.email in datos['seller_lines']
    # El de un vendedor sin usuario sale con su nombre y su correo de contacto (o sin correo).
    luna = SellerProfile.objects.create(name='Corredora Luna', kind='externo', email='luna@corredores.do')
    comision = _comision(_venta(admin, seller=luna))
    assert 'luna@corredores.do' in commission_receipt_data(comision)['seller_lines']
    sola = SellerProfile.objects.create(name='Sin Correo', kind='externo')
    assert commission_receipt_data(_comision(_venta(admin, seller=sola)))['seller_lines'] == []
    Commission.objects.filter(pk=comision.pk).update(status='pagada', paid_at='2026-06-02')
    comision.refresh_from_db()
    assert render_commission_receipt(comision, user=admin)[:4] == b'%PDF'


def _foto(nombre='foto.png', formato='PNG'):
    import io

    from django.core.files.uploadedfile import SimpleUploadedFile
    from PIL import Image

    buf = io.BytesIO()
    Image.new('RGB', (8, 8), (22, 51, 0)).save(buf, formato)
    return SimpleUploadedFile(nombre, buf.getvalue(), content_type=f'image/{formato.lower()}')


def test_foto_del_vendedor_se_sube_se_cambia_y_se_quita(admin, auth_client, user_factory):
    sid = _sid(admin)
    assert _fila(auth_client, sid)['photo'] is None

    r = auth_client.post(f'{SELLERS}{sid}/photo/', {'image': _foto()}, format='multipart')
    assert r.status_code == 200, r.content
    assert r.json()['photo'].startswith('http')
    perfil = SellerProfile.objects.get(user=admin)
    primera = perfil.photo.name
    assert 'constructora/sellers' in primera and perfil.photo.storage.exists(primera)

    # La foto la ve también quien no administra (lista de vendedores).
    assert _fila(_cliente(user_factory(role='manager')), sid)['photo']

    r = auth_client.post(f'{SELLERS}{sid}/photo/', {'image': _foto('otra.png')}, format='multipart')
    assert r.status_code == 200
    perfil.refresh_from_db()
    assert perfil.photo.name != primera

    r = auth_client.delete(f'{SELLERS}{sid}/photo/')
    assert r.status_code == 200 and r.json()['photo'] is None
    perfil.refresh_from_db()
    assert not perfil.photo
    assert auth_client.delete(f'{SELLERS}{sid}/photo/').status_code == 200  # quitar dos veces no falla
    assert AuditLog.objects.filter(model_name='SellerProfile', changes__has_key='photo').count() == 3

    # También la de un vendedor sin usuario.
    luna = SellerProfile.objects.create(name='Corredora Luna', kind='externo')
    r = auth_client.post(f'{SELLERS}{luna.pk}/photo/', {'image': _foto()}, format='multipart')
    assert r.status_code == 200 and r.json()['photo'] and r.json()['name'] == 'Corredora Luna'


def test_foto_del_vendedor_valida_archivo_vendedor_y_permiso(admin, auth_client, user_factory):
    from django.core.files.uploadedfile import SimpleUploadedFile

    url = f'{SELLERS}{_sid(admin)}/photo/'
    assert auth_client.post(url, {}, format='multipart').status_code == 400
    assert auth_client.post(
        url, {'image': SimpleUploadedFile('foto.pdf', b'%PDF-1.4')}, format='multipart',
    ).status_code == 400
    assert auth_client.post(f'{SELLERS}{uuid4()}/photo/', {'image': _foto()}, format='multipart').status_code == 404
    assert auth_client.delete(f'{SELLERS}{uuid4()}/photo/').status_code == 404
    gerente = _cliente(user_factory(role='manager'))
    assert gerente.post(url, {'image': _foto()}, format='multipart').status_code == 403
    assert gerente.delete(url).status_code == 403
    assert not SellerProfile.objects.get(user=admin).photo


def test_correo_de_contacto_del_vendedor(admin, auth_client):
    sid = _sid(admin)
    assert _fila(auth_client, sid)['email'] == admin.email  # sin correo propio: el de su usuario

    r = auth_client.put(f'{SELLERS}{sid}/', {**FICHA, 'email': 'Ventas@Corredor.do'}, format='json')
    assert r.status_code == 200 and r.json()['email'] == 'Ventas@Corredor.do'
    assert _fila(auth_client, sid)['email'] == 'Ventas@Corredor.do'
    admin.refresh_from_db()
    assert admin.email != 'Ventas@Corredor.do'  # el correo con que entra no se toca

    # El mismo de su usuario no se copia; vacío vuelve al del usuario.
    auth_client.put(f'{SELLERS}{sid}/', {**FICHA, 'email': admin.email.upper()}, format='json')
    assert SellerProfile.objects.get(user=admin).email == ''
    assert _fila(auth_client, sid)['email'] == admin.email
    assert auth_client.put(f'{SELLERS}{sid}/', {**FICHA, 'email': 'no-es-correo'}, format='json').status_code == 400


def test_guardar_la_ficha_no_borra_la_foto(admin, auth_client):
    sid = _sid(admin)
    auth_client.post(f'{SELLERS}{sid}/photo/', {'image': _foto()}, format='multipart')
    r = auth_client.put(f'{SELLERS}{sid}/', FICHA, format='json')
    assert r.status_code == 200 and r.json()['photo']


def test_lista_de_vendedores_no_cuenta_ventas_canceladas(admin, auth_client, user_factory):
    from apps.constructora.models import Sale

    vendedor = user_factory(role='manager')
    venta = _venta(admin, seller=vendedor)
    Sale.objects.filter(pk=venta.pk).update(status='cancelada')
    assert _fila(auth_client, _sid(vendedor))['active_sales'] == 0


def test_lista_de_vendedores_sin_consultas_por_fila(admin, auth_client, user_factory):
    for _ in range(2):
        user_factory(role='manager')
    auth_client.get(SELLERS)
    with CaptureQueriesContext(connection) as pocos:
        auth_client.get(SELLERS)
    for _ in range(5):
        u = user_factory(role='manager')
        SellerProfile.objects.create(user=u, kind='externo')
    with CaptureQueriesContext(connection) as muchos:
        auth_client.get(SELLERS)
    assert len(muchos) == len(pocos)


def test_gerente_ve_la_lista_y_cajero_tambien(admin, user_factory):
    assert _cliente(user_factory(role='manager')).get(SELLERS).status_code == 200
    assert _cliente(user_factory(role='cashier')).get(SELLERS).status_code == 200


def test_ventas_y_comisiones_sin_consultas_por_fila(admin, auth_client, user_factory):
    for _ in range(2):
        v = user_factory(role='manager')
        _venta(admin, seller=v)
    auth_client.get(f'{BASE}/sales/')
    auth_client.get(URL)
    with CaptureQueriesContext(connection) as pocas_v:
        auth_client.get(f'{BASE}/sales/')
    with CaptureQueriesContext(connection) as pocas_c:
        auth_client.get(URL)
    for _ in range(4):
        v = user_factory(role='manager')
        SellerProfile.objects.create(user=v, kind='externo')
        _venta(admin, seller=v)
    with CaptureQueriesContext(connection) as muchas_v:
        auth_client.get(f'{BASE}/sales/')
    with CaptureQueriesContext(connection) as muchas_c:
        auth_client.get(URL)
    assert len(muchas_v) == len(pocas_v)
    assert len(muchas_c) == len(pocas_c)


def test_resumen_y_filtro_por_tipo_de_vendedor(admin, auth_client, user_factory):
    externo = user_factory(role='manager')
    de_oficina = user_factory(role='manager')
    SellerProfile.objects.create(user=externo, kind='externo')
    SellerProfile.objects.create(user=de_oficina, kind='oficina')
    _venta(admin, seller=externo)
    _venta(admin, seller=externo)
    _venta(admin, seller=de_oficina)
    _venta(admin)  # admin sin ficha

    filas = auth_client.get(f'{URL}summary/').json()
    tipos = {fila['seller']: fila['seller_kind'] for fila in filas}
    assert tipos == {_sid(externo): 'externo', _sid(de_oficina): 'oficina', _sid(admin): 'oficina'}
    conteo = {k: len({f['seller'] for f in filas if f['seller_kind'] == k}) for k in ('externo', 'oficina')}
    assert conteo == {'externo': 1, 'oficina': 2}

    solo_externos = auth_client.get(f'{URL}summary/', {'seller_kind': 'externo'}).json()
    assert {f['seller'] for f in solo_externos} == {_sid(externo)}
    solo_oficina = auth_client.get(f'{URL}summary/', {'seller_kind': 'oficina'}).json()
    assert {f['seller'] for f in solo_oficina} == {_sid(de_oficina), _sid(admin)}
    lista = auth_client.get(URL, {'seller_kind': 'externo'}).json()['results']
    assert len(lista) == 2 and {c['seller'] for c in lista} == {_sid(externo)}
    assert len(auth_client.get(URL, {'seller_kind': 'oficina'}).json()['results']) == 2
    assert auth_client.get(URL, {'seller_kind': 'raro'}).status_code == 400


# ---------------------------------------------------------------------------
# Pago en lote
# ---------------------------------------------------------------------------


def _lote(client, comisiones, **extra):
    cuerpo = {'ids': [str(c.pk) for c in comisiones], 'destination': 'banco', **extra}
    return client.post(LOTE, cuerpo, format='json')


def test_lote_de_tres_en_dolares_a_banco(admin, auth_client):
    comisiones = _ganadas(admin, 3)
    cuenta = _cuenta('USD')
    r = _lote(auth_client, comisiones, bank_account=str(cuenta.pk), reference='TRF-77', date=str(_hoy()))
    assert r.status_code == 200, r.json()
    data = r.json()
    assert data['paid'] == 3 and data['currency'] == 'USD' and data['total'] == '8033.64'
    assert {c['status'] for c in data['commissions']} == {'pagada'}
    assert len(data['commissions']) == 3
    for c in comisiones:
        c.refresh_from_db()
        assert c.status == 'pagada' and c.paid_by == admin and c.paid_reference == 'TRF-77'
        assert c.bank_account == cuenta and c.bank_movement is not None
    movs = BankMovement.objects.filter(category='seller_commission')
    assert movs.count() == 3 and {m.reference for m in movs} == {'TRF-77'}
    assert all(m.account == cuenta and m.movement_type == 'outflow' for m in movs)
    assert str(sum(m.amount.amount for m in movs)) == '8033.64'
    assert AuditLog.objects.filter(model_name='Commission', action='payment').count() == 3


def test_lote_a_caja_en_pesos(admin, auth_client, turno):
    comisiones = _ganadas(admin, 2, currency='DOP')
    r = _lote(auth_client, comisiones, destination='caja', reference='EF-1')
    assert r.status_code == 200, r.json()
    assert r.json()['paid'] == 2 and r.json()['currency'] == 'DOP'
    movs = CashMovement.objects.filter(category='seller_commission')
    assert movs.count() == 2 and {m.reference for m in movs} == {'EF-1'} and {m.session_id for m in movs} == {turno.pk}


def test_una_pendiente_en_el_lote_no_paga_ninguna(admin, auth_client):
    ganadas = _ganadas(admin, 2)
    pendiente = _comision(_venta(admin))
    cuenta = _cuenta('USD')
    r = _lote(auth_client, [*ganadas, pendiente], bank_account=str(cuenta.pk))
    assert r.status_code == 400
    assert r.json()['code'] == 'no_ganada' and r.json()['ids'] == [str(pendiente.pk)]
    assert not Commission.objects.filter(status='pagada').exists()
    assert not BankMovement.objects.filter(category='seller_commission').exists()


def test_mezcla_de_monedas(admin, auth_client):
    usd = _ganadas(admin, 1)
    dop = _ganadas(admin, 1, currency='DOP')
    cuenta = _cuenta('USD')
    r = _lote(auth_client, [*usd, *dop], bank_account=str(cuenta.pk))
    assert r.status_code == 400 and r.json()['code'] == 'monedas_mezcladas'
    assert not Commission.objects.filter(status='pagada').exists()


def test_lote_en_dolares_a_caja_se_rechaza_como_el_pago_individual(admin, auth_client, turno):
    comisiones = _ganadas(admin, 2)
    r = _lote(auth_client, comisiones, destination='caja')
    assert r.status_code == 400 and r.json()['code'] == 'efectivo_moneda'
    individual = auth_client.post(f'{URL}{comisiones[0].pk}/pay/', {'destination': 'caja'}, format='json')
    assert individual.json()['code'] == 'efectivo_moneda'
    assert not Commission.objects.filter(status='pagada').exists()


def test_lote_a_caja_sin_turno(admin, auth_client):
    comisiones = _ganadas(admin, 1, currency='DOP')
    r = _lote(auth_client, comisiones, destination='caja')
    assert r.status_code == 400 and r.json()['code'] == 'sin_turno'


def test_lote_cuenta_invalida(admin, auth_client):
    comisiones = _ganadas(admin, 2)
    assert _lote(auth_client, comisiones).json()['code'] == 'cuenta'
    r = _lote(auth_client, comisiones, bank_account=str(_cuenta('DOP').pk))
    assert r.status_code == 400 and r.json()['code'] == 'moneda_cuenta'
    inactiva = _cuenta('USD', is_active=False)
    assert _lote(auth_client, comisiones, bank_account=str(inactiva.pk)).json()['code'] == 'cuenta'
    assert not Commission.objects.filter(status='pagada').exists()


def test_lote_forma_del_cuerpo(admin, auth_client):
    comisiones = _ganadas(admin, 2)
    cuenta = str(_cuenta('USD').pk)
    ids = [str(c.pk) for c in comisiones]
    assert auth_client.post(LOTE, [1], format='json').status_code == 400
    assert auth_client.post(LOTE, {'destination': 'banco', 'bank_account': cuenta}, format='json').status_code == 400
    assert auth_client.post(
        LOTE, {'ids': [], 'destination': 'banco', 'bank_account': cuenta}, format='json',
    ).status_code == 400
    # repetidos
    r = auth_client.post(LOTE, {'ids': [ids[0], ids[0]], 'destination': 'banco', 'bank_account': cuenta}, format='json')
    assert r.status_code == 400 and 'ids' in r.json()
    # más de 100
    r = auth_client.post(
        LOTE, {'ids': [str(uuid4()) for _ in range(101)], 'destination': 'banco', 'bank_account': cuenta},
        format='json',
    )
    assert r.status_code == 400 and 'ids' in r.json()
    # no existe
    fantasma = str(uuid4())
    r = auth_client.post(
        LOTE, {'ids': [ids[0], fantasma], 'destination': 'banco', 'bank_account': cuenta}, format='json',
    )
    assert r.status_code == 400 and r.json()['code'] == 'no_existe' and r.json()['ids'] == [fantasma]
    # fecha futura
    r = auth_client.post(
        LOTE, {'ids': ids, 'destination': 'banco', 'bank_account': cuenta, 'date': '2999-01-01'}, format='json',
    )
    assert r.status_code == 400
    assert not Commission.objects.filter(status='pagada').exists()


def test_lote_exige_gestion_de_comisiones(admin, user_factory):
    comisiones = _ganadas(admin, 1)
    gerente = _cliente(user_factory(role='manager'))
    r = _lote(gerente, comisiones, bank_account=str(_cuenta('USD').pk))
    assert r.status_code == 403
    assert not Commission.objects.filter(status='pagada').exists()


def test_el_lote_reusa_el_pago_individual(admin):
    comisiones = _ganadas(admin, 2)
    cuenta = _cuenta('USD')
    with mock.patch(
        'apps.constructora.commissions._apply_payment', wraps=__import__(
            'apps.constructora.commissions', fromlist=['_apply_payment'],
        )._apply_payment,
    ) as aplicar:
        pagadas = pay_commissions_batch(
            comisiones, destination='banco', bank_account=cuenta, reference='R', date=_hoy(), user=admin,
        )
    assert aplicar.call_count == 2 and len(pagadas) == 2


def test_el_servicio_del_lote_es_todo_o_nada(admin):
    comisiones = _ganadas(admin, 2)
    cuenta = _cuenta('USD')
    with mock.patch(
        'apps.constructora.commissions._apply_payment', side_effect=[None, RuntimeError('falla a mitad')],
    ), pytest.raises(RuntimeError):
        pay_commissions_batch(
            comisiones, destination='banco', bank_account=cuenta, reference='R', date=_hoy(), user=admin,
        )
    assert not Commission.objects.filter(status='pagada').exists()


def test_el_servicio_del_lote_levanta_commission_error(admin):
    pendiente = _comision(_venta(admin))
    with pytest.raises(CommissionError) as exc:
        pay_commissions_batch(
            [pendiente], destination='banco', bank_account=_cuenta('USD'), reference='', date=_hoy(), user=admin,
        )
    assert exc.value.code == 'no_ganada'


@pytest.mark.django_db(transaction=True)
def test_dos_lotes_que_se_cruzan_pagan_cada_comision_una_vez(comision_ganada, tenant):
    comision, cuenta, usuario = comision_ganada
    barrera = threading.Barrier(2, timeout=10)
    resultados = []

    def pagar():
        conn = connections['default']
        conn.set_tenant(tenant)
        try:
            barrera.wait()
            pay_commissions_batch(
                [Commission.objects.get(pk=comision.pk)], destination='banco', bank_account=cuenta,
                reference='LOTE', date=_hoy(), user=usuario,
            )
            resultados.append('ok')
        except CommissionError as exc:
            resultados.append(exc.code)
        except Exception as exc:  # noqa: BLE001
            resultados.append(repr(exc))
        finally:
            conn.close()

    hilos = [threading.Thread(target=pagar, daemon=True) for _ in range(2)]
    for h in hilos:
        h.start()
    for h in hilos:
        h.join(timeout=30)

    assert sorted(resultados) == ['no_ganada', 'ok']
    assert BankMovement.objects.filter(category='seller_commission').count() == 1
    assert Commission.objects.get(pk=comision.pk).status == 'pagada'


# ---------------------------------------------------------------------------
# Código opcional al pagar (commission_pay_requires_totp)
# ---------------------------------------------------------------------------


def _pagar_uno(client, comision, cuenta, **extra):
    return client.post(
        f'{URL}{comision.pk}/pay/', {'destination': 'banco', 'bank_account': str(cuenta.pk), **extra}, format='json',
    )


def test_el_interruptor_nace_apagado(admin, auth_client):
    assert auth_client.get(f'{BASE}/settings/').json()['commission_pay_requires_totp'] is False
    r = auth_client.patch(f'{BASE}/settings/', {'commission_pay_requires_totp': True}, format='json')
    assert r.status_code == 200 and r.json()['commission_pay_requires_totp'] is True
    assert ConstructoraSettings.objects.get().commission_pay_requires_totp is True


def test_apagado_paga_como_hoy(admin, auth_client):
    comisiones = _ganadas(admin, 2)
    cuenta = _cuenta('USD')
    assert _pagar_uno(auth_client, comisiones[0], cuenta).status_code == 200
    r = _lote(auth_client, comisiones[1:], bank_account=str(cuenta.pk))
    assert r.status_code == 200
    log = AuditLog.objects.filter(model_name='Commission', action='payment').first()
    assert 'authorized_by' not in log.extra_data


@pytest.mark.parametrize('lote', [False, True])
def test_con_codigo_exigido_sin_codigo_no_paga(admin, auth_client, autorizador, reloj, lote):
    _ajustes(commission_pay_requires_totp=True)
    comisiones = _ganadas(admin, 1)
    cuenta = _cuenta('USD')
    pagar = (lambda **kw: _lote(auth_client, comisiones, bank_account=str(cuenta.pk), **kw)) if lote else (
        lambda **kw: _pagar_uno(auth_client, comisiones[0], cuenta, **kw))
    r = pagar()
    assert r.status_code == 400 and 'authorizer_id' in r.json()
    r = pagar(authorizer_id=autorizador.pk)
    assert r.status_code == 400 and 'code' in r.json()
    assert not Commission.objects.filter(status='pagada').exists()
    assert cache.get(f'revert_auth_fail:{autorizador.pk}') is None


@pytest.mark.parametrize('lote', [False, True])
def test_lo_demas_se_valida_antes_de_gastar_el_codigo(admin, auth_client, autorizador, reloj, lote):
    _ajustes(commission_pay_requires_totp=True)
    pendiente = _comision(_venta(admin))
    cuenta = _cuenta('USD')
    malo = _malo(autorizador, reloj)
    if lote:
        r = _lote(auth_client, [pendiente], bank_account=str(cuenta.pk), authorizer_id=autorizador.pk, code=malo)
        assert r.json()['code'] == 'no_ganada'
    else:
        r = _pagar_uno(auth_client, pendiente, cuenta, authorizer_id=autorizador.pk, code=malo)
        assert r.json()['code'] == 'estado'
    assert r.status_code == 400
    assert cache.get(f'revert_auth_fail:{autorizador.pk}') is None
    assert not AuditLog.objects.filter(extra_data__event='commission_pay_auth_failed').exists()


@pytest.mark.parametrize('lote', [False, True])
def test_codigo_malo_cuenta_intento_y_no_paga(admin, auth_client, autorizador, reloj, lote):
    _ajustes(commission_pay_requires_totp=True)
    comisiones = _ganadas(admin, 2)
    cuenta = _cuenta('USD')
    for quedan in (2, 1, 0):
        malo = _malo(autorizador, reloj)
        if lote:
            r = _lote(auth_client, comisiones, bank_account=str(cuenta.pk), authorizer_id=autorizador.pk, code=malo)
        else:
            r = _pagar_uno(auth_client, comisiones[0], cuenta, authorizer_id=autorizador.pk, code=malo)
        assert r.status_code == 400
        assert r.json() == {'code': [f'Código incorrecto. Quedan {quedan} intentos.']}
    bueno = _codigo(autorizador, reloj)
    if lote:
        r = _lote(auth_client, comisiones, bank_account=str(cuenta.pk), authorizer_id=autorizador.pk, code=bueno)
    else:
        r = _pagar_uno(auth_client, comisiones[0], cuenta, authorizer_id=autorizador.pk, code=bueno)
    assert r.status_code == 429
    assert not Commission.objects.filter(status='pagada').exists()
    assert not BankMovement.objects.filter(category='seller_commission').exists()
    fallos = AuditLog.objects.filter(extra_data__event='commission_pay_auth_failed')
    assert fallos.count() == 3
    for log in fallos:
        assert log.model_name == 'Commission' and log.extra_data['authorizer_id'] == autorizador.pk
        assert bueno not in str(log.extra_data)


def test_codigo_bueno_paga_un_lote_y_audita_al_autorizador(admin, auth_client, autorizador, reloj):
    _ajustes(commission_pay_requires_totp=True)
    comisiones = _ganadas(admin, 2)
    cuenta = _cuenta('USD')
    r = _lote(
        auth_client, comisiones, bank_account=str(cuenta.pk), authorizer_id=autorizador.pk,
        code=_codigo(autorizador, reloj),
    )
    assert r.status_code == 200, r.json()
    assert r.json()['paid'] == 2
    logs = AuditLog.objects.filter(model_name='Commission', action='payment')
    assert logs.count() == 2
    for log in logs:
        assert log.extra_data['authorized_by'] == {'id': autorizador.pk, 'name': autorizador.get_full_name()}


def test_codigo_bueno_paga_una_comision_y_audita_al_autorizador(admin, auth_client, autorizador, reloj):
    _ajustes(commission_pay_requires_totp=True)
    comision = _ganadas(admin, 1)[0]
    cuenta = _cuenta('USD')
    r = _pagar_uno(auth_client, comision, cuenta, authorizer_id=autorizador.pk, code=_codigo(autorizador, reloj))
    assert r.status_code == 200, r.json()
    comision.refresh_from_db()
    assert comision.status == 'pagada'
    log = AuditLog.objects.get(model_name='Commission', object_id=str(comision.pk), action='payment')
    assert log.extra_data['authorized_by'] == {'id': autorizador.pk, 'name': autorizador.get_full_name()}


@pytest.mark.parametrize('raro', ['²', '٣', 'abc', '99999999999999999999'])
def test_la_ficha_con_un_id_raro_da_404_y_no_500(admin, auth_client, raro):
    resp = auth_client.put(f'{SELLERS}{raro}/', {'kind': 'externo'}, format='json')
    assert resp.status_code == 404


def test_el_resumen_con_un_vendedor_raro_da_400_y_no_500(admin, auth_client):
    resp = auth_client.get(f'{BASE}/commissions/summary/', {'seller': '²'})
    assert resp.status_code == 400
