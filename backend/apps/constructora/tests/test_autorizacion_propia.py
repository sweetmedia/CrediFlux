"""Nadie autoriza su propia solicitud, salvo el dueño (`apps/users/authorizers.py`).

Vale para las tres acciones de la constructora que piden el código de un dueño o administrador
(anular un pago, cancelar una venta y pagar una comisión) y para la lista de autorizadores, que
además se abre a quien tenga cualquiera de los permisos que la necesitan.
"""
import pyotp
import pytest
from rest_framework.test import APIClient

from apps.constructora.models import Commission, Sale, SalePayment
from apps.users.models_roles import Role

from .test_commissions import _cuenta, _ganada, _venta
from .test_commissions import turno  # noqa: F401 — fixture
from .test_rescates_comisiones import _ajustes, _pagar_uno
from .test_rescates_ventas import _cancelar
from .test_void import HOST, _anular, _codigo, _pagar
from .test_void import _cache_limpia, reloj, venta_rd  # noqa: F401 — fixtures

AUTORIZADORES = '/api/users/authorizers/'
# El mismo rechazo que el reverso de pagos (`apps.users.authorizers.AUTORIZACION_PROPIA`).
PROPIA = {'authorizer_id': ['No puedes autorizar tu propia solicitud. Pide el código al dueño o a otro administrador.']}


def _cliente(user):
    client = APIClient(HTTP_HOST=HOST)
    client.force_authenticate(user=user)
    client.user = user
    return client


@pytest.fixture
def admin(constructora_on, tenant_schema, user_factory):
    """Administrador con 2FA que NO es el dueño."""
    return user_factory(role='admin')


@pytest.fixture
def otro_admin(user_factory):
    return user_factory(role='admin')


# ---------------------------------------------------------------------------
# Anular un pago
# ---------------------------------------------------------------------------


def test_admin_no_autoriza_su_propia_anulacion(admin, auth_client, venta_rd, turno, reloj):  # noqa: F811
    pago = _pagar(auth_client, venta_rd)
    r = _anular(_cliente(admin), pago, reason='Error', authorizer_id=admin.pk, code=_codigo(admin, reloj))
    assert r.status_code == 400 and r.json() == PROPIA
    assert SalePayment.objects.get(pk=pago.pk).status == 'completado'


def test_otro_admin_autoriza_la_anulacion(admin, otro_admin, auth_client, venta_rd, turno, reloj):  # noqa: F811
    pago = _pagar(auth_client, venta_rd)
    r = _anular(
        _cliente(admin), pago, reason='Error', authorizer_id=otro_admin.pk, code=_codigo(otro_admin, reloj),
    )
    assert r.status_code == 200, r.json()
    assert SalePayment.objects.get(pk=pago.pk).status == 'anulado'


# El dueño que anula su propio pago: `test_void.test_dueno_autoriza_su_propia_anulacion`.


# ---------------------------------------------------------------------------
# Cancelar una venta
# ---------------------------------------------------------------------------


def test_admin_no_autoriza_su_propia_cancelacion(admin, admin_user, reloj):  # noqa: F811
    _ajustes(cancel_requires_totp=True)
    venta = _venta(admin_user)
    r = _cancelar(_cliente(admin), venta, reason='Se arrepintió', authorizer_id=admin.pk, code=_codigo(admin, reloj))
    assert r.status_code == 400 and r.json() == PROPIA
    assert Sale.objects.get(pk=venta.pk).status != 'cancelada'


def test_otro_admin_autoriza_la_cancelacion(admin, otro_admin, admin_user, reloj):  # noqa: F811
    _ajustes(cancel_requires_totp=True)
    venta = _venta(admin_user)
    r = _cancelar(
        _cliente(admin), venta, reason='Se arrepintió', authorizer_id=otro_admin.pk,
        code=_codigo(otro_admin, reloj),
    )
    assert r.status_code == 200, r.json()
    assert Sale.objects.get(pk=venta.pk).status == 'cancelada'


