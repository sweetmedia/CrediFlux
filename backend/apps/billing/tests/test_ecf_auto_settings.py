"""Ajustes de emisión automática del e-CF por cobro (tarea 1): activación validada, desde cuándo
corre y modo/hora de cierre. Contra la fila real del tenant."""
import pytest

from apps.billing.services.nexconnect.client import NexConnectClient
from apps.billing.services.nexconnect.credentials import set_tenant_api_key

pytestmark = pytest.mark.django_db
URL = '/api/billing/ecf-provider/config/'
LIVE = 'nxc_live_abcdefgh1234567890abcd4f2a'
CAMPOS = ('ecf_provider', 'ecf_provider_api_key', 'dgii_environment', 'tax_id',
          'ecf_auto_emision', 'ecf_modo_emision', 'ecf_hora_cierre', 'ecf_auto_desde')


@pytest.fixture
def ecf_tenant(tenant_schema):
    original = {c: getattr(tenant_schema, c) for c in CAMPOS}
    tenant_schema.ecf_provider = 'nexconnect'
    tenant_schema.dgii_environment = 'testecf'
    tenant_schema.tax_id = '131000002'
    tenant_schema.ecf_auto_emision = False
    tenant_schema.ecf_auto_desde = None
    set_tenant_api_key(tenant_schema, LIVE, save=False)
    tenant_schema.save(update_fields=list(CAMPOS))
    yield tenant_schema
    for campo, valor in original.items():
        setattr(tenant_schema, campo, valor)
    tenant_schema.save(update_fields=list(CAMPOS))


@pytest.fixture
def client(api_client, user_factory, ecf_tenant):
    api_client.force_authenticate(user=user_factory(role='admin'))
    return api_client


@pytest.fixture
def me(monkeypatch):
    """NexConnect simulado: `me()` devuelve lo que ponga `me.respuesta`."""
    class Control:
        respuesta = {'legal_name': 'Financiera SRL'}
        llamadas = 0

    control = Control()

    def falso(self):
        control.llamadas += 1
        return control.respuesta

    monkeypatch.setattr(NexConnectClient, 'me', falso)
    return control


def activar(client, **extra):
    return client.patch(URL, {'ecf_auto_emision': True, **extra}, format='json')


def test_activar_fija_ecf_auto_desde(client, ecf_tenant, me):
    from django.utils import timezone
    antes = timezone.now()
    resp = activar(client)
    assert resp.status_code == 200, resp.json()
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_auto_emision is True
    assert antes <= ecf_tenant.ecf_auto_desde <= timezone.now()
    assert resp.json()['ecf_auto_emision'] is True
    assert resp.json()['ecf_auto_desde']


def test_reactivar_mueve_ecf_auto_desde(client, ecf_tenant, me):
    activar(client)
    ecf_tenant.refresh_from_db()
    primero = ecf_tenant.ecf_auto_desde
    resp = client.patch(URL, {'ecf_auto_emision': False}, format='json')
    assert resp.status_code == 200
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_auto_emision is False
    assert activar(client).status_code == 200
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_auto_desde > primero


def test_guardar_otros_ajustes_con_auto_activo_no_mueve_el_desde(client, ecf_tenant, me):
    activar(client)
    ecf_tenant.refresh_from_db()
    primero = ecf_tenant.ecf_auto_desde
    resp = client.patch(URL, {'ecf_auto_emision': True, 'ecf_modo_emision': 'cierre_dia'},
                        format='json')
    assert resp.status_code == 200
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_auto_desde == primero
    assert ecf_tenant.ecf_modo_emision == 'cierre_dia'


def test_ecf_auto_desde_es_de_solo_lectura(client, ecf_tenant, me):
    resp = client.patch(URL, {'ecf_auto_desde': '2020-01-01T00:00:00Z'}, format='json')
    assert resp.status_code == 200
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_auto_desde is None


def test_no_activa_sin_nexconnect(client, ecf_tenant, me):
    ecf_tenant.ecf_provider = 'direct'
    ecf_tenant.save(update_fields=['ecf_provider'])
    resp = activar(client)
    assert resp.status_code == 400
    assert 'ecf_auto_emision' in resp.json()
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_auto_emision is False and ecf_tenant.ecf_auto_desde is None


