"""Módulo Constructora: catálogo de permisos y compuerta por módulo del tenant."""
import re
import uuid
from datetime import date
from decimal import Decimal as D

import pytest
from django.core.cache import cache
from django.utils import timezone
from django.urls import URLPattern, URLResolver, reverse
from djmoney.money import Money

from apps.constructora import public_urls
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
        'sale-balance-pdf', 'sale-statement-pdf', 'payment-receipt-pdf', 'commission-receipt-pdf',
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


# ---------------------------------------------------------------------------
# Matriz de autorización: toda ruta de apps.constructora.urls tiene su caso en CASES
# ---------------------------------------------------------------------------


def _claves_de_los_casos():
    """(nombre de la ruta, método) que cubre cada caso de `tests/authz_cases.py::CASES`."""
    from django.urls import resolve

    from tests.authz_cases import CASES

    claves = set()
    for _, metodo, ruta, _ in CASES:
        if not ruta.startswith('/api/constructora/'):
            continue
        ruta = re.sub(r'\{[a-z_]+\}', str(uuid.UUID(int=0)), ruta)
        claves.add((resolve(ruta).url_name, metodo.lower()))
    return claves


# La raíz de la API (`api-root`) sólo lista rutas y no lleva permiso propio más allá de la compuerta.
SIN_CASO_DE_MATRIZ = {('api-root', 'get')}


def test_toda_ruta_de_constructora_tiene_caso_en_la_matriz():
    """Una ruta nueva (o un método nuevo) sin caso en `CASES` no pasa: su permiso quedaría sin probar."""
    cubiertas = _claves_de_los_casos()
    # PUT comparte vista, permiso y serializer con PATCH (`partial_update`): el caso de PATCH lo cubre.
    faltan = sorted(
        f'{metodo.upper()} {nombre}' for nombre, metodo, _ in RUTAS
        if (nombre, metodo) not in cubiertas | SIN_CASO_DE_MATRIZ
        and not (metodo == 'put' and (nombre, 'patch') in cubiertas)
    )
    assert not faltan, f'Rutas de constructora sin caso en tests/authz_cases.py: {faltan}'


# ---------------------------------------------------------------------------
# API pública: misma compuerta del módulo (404 con el módulo apagado, con y sin clave)
# ---------------------------------------------------------------------------

PUBLIC_PREFIX = '/api/public/v1/'


def _rutas_publicas():
    """(nombre, método, ruta) de cada patrón de `public_urls`, con el código de proyecto en un valor
    cualquiera."""
    rutas = []
    for patron in _patrones(public_urls.urlpatterns):
        params = {k: 'GAB3' for k in patron.pattern.regex.groupindex}
        sufijo = str(patron.pattern)
        for k, v in params.items():
            sufijo = sufijo.replace(f'<str:{k}>', v)
        url = PUBLIC_PREFIX + sufijo
        # Ningún parámetro quedó sin sustituir (un convertidor que no sea `str` dejaría `<int:…>`).
        assert '<' not in url and '>' not in url, f'{patron.name}: ruta mal generada {url}'
        for metodo in _metodos(patron.callback):
            rutas.append((patron.name, metodo, url))
    return sorted(rutas)


RUTAS_PUBLICAS = _rutas_publicas()


def test_el_barrido_publico_ve_todas_las_rutas():
    assert {(n, m) for n, m, _ in RUTAS_PUBLICAS} >= {
        ('constructora-public-projects', 'get'),
        ('constructora-public-units', 'get'),
        ('constructora-public-inquiries', 'post'),
    }


@pytest.fixture
def clave_publica(constructora_on, tenant_schema, admin_user):
    from apps.constructora.settings_api import rotate_public_key

    return rotate_public_key(admin_user)


@pytest.fixture(autouse=False)
def _cache_publico_limpio():
    # `PublicBaseView` evalúa el tope por IP antes de los permisos y el cache (locmem) es compartido.
    cache.clear()
    yield
    cache.clear()


