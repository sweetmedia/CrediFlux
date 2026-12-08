"""Configuración e-CF (F4b, tarea 4): pista de la key, proveedores ofrecidos, producción con
key de prueba y prueba de conexión con latencia y último e-CF."""
from datetime import date
from itertools import count

import pytest

from apps.billing import views
from apps.billing.models import Invoice
from apps.billing.services.nexconnect.credentials import set_tenant_api_key

pytestmark = pytest.mark.django_db
URL = '/api/billing/ecf-provider/config/'
STATUS_URL = '/api/billing/ecf-provider/status/'
LIVE = 'nxc_live_abcdefgh1234567890abcd4f2a'
TEST = 'nxc_test_abcdefgh1234567890abcd9z9z'
_seq = count(1)


@pytest.fixture
def ecf_tenant(tenant_schema):
    original = (tenant_schema.ecf_provider, tenant_schema.ecf_provider_api_key,
                tenant_schema.dgii_environment)
    tenant_schema.ecf_provider = 'nexconnect'
    tenant_schema.dgii_environment = 'testecf'
    tenant_schema.ecf_provider_api_key = None
    tenant_schema.save(update_fields=['ecf_provider', 'ecf_provider_api_key', 'dgii_environment'])
    yield tenant_schema
    (tenant_schema.ecf_provider, tenant_schema.ecf_provider_api_key,
     tenant_schema.dgii_environment) = original
    tenant_schema.save(update_fields=['ecf_provider', 'ecf_provider_api_key', 'dgii_environment'])


@pytest.fixture
def client(api_client, user_factory, ecf_tenant):
    api_client.force_authenticate(user=user_factory(role='admin'))
    return api_client


def test_config_devuelve_pista_de_la_key(client, ecf_tenant):
    set_tenant_api_key(ecf_tenant, LIVE)
    resp = client.get(URL)
    assert resp.status_code == 200
    assert resp.json()['api_key_hint'] == 'nxc_live_••••4f2a'
    assert LIVE not in resp.content.decode()
    assert 'abcdefgh1234567890' not in resp.content.decode()


def test_pista_nula_sin_key_o_indescifrable(client, ecf_tenant):
    assert client.get(URL).json()['api_key_hint'] is None
    ecf_tenant.ecf_provider_api_key = 'basura-no-cifrada'
    ecf_tenant.save(update_fields=['ecf_provider_api_key'])
    assert client.get(URL).json()['api_key_hint'] is None


def test_solo_tres_proveedores_ofrecidos(client):
    choices = client.get(URL).json()['ecf_provider_choices']
    assert choices == [
        {'value': 'nexconnect', 'label': 'NexConnect'},
        {'value': 'direct', 'label': 'DGII directo'},
        {'value': 'none', 'label': 'Sin facturación'},
    ]


def test_tenant_con_dgmax_se_lee_y_se_puede_cambiar(client, ecf_tenant):
    ecf_tenant.ecf_provider = 'dgmax'
    ecf_tenant.save(update_fields=['ecf_provider'])
    assert client.get(URL).json()['ecf_provider'] == 'dgmax'
    resp = client.patch(URL, {'ecf_provider': 'dgmax'}, format='json')
    assert resp.status_code == 400
    assert 'Ese proveedor ya no se ofrece.' in str(resp.json())
    assert client.patch(URL, {'ecf_provider': 'ef2'}, format='json').status_code == 400
    resp = client.patch(URL, {'ecf_provider': 'nexconnect'}, format='json')
    assert resp.status_code == 200 and resp.json()['ecf_provider'] == 'nexconnect'


def test_produccion_con_key_de_prueba_400(client, ecf_tenant):
    set_tenant_api_key(ecf_tenant, TEST)
    resp = client.patch(URL, {'dgii_environment': 'ecf'}, format='json')
    assert resp.status_code == 400
    assert resp.json()['api_key'] == ['En producción hace falta una key nxc_live_.'] \
        or resp.json()['api_key'] == 'En producción hace falta una key nxc_live_.'
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.dgii_environment == 'testecf'
    set_tenant_api_key(ecf_tenant, LIVE)
    assert client.patch(URL, {'dgii_environment': 'ecf'}, format='json').status_code == 200


def test_produccion_con_key_de_prueba_nueva_400_y_nueva_live_200(client, ecf_tenant):
    set_tenant_api_key(ecf_tenant, LIVE)
    resp = client.patch(URL, {'dgii_environment': 'ecf', 'api_key': TEST}, format='json')
    assert resp.status_code == 400 and 'api_key' in resp.json()
    resp = client.patch(URL, {'dgii_environment': 'ecf', 'api_key': LIVE}, format='json')
    assert resp.status_code == 200


def test_produccion_no_aplica_si_el_proveedor_no_es_nexconnect(client, ecf_tenant):
    set_tenant_api_key(ecf_tenant, TEST)
    resp = client.patch(URL, {'ecf_provider': 'direct', 'dgii_environment': 'ecf'}, format='json')
    assert resp.status_code == 200


def _factura(encf):
    from apps.loans.models import Customer

    n = next(_seq)
    customer = Customer.objects.create(
        first_name='Juana', last_name='Pérez', date_of_birth=date(1990, 1, 1), gender='F',
        email=f'cliente.set{n}@crediflux.test', phone='+18095550000',
        address_line1='Calle 1', city='Santo Domingo', state='DN', postal_code='10101',
        id_type='cedula', id_number=f'003-{n:07d}-1', employment_status='employed',
    )
    return Invoice.objects.create(
        customer=customer, ecf_type='32', issue_date=date.today(), encf_number=encf,
        comprador_rnc='101010101', comprador_razon_social='Cliente SRL',
    )


def test_status_trae_latencia_hora_y_ultimo_ecf(client, ecf_tenant, monkeypatch):
    class Falso:
        def test_connection(self):
            return {'status': 'connected'}

    monkeypatch.setattr(views, 'get_ecf_provider', lambda tenant=None: Falso())
    _factura('E320000000001')
    _factura(None)
    ultima = _factura('E320000000002')
    resp = client.get(STATUS_URL)
    assert resp.status_code == 200
    data = resp.json()
    assert data['status'] == 'connected'
    assert isinstance(data['latency_ms'], int) and data['latency_ms'] >= 0
    assert data['checked_at']
    assert data['ultimo_ecf']['encf'] == ultima.encf_number
    assert data['ultimo_ecf']['fecha']


def test_status_sin_facturas_ultimo_ecf_nulo(client, monkeypatch):
    class Falso:
        def test_connection(self):
            return {'status': 'connected'}

    monkeypatch.setattr(views, 'get_ecf_provider', lambda tenant=None: Falso())
    Invoice.objects.all().delete()
    assert client.get(STATUS_URL).json()['ultimo_ecf'] is None