def test_no_activa_sin_clave(client, ecf_tenant, me):
    ecf_tenant.ecf_provider_api_key = None
    ecf_tenant.save(update_fields=['ecf_provider_api_key'])
    resp = activar(client)
    assert resp.status_code == 400
    assert 'ecf_auto_emision' in resp.json()


def test_no_activa_sin_rnc_del_tenant(client, ecf_tenant, me):
    ecf_tenant.tax_id = ''
    ecf_tenant.save(update_fields=['tax_id'])
    resp = activar(client)
    assert resp.status_code == 400
    assert 'ecf_auto_emision' in resp.json()


def test_no_activa_si_rnc_no_coincide(client, ecf_tenant, me):
    me.respuesta = {'legal_name': 'Otra SRL', 'rnc': '101000001'}
    ecf_tenant.tax_id = '1-31-00000-2'
    ecf_tenant.save(update_fields=['tax_id'])
    resp = activar(client)
    assert resp.status_code == 400
    mensaje = str(resp.json()['ecf_auto_emision'])
    assert '101000001' in mensaje and '131000002' in mensaje
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_auto_emision is False


def test_activa_si_el_rnc_coincide_ignorando_guiones(client, ecf_tenant, me):
    me.respuesta = {'legal_name': 'Financiera SRL', 'rnc': '1-31-00000-2'}
    assert activar(client).status_code == 200


def test_activa_si_nexconnect_no_devuelve_rnc(client, ecf_tenant, me):
    me.respuesta = {'legal_name': 'Financiera SRL'}
    assert activar(client).status_code == 200


def test_hora_cierre_invalida(client, ecf_tenant, me):
    resp = client.patch(URL, {'ecf_hora_cierre': '25:00'}, format='json')
    assert resp.status_code == 400
    assert 'ecf_hora_cierre' in resp.json()


def test_modo_y_hora_de_cierre_se_guardan_y_se_leen(client, ecf_tenant, me):
    resp = client.patch(URL, {'ecf_modo_emision': 'cierre_dia', 'ecf_hora_cierre': '21:30'},
                        format='json')
    assert resp.status_code == 200, resp.json()
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_modo_emision == 'cierre_dia'
    assert ecf_tenant.ecf_hora_cierre.strftime('%H:%M') == '21:30'
    datos = client.get(URL).json()
    assert datos['ecf_modo_emision'] == 'cierre_dia'
    assert datos['ecf_hora_cierre'].startswith('21:30')
    assert datos['ecf_auto_emision'] is False


def test_modo_invalido(client, ecf_tenant, me):
    assert client.patch(URL, {'ecf_modo_emision': 'nunca'}, format='json').status_code == 400


def test_test_connection_expone_emitter_rnc_solo_digitos(ecf_tenant, me):
    from apps.billing.services.nexconnect.provider import NexConnectProvider
    me.respuesta = {'legal_name': 'F SRL', 'rnc': '1-31-00000-2'}
    assert NexConnectProvider(ecf_tenant).test_connection()['emitter_rnc'] == '131000002'
    me.respuesta = {'legal_name': 'F SRL'}
    assert NexConnectProvider(ecf_tenant).test_connection()['emitter_rnc'] is None


def _con_auto_activo(client, ecf_tenant):
    assert activar(client).status_code == 200
    ecf_tenant.refresh_from_db()
    return ecf_tenant.ecf_auto_desde


def test_cambiar_proveedor_con_auto_activo_400(client, ecf_tenant, me):
    _con_auto_activo(client, ecf_tenant)
    resp = client.patch(URL, {'ecf_provider': 'direct'}, format='json')
    assert resp.status_code == 400
    assert 'emisión automática' in str(resp.json()['ecf_auto_emision'])
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_provider == 'nexconnect' and ecf_tenant.ecf_auto_emision is True


def test_borrar_la_clave_con_auto_activo_400(client, ecf_tenant, me):
    _con_auto_activo(client, ecf_tenant)
    resp = client.patch(URL, {'clear_api_key': True}, format='json')
    assert resp.status_code == 400
    assert 'emisión automática' in str(resp.json()['ecf_auto_emision'])
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_provider_api_key


