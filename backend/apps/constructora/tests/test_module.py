"""Módulo Constructora: catálogo de permisos y compuerta por módulo del tenant."""
import uuid
from datetime import date
from decimal import Decimal as D

import pytest
from django.urls import URLPattern, URLResolver, reverse
from djmoney.money import Money

from apps.constructora import urls as constructora_urls
from apps.users.permissions_catalog import ALL_CODES, DEFAULT_ROLE_PERMISSIONS, MODULES


def test_catalogo_incluye_los_15_codigos_de_constructora():
    items = dict((clave, codigos) for clave, _, codigos in MODULES)['constructora']
    codigos = [c for c, _ in items]
    assert len(codigos) == len(set(codigos)) == 15
    assert set(codigos) <= ALL_CODES
    assert all(c.startswith('constructora.') for c in codigos)


def test_defaults_de_constructora():
    assert 'constructora.payments.create' in DEFAULT_ROLE_PERMISSIONS['cashier']
    assert 'constructora.sales.create' not in DEFAULT_ROLE_PERMISSIONS['cashier']
    assert 'constructora.settings' not in DEFAULT_ROLE_PERMISSIONS['manager']
    assert 'constructora.settings' in DEFAULT_ROLE_PERMISSIONS['admin']
    assert 'constructora.rate.override' in DEFAULT_ROLE_PERMISSIONS['manager']
    assert 'constructora.rate.override' not in DEFAULT_ROLE_PERMISSIONS['cashier']
    for rol in ('viewer', 'loan_officer', 'collector', 'collection_supervisor', 'accountant'):
        assert not any(c.startswith('constructora.') for c in DEFAULT_ROLE_PERMISSIONS[rol])


def test_modulo_apagado_da_404(auth_client):
    assert auth_client.get('/api/constructora/projects/').status_code == 404


def test_modulo_encendido_responde(auth_client, constructora_on):
    response = auth_client.get('/api/constructora/projects/')
    assert response.status_code == 200
    assert response.json()['results'] == []


def test_fixture_restaura_los_modulos(tenant, auth_client):
    # constructora_on del test anterior ya no debe estar activo.
    from apps.tenants.models import Tenant

    assert 'constructora' not in Tenant.objects.get(pk=tenant.pk).modules
    assert 'constructora' not in tenant.modules
    assert auth_client.get('/api/constructora/projects/').status_code == 404


# ---------------------------------------------------------------------------
# Barrido: con el módulo apagado, TODA ruta de apps.constructora.urls da 404
# ---------------------------------------------------------------------------

METODOS_HTTP = ('get', 'post', 'put', 'patch', 'delete')


def _patrones(lista):
    for patron in lista:
        if isinstance(patron, URLResolver):
            yield from _patrones(patron.url_patterns)
        elif isinstance(patron, URLPattern):
            yield patron


def _metodos(callback):
    """Métodos que soporta la vista: acciones del viewset o handlers de la APIView."""
    actions = getattr(callback, 'actions', None)
    if actions:
        return sorted(actions)
    vista = callback.view_class
    return [m for m in METODOS_HTTP if hasattr(vista, m)]


def _rutas_de_constructora():
    """(nombre, método, ruta) de cada patrón de `urlpatterns`, con los parámetros en un uuid
    inexistente. Las variantes con sufijo de formato (`.json`) comparten nombre con la ruta
    base y se omiten."""
    rutas = {}
    for patron in _patrones(constructora_urls.urlpatterns):
        params = {k: str(uuid.UUID(int=0)) for k in patron.pattern.regex.groupindex if k != 'format'}
        if 'format' in patron.pattern.regex.groupindex:
            continue  # variante `.json` de una ruta que ya está con su nombre
        url = reverse(f'constructora:{patron.name}', kwargs=params)
        for metodo in _metodos(patron.callback):
            rutas[(patron.name, metodo)] = url
    return [(nombre, metodo, url) for (nombre, metodo), url in sorted(rutas.items())]


RUTAS = _rutas_de_constructora()


def test_el_barrido_ve_todas_las_rutas():
    """Guarda del barrido: si el generador no ve las rutas conocidas, el 404 no prueba nada."""
    nombres = {nombre for nombre, _, _ in RUTAS}
    assert {
        'project-list', 'project-detail', 'project-units', 'building-list', 'unit-type-list',
        'unit-list', 'sale-list', 'sale-detail', 'sale-cancel', 'sale-deliver', 'sale-payments',
        'sale-plan', 'sale-plan-preview', 'sale-plan-revisions', 'sale-payment-confirm-deposit',
        'sale-payment-void', 'plan-preview', 'exchange-rate-today', 'exchange-rates',
        'settings', 'settings-rotate-key', 'lead-list', 'lead-detail',
        'commission-list', 'commission-detail', 'commission-summary', 'commission-earn',
        'commission-pay', 'commission-cancel',
        'sale-balance-pdf', 'sale-statement-pdf', 'payment-receipt-pdf',
        'sale-notifications', 'sale-send-balance', 'sale-notify-buyer',
    } <= nombres
    assert len(RUTAS) >= 30