@pytest.mark.parametrize('con_clave', [True, False], ids=['con clave', 'sin clave'])
@pytest.mark.parametrize('metodo,url', [pytest.param(m, u, id=f'{m} {n}') for n, m, u in RUTAS_PUBLICAS])
def test_modulo_apagado_toda_ruta_publica_da_404(
    api_client, tenant_modules, clave_publica, _cache_publico_limpio, metodo, url, con_clave,
):
    """Con el módulo apagado nadie distingue la API pública de una ruta inexistente: ni con la clave
    vigente (que sería un oráculo) ni sin ella (no es 401)."""
    if con_clave:
        # El proyecto del código que usa el barrido existe y está en venta: con el módulo encendido
        # la ruta respondería, así que el 404 lo da el módulo apagado y no un código inexistente.
        from apps.constructora.models import Project
        from tests.factories import ProjectFactory

        ProjectFactory(code='GAB3', status=Project.Status.EN_VENTA)
    tenant_modules(['loans'])
    cabeceras = {'HTTP_X_CREDIFLUX_KEY': clave_publica} if con_clave else {}
    respuesta = getattr(api_client, metodo)(url, {} if metodo != 'get' else None, format='json', **cabeceras)
    assert respuesta.status_code == 404, f'{metodo.upper()} {url}: {respuesta.status_code}'


@pytest.mark.parametrize('patron', list(_patrones(public_urls.urlpatterns)), ids=lambda p: p.name)
def test_toda_vista_publica_pone_el_modulo_antes_de_la_clave(patron):
    """Chequeo estático: `ModuleEnabled` de 'constructora' va ANTES de `HasPublicKey` (si no, una
    clave mala daría 401 con el módulo apagado), y la vista no usa autenticación."""
    from apps.constructora.public import HasPublicKey

    vista = _vista(patron.callback)
    clases = list(vista.permission_classes)
    posiciones_modulo = [i for i, c in enumerate(clases) if getattr(c, 'module_code', None) == 'constructora']
    posiciones_clave = [i for i, c in enumerate(clases) if c is HasPublicKey]
    assert posiciones_modulo and posiciones_clave, f'{patron.name}: falta ModuleEnabled o HasPublicKey'
    assert posiciones_modulo[0] < posiciones_clave[0], f'{patron.name}: HasPublicKey antes que ModuleEnabled'
    assert list(vista.authentication_classes) == [], f'{patron.name}: la vista pública no autentica usuarios'


# ---------------------------------------------------------------------------
# Cierre: Swagger y el flujo completo de la web a la venta
# ---------------------------------------------------------------------------


def test_swagger_incluye_la_api_publica(api_client):
    r = api_client.get('/swagger.json')
    assert r.status_code == 200, r.content[:300]
    assert '/public/v1/projects/' in r.content.decode()


def test_control_con_el_modulo_encendido_la_api_publica_responde(api_client, clave_publica, _cache_publico_limpio):
    r = api_client.get(f'{PUBLIC_PREFIX}projects/', HTTP_X_CREDIFLUX_KEY=clave_publica)
    assert r.status_code == 200
    assert api_client.get(f'{PUBLIC_PREFIX}projects/').status_code == 401


