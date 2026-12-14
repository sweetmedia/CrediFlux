"""GET /api/tenants/settings/summary/: resumen vivo del índice de configuración (F4b T1)."""
import pytest

from apps.billing.models import FiscalSequence
from apps.billing.services.nexconnect.credentials import set_tenant_api_key
from apps.users.models import Role
from tests.authz_helpers import cambiar_rol, comprobar_completitud_apiview

pytestmark = pytest.mark.django_db

URL = '/api/tenants/settings/summary/'


def _tipos(data):
    return [a['tipo'] for a in data['alertas']]


def _config_ecf(tenant, proveedor, ambiente='testecf', key=None):
    tenant.ecf_provider = proveedor
    tenant.dgii_environment = ambiente
    tenant.save(update_fields=['ecf_provider', 'dgii_environment'])
    set_tenant_api_key(tenant, key or '')


def test_resumen_completo_para_admin(auth_client, tenant_schema, user_factory):
    tenant_schema.min_interest_rate = '3.00'
    tenant_schema.max_interest_rate = None
    tenant_schema.late_fee_type = 'percentage'
    tenant_schema.late_fee_percentage = '4.50'
    tenant_schema.grace_period_days = 2
    tenant_schema.tax_id = '131-00000-1'
    tenant_schema.primary_color = '#112233'
    tenant_schema.whatsapp_phone_id = '12345'
    tenant_schema.whatsapp_token = 'tok'
    tenant_schema.smtp_host = ''
    tenant_schema.save()
    Role.objects.create(tenant=tenant_schema, key='cobros', name='Cobros', permissions=[])
    user_factory(role='cashier', is_2fa_enabled=False)
    data = auth_client.get(URL).json()
    assert data['politica'] == {
        'tasa_min': '3.00', 'tasa_max': None, 'mora_tipo': 'percentage',
        'mora_valor': '4.50', 'gracia': 2, 'moneda': tenant_schema.default_currency,
    }
    assert data['organizacion'] == {'business_name': tenant_schema.business_name, 'tax_id': '131-00000-1'}
    assert data['apariencia'] == {'primary_color': '#112233', 'has_logo': False}
    assert data['canales'] == {'whatsapp': True, 'correo': False}
    assert data['ecf'] == {
        'proveedor': tenant_schema.ecf_provider, 'ambiente': tenant_schema.dgii_environment,
        'has_api_key': bool(tenant_schema.ecf_provider_api_key),
    }
    assert data['roles']['propios'] == 1
    assert data['roles']['total'] == Role.objects.filter(tenant=tenant_schema).count()
    assert data['roles']['total'] > data['roles']['propios']
    assert data['equipo'] == {'activos': 2, 'max_users': tenant_schema.max_users}
    assert data['seguridad'] == {'activos': 2, 'con_2fa': 1, 'require_2fa': tenant_schema.require_2fa}
    for clave in ('ecf', 'roles', 'equipo', 'seguridad'):
        assert data[clave] is not None


def test_recorta_por_permiso(api_client, tenant_schema, user_factory):
    _config_ecf(tenant_schema, 'nexconnect')  # sin key: sería alerta con billing.view
    user_factory(role='admin', is_2fa_enabled=False)
    Role.objects.create(tenant=tenant_schema, key='solo_config', name='Solo config',
                        permissions=['settings.view'])
    api_client.force_authenticate(user=user_factory(role='solo_config'))
    resp = api_client.get(URL)
    assert resp.status_code == 200, resp.content
    data = resp.json()
    for clave in ('ecf', 'roles', 'equipo', 'seguridad'):
        assert data[clave] is None
    assert data['alertas'] == []
    assert data['politica'] is not None and data['organizacion'] is not None