def test_dueno_autoriza_su_propia_cancelacion(constructora_on, auth_client, admin_user, reloj):  # noqa: F811
    _ajustes(cancel_requires_totp=True)
    venta = _venta(admin_user)
    r = _cancelar(
        auth_client, venta, reason='Se arrepintió', authorizer_id=admin_user.pk, code=_codigo(admin_user, reloj),
    )
    assert r.status_code == 200, r.json()


# ---------------------------------------------------------------------------
# Pagar una comisión
# ---------------------------------------------------------------------------


def test_admin_no_autoriza_su_propio_pago_de_comision(admin, admin_user, reloj):  # noqa: F811
    _ajustes(commission_pay_requires_totp=True)
    comision = _ganada(_venta(admin_user), admin_user)
    r = _pagar_uno(_cliente(admin), comision, _cuenta('USD'), authorizer_id=admin.pk, code=_codigo(admin, reloj))
    assert r.status_code == 400 and r.json() == PROPIA
    assert Commission.objects.get(pk=comision.pk).status == 'ganada'


def test_otro_admin_autoriza_el_pago_de_comision(admin, otro_admin, admin_user, reloj):  # noqa: F811
    _ajustes(commission_pay_requires_totp=True)
    comision = _ganada(_venta(admin_user), admin_user)
    r = _pagar_uno(
        _cliente(admin), comision, _cuenta('USD'), authorizer_id=otro_admin.pk, code=_codigo(otro_admin, reloj),
    )
    assert r.status_code == 200, r.json()
    assert Commission.objects.get(pk=comision.pk).status == 'pagada'


def test_dueno_autoriza_su_propio_pago_de_comision(constructora_on, auth_client, admin_user, reloj):  # noqa: F811
    _ajustes(commission_pay_requires_totp=True)
    comision = _ganada(_venta(admin_user), admin_user)
    r = _pagar_uno(
        auth_client, comision, _cuenta('USD'), authorizer_id=admin_user.pk, code=_codigo(admin_user, reloj),
    )
    assert r.status_code == 200, r.json()


# ---------------------------------------------------------------------------
# GET /api/users/authorizers/
# ---------------------------------------------------------------------------


def test_la_lista_no_ofrece_al_propio_admin(admin, otro_admin, admin_user):
    ids = {fila['id'] for fila in _cliente(admin).get(AUTORIZADORES).json()}
    assert ids == {admin_user.pk, otro_admin.pk}


def test_la_lista_si_ofrece_al_propio_dueno(admin, auth_client, admin_user):
    ids = {fila['id'] for fila in auth_client.get(AUTORIZADORES).json()}
    assert ids == {admin_user.pk, admin.pk}


def _con_permisos(user_factory, tenant_schema, codigos, key='a-medida'):
    """Usuario con un rol a medida que sólo tiene esos códigos."""
    Role.objects.create(tenant=tenant_schema, key=key, name=key, permissions=sorted(codigos))
    return user_factory(role=key)


@pytest.mark.parametrize('codigo', [
    'payments.void', 'constructora.payments.void', 'constructora.sales.cancel', 'constructora.commissions.manage',
])
def test_la_lista_se_abre_con_cualquiera_de_los_cuatro_permisos(tenant_schema, user_factory, admin_user, codigo):
    r = _cliente(_con_permisos(user_factory, tenant_schema, [codigo])).get(AUTORIZADORES)
    assert r.status_code == 200, r.content
    assert [fila['id'] for fila in r.json()] == [admin_user.pk]


def test_la_lista_sin_ninguno_de_los_permisos_da_403(tenant_schema, user_factory, admin_user):
    usuario = _con_permisos(user_factory, tenant_schema, ['constructora.sales.view', 'payments.create'])
    r = _cliente(usuario).get(AUTORIZADORES)
    assert r.status_code == 403
    assert r.json()['required_permission'] == 'payments.void'