def test_flujo_completo_web_a_venta(
    api_client, auth_client, admin_user, tenant_schema, constructora_on, _cache_publico_limpio,
    django_capture_on_commit_callbacks, mailoutbox,
):
    """Solicitud pública → prospecto → venta con lead → pagos a caja → comisión ganada (al_firmar) →
    balance.pdf → aviso enviado → la unidad sale `no_disponible` en la API pública, sin datos del comprador."""
    from apps.cashbox.models import CashRegister, CashSession
    from apps.constructora.models import Commission, Lead, Project, Sale, SaleNotification
    from apps.constructora.settings_api import get_settings, rotate_public_key
    from tests.factories import BuildingFactory, CustomerFactory, ProjectFactory, UnitFactory

    origen = 'https://martinsa.com.do'
    clave = rotate_public_key(admin_user)
    ajustes = get_settings()
    ajustes.allowed_origins = [origen]
    ajustes.save(update_fields=['allowed_origins'])
    key = {'HTTP_X_CREDIFLUX_KEY': clave}

    proyecto = ProjectFactory(
        code='GAB3', name='Residencial Gabriel III', currency='DOP', status=Project.Status.EN_VENTA,
        commission_enabled=True, commission_type='porcentaje', commission_value=D('2'),
        commission_earned_on='al_firmar', notify_channel='email',
    )
    unidad = UnitFactory(
        building=BuildingFactory(project=proyecto, name='Edificio 3'), number='302', floor=3,
        list_price=D('133894.00'),
    )
    cliente = CustomerFactory(first_name='Laura', last_name='Peña', email='laura@correo.do', phone='+18095550142')
    caja = CashRegister.objects.create(name='Caja principal', code='CAJA-01')
    CashSession.objects.create(register=caja, cashier=admin_user, opening_balance=Money(D('0'), 'DOP'))

    # 1. Antes de la venta la unidad se ve disponible en la web.
    r = api_client.get(f'{PUBLIC_PREFIX}projects/GAB3/units/', **key)
    assert r.status_code == 200
    assert [u['status'] for u in r.json()['units'] if u['number'] == '302'] == ['disponible']

    # 2. La web envía una solicitud: queda un prospecto nuevo.
    with django_capture_on_commit_callbacks(execute=True):
        r = api_client.post(
            f'{PUBLIC_PREFIX}projects/GAB3/inquiries/',
            {'name': 'Miguel Rosario', 'phone': '829-555-0142', 'email': 'miguel@correo.do', 'unit': str(unidad.id)},
            format='json', HTTP_ORIGIN=origen, **key,
        )
    assert r.status_code == 201, r.content
    prospecto = Lead.objects.get()
    assert (prospecto.status, prospecto.source) == ('nuevo', 'web')

    # 3. La oficina vende la unidad al cliente y convierte el prospecto en la misma operación.
    r = auth_client.post('/api/constructora/sales/', {
        'customer': str(cliente.pk), 'unit': str(unidad.pk), 'lead': str(prospecto.pk),
        'agreed_price': '133894.00', 'initial_pct': '25', 'reservation': '1000.00', 'signing': '2000.00',
        'installments': 40, 'first_due': '2026-09-30', 'reservation_date': '2026-06-01',
        'signing_date': '2026-08-01',
    }, format='json')
    assert r.status_code == 201, r.content
    venta = Sale.objects.get()
    prospecto.refresh_from_db()
    assert (prospecto.status, prospecto.sale_id) == ('convertido', venta.pk)
    assert Commission.objects.get(sale=venta).status == 'pendiente'

    # 4. Separación y firma pagadas en efectivo (RD$) con turno abierto.
    for monto in ('1000.00', '2000.00'):
        with django_capture_on_commit_callbacks(execute=True):
            r = auth_client.post(f'/api/constructora/sales/{venta.pk}/payments/', {
                'amount': monto, 'currency': 'DOP', 'method': 'cash', 'destination': 'caja',
                'date': timezone.localdate().isoformat(),
            }, format='json')
        assert r.status_code == 201, r.content

    # 5. La comisión pasó sola a ganada (regla al_firmar).
    assert Commission.objects.get(sale=venta).status == 'ganada'

    # 6. Balance en PDF.
    r = auth_client.get(f'/api/constructora/sales/{venta.pk}/balance.pdf')
    assert r.status_code == 200 and r.content.startswith(b'%PDF')

    # 7. El comprador recibió el aviso por correo y quedó registrado.
    assert SaleNotification.objects.filter(sale=venta, channel='email', status='enviado').exists()
    avisos = [m for m in mailoutbox if m.subject.startswith('Recibimos su pago')]
    assert avisos and avisos[0].to == ['laura@correo.do']

    # 8. La web ve la unidad no disponible y nada del comprador ni del prospecto.
    r = api_client.get(f'{PUBLIC_PREFIX}projects/GAB3/units/', **key)
    assert r.status_code == 200
    assert [u['status'] for u in r.json()['units'] if u['number'] == '302'] == ['no_disponible']
    publico = r.content.decode() + api_client.get(f'{PUBLIC_PREFIX}projects/', **key).content.decode()
    privados = ('Laura', 'Peña', 'laura@correo.do', 'Miguel', 'miguel@correo.do', '8095550142', '8295550142',
                prospecto.phone, str(cliente.phone))
    assert prospecto.phone == '829-555-0142'  # tal como se guarda
    for privado in privados:
        assert privado not in publico