def test_apagar_y_borrar_la_clave_en_el_mismo_patch_200(client, ecf_tenant, me):
    _con_auto_activo(client, ecf_tenant)
    resp = client.patch(URL, {'ecf_auto_emision': False, 'clear_api_key': True}, format='json')
    assert resp.status_code == 200, resp.json()
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_auto_emision is False and ecf_tenant.ecf_provider_api_key is None


def test_patch_ajeno_con_auto_activo_200_sin_llamar_a_nexconnect(client, ecf_tenant, me):
    _con_auto_activo(client, ecf_tenant)
    llamadas = me.llamadas
    resp = client.patch(URL, {'ecf_modo_emision': 'cierre_dia'}, format='json')
    assert resp.status_code == 200
    assert me.llamadas == llamadas


@pytest.mark.parametrize('excepcion', [
    __import__('requests').ConnectionError('sin red'),
    __import__('requests').Timeout('lento'),
])
def test_error_de_transporte_al_activar_es_400_no_500(client, ecf_tenant, monkeypatch, excepcion):
    import requests

    def falla(*a, **k):
        raise excepcion

    monkeypatch.setattr(requests.Session, 'request', falla)
    resp = activar(client)
    assert resp.status_code == 400
    assert 'ecf_auto_emision' in resp.json()
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_auto_emision is False


# --- I4: no se cambia de proveedor con comprobantes por emitir ------------------------------------

MENSAJE_COLA = 'Hay comprobantes por emitir; espere a que salgan o cancélelos antes de cambiar de proveedor.'


@pytest.mark.parametrize('cambio', [
    {'ecf_provider': 'none'},
    {'ecf_provider': 'direct'},
    {'clear_api_key': True},
    {'ecf_provider': 'none', 'ecf_auto_emision': False},
    {'clear_api_key': True, 'ecf_auto_emision': False},
])
def test_cambiar_de_proveedor_con_comprobantes_en_cola_da_400(client, ecf_tenant, invoice_factory, cambio):
    invoice_factory(status='queued')

    resp = client.patch(URL, cambio, format='json')

    assert resp.status_code == 400, resp.json()
    assert resp.json()['ecf_provider'] == [MENSAJE_COLA]
    ecf_tenant.refresh_from_db()
    assert ecf_tenant.ecf_provider == 'nexconnect' and ecf_tenant.ecf_provider_api_key


def test_sin_comprobantes_en_cola_si_se_cambia_de_proveedor(client, ecf_tenant, invoice_factory):
    invoice_factory(status='accepted')

    assert client.patch(URL, {'ecf_provider': 'none'}, format='json').status_code == 200


def test_mismo_proveedor_con_comprobantes_en_cola_no_es_cambio(client, ecf_tenant, invoice_factory):
    invoice_factory(status='queued')

    resp = client.patch(URL, {'ecf_provider': 'nexconnect', 'ecf_modo_emision': 'cierre_dia'}, format='json')

    assert resp.status_code == 200, resp.json()


def test_fallo_de_red_al_verificar_la_clave_no_muestra_texto_crudo(client, ecf_tenant, monkeypatch):
    """M3: el 400 de activación lleva un mensaje corto en español, no `HTTPSConnectionPool(...)`."""
    from apps.billing.services.nexconnect.client import NexConnectError

    def falla(self):
        raise NexConnectError("Error de conexión con NexConnect: HTTPSConnectionPool(host='x', port=443)")

    monkeypatch.setattr(NexConnectClient, 'me', falla)

    resp = activar(client)

    assert resp.status_code == 400
    mensaje = resp.json()['ecf_auto_emision'][0]
    assert 'HTTPSConnectionPool' not in mensaje
    assert mensaje == 'No se pudo conectar con NexConnect para verificar la API key; intente de nuevo.'


@pytest.mark.parametrize('respuesta', [['no', 'es', 'un', 'dict'], None, 'texto'])
def test_me_que_no_devuelve_un_objeto_da_400_y_no_500(client, ecf_tenant, me, respuesta):
    me.respuesta = respuesta

    resp = activar(client)

    assert resp.status_code == 400, resp.content
    assert 'ecf_auto_emision' in resp.json()