def test_alerta_dueno_sin_2fa(auth_client, tenant_schema, user_factory):
    dueno = user_factory(is_tenant_owner=True, role='admin', is_2fa_enabled=False,
                         first_name='Ana', last_name='Pérez')
    user_factory(role='cashier', is_2fa_enabled=False)
    user_factory(role='admin', is_2fa_enabled=False, is_active=False)
    alertas = [a for a in auth_client.get(URL).json()['alertas'] if a['tipo'] == 'sin_2fa']
    assert alertas == [{
        'tipo': 'sin_2fa', 'severidad': 'urgente',
        'titulo': f'{dueno.get_full_name()} (Dueño) no tiene verificación en dos pasos',
        'detalle': 'Sin ella no puede autorizar reversiones de pagos.',
        'href': f'/users/{dueno.pk}',
    }]


def test_alerta_administrador_sin_2fa(auth_client, user_factory):
    adm = user_factory(role='admin', is_2fa_enabled=False, first_name='Luis', last_name='Gómez')
    (alerta,) = [a for a in auth_client.get(URL).json()['alertas'] if a['tipo'] == 'sin_2fa']
    assert alerta['titulo'] == 'Luis Gómez (Administrador) no tiene verificación en dos pasos'
    assert alerta['href'] == f'/users/{adm.pk}'


def test_alerta_secuencia_baja_solo_con_dgii_directo(auth_client, tenant_schema):
    FiscalSequence.objects.create(ecf_type='32', prefix='E32', range_from=1, range_to=100,
                                  current_number=63, is_active=True)  # quedan 38
    FiscalSequence.objects.create(ecf_type='31', prefix='E31', range_from=1, range_to=1000,
                                  current_number=1, is_active=True)
    _config_ecf(tenant_schema, 'direct')
    alertas = [a for a in auth_client.get(URL).json()['alertas'] if a['tipo'] == 'secuencia_baja']
    assert alertas == [{
        'tipo': 'secuencia_baja', 'severidad': 'revisar',
        'titulo': 'Secuencia e-NCF E32 por debajo de 50',
        'detalle': 'Quedan 38. Hay que pedir un rango nuevo a la DGII.',
        'href': '/billing/sequences',
    }]
    _config_ecf(tenant_schema, 'nexconnect', key='nxc_live_abc')
    assert 'secuencia_baja' not in _tipos(auth_client.get(URL).json())


def test_alertas_nexconnect_key(auth_client, tenant_schema):
    _config_ecf(tenant_schema, 'nexconnect')
    (alerta,) = [a for a in auth_client.get(URL).json()['alertas'] if a['tipo'].startswith('ecf_')]
    assert alerta == {
        'tipo': 'ecf_sin_key', 'severidad': 'urgente',
        'titulo': 'Falta la API key de NexConnect',
        'detalle': 'Sin ella no se emiten comprobantes.', 'href': '/settings/ecf',
    }
    _config_ecf(tenant_schema, 'nexconnect', ambiente='ecf', key='nxc_test_abc123')
    (alerta,) = [a for a in auth_client.get(URL).json()['alertas'] if a['tipo'].startswith('ecf_')]
    assert alerta['tipo'] == 'ecf_key_prueba'
    assert alerta['titulo'] == 'La key de NexConnect es de pruebas'
    assert alerta['detalle'] == 'En producción hace falta una key nxc_live_.'
    # key de prueba fuera de producción: sin alerta
    _config_ecf(tenant_schema, 'nexconnect', ambiente='testecf', key='nxc_test_abc123')
    assert not [t for t in _tipos(auth_client.get(URL).json()) if t.startswith('ecf_')]
    _config_ecf(tenant_schema, 'nexconnect', ambiente='ecf', key='nxc_live_abc123')
    assert not [t for t in _tipos(auth_client.get(URL).json()) if t.startswith('ecf_')]


def test_resumen_exige_settings_view(api_client, user_factory, tenant_schema):
    cambiar_rol(tenant_schema, 'cashier', quitar=['settings.view'])
    api_client.force_authenticate(user=user_factory(role='cashier'))
    assert api_client.get(URL).status_code == 403


def test_mapa_de_permisos_completo():
    from apps.tenants.views_summary import TenantSettingsSummaryView
    comprobar_completitud_apiview(TenantSettingsSummaryView)