@pytest.mark.parametrize('metodo,url', [pytest.param(m, u, id=f'{m} {n}') for n, m, u in RUTAS])
def test_modulo_apagado_toda_ruta_da_404(auth_client, tenant_modules, metodo, url):
    tenant_modules(['loans'])
    respuesta = getattr(auth_client, metodo)(url, {}, format='json')
    assert respuesta.status_code == 404, f'{metodo.upper()} {url}: {respuesta.status_code}'


def _vista(callback):
    return getattr(callback, 'cls', None) or callback.view_class


def _patrones_de_constructora():
    return list(_patrones(constructora_urls.urlpatterns))


@pytest.mark.parametrize(
    'patron', _patrones_de_constructora(),
    ids=[f'{p.name} {p.pattern}' for p in _patrones_de_constructora()],
)
def test_toda_vista_lleva_la_compuerta_del_modulo(patron):
    """Chequeo estático (no depende del código de estado: un uuid inexistente da 404 aun con el
    módulo encendido): cada vista declara `ModuleEnabled` de 'constructora'."""
    codigos = {getattr(c, 'module_code', None) for c in _vista(patron.callback).permission_classes}
    assert 'constructora' in codigos, f'{patron.name}: sin ModuleEnabled.de("constructora")'


def test_control_con_el_modulo_encendido_las_colecciones_no_dan_404(auth_client, constructora_on):
    """Control del barrido: con el módulo encendido las rutas de colección responden (no 404)."""
    nombres = {'exchange-rates', 'exchange-rate-today', 'api-root', 'settings'}
    colecciones = [u for n, m, u in RUTAS if m == 'get' and (n.endswith('-list') or n in nombres)]
    assert len(colecciones) >= 7
    for url in colecciones:
        assert auth_client.get(url).status_code == 200, url


# ---------------------------------------------------------------------------
# Coexistencia con préstamos
# ---------------------------------------------------------------------------


def test_prestamos_y_venta_al_mismo_cliente(auth_client, tenant_modules, tenant_schema, admin_user):
    from apps.constructora.sales import create_sale
    from apps.constructora.tests.test_payments import _lineas
    from apps.loans.models import Customer, Loan
    from tests.factories import BuildingFactory, CustomerFactory, ProjectFactory, UnitFactory

    tenant_modules(['loans', 'constructora'])
    cliente = CustomerFactory()
    prestamo = Loan.objects.create(
        customer=cliente, loan_type='personal', principal_amount=Money(D('25000.00'), 'DOP'),
        interest_rate=D('5.00'), interest_type='french', term_months=6,
        payment_frequency='monthly', payment_amount=Money(D('1.00'), 'DOP'), status='active',
        disbursement_date=date(2026, 1, 1), first_payment_date=date(2026, 2, 1),
    )
    unidad = UnitFactory(building=BuildingFactory(project=ProjectFactory()), list_price=D('133894.00'))
    venta = create_sale(
        customer=cliente, unit=unidad, seller=admin_user, agreed_price=D('133894.00'),
        initial_pct=D('25'), lines=_lineas(), reservation_date=date(2026, 6, 1), user=admin_user,
    )

    assert venta.customer_id == prestamo.customer_id == cliente.pk
    assert Customer.objects.filter(pk=cliente.pk).count() == 1
    # La API de cada módulo ve al mismo cliente.
    r = auth_client.get(f'/api/constructora/sales/{venta.pk}/')
    assert r.status_code == 200 and r.json()['customer'] == str(cliente.pk)
    r = auth_client.get(f'/api/loans/customers/{cliente.pk}/')
    assert r.status_code == 200
    assert Loan.objects.get(pk=prestamo.pk).status == 'active'


def test_solo_constructora_responde_y_los_prestamos_siguen_como_hoy(auth_client, tenant_modules):
    tenant_modules(['constructora'])
    assert auth_client.get('/api/constructora/').status_code == 200
    assert auth_client.get('/api/constructora/projects/').status_code == 200
    # El flag `loans` todavía NO cierra las rutas de préstamos (sólo `constructora` tiene
    # compuerta): sin el módulo siguen respondiendo igual que con él. Si se agrega la compuerta
    # de `loans`, este test debe cambiar a 404.
    assert auth_client.get('/api/loans/').status_code == 200
    assert auth_client.get('/api/loans/customers/').status_code == 200
