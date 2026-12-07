"""Prospectos: solicitudes de la web (API pública), aviso al equipo y gestión interna."""
from datetime import date, timedelta
from decimal import Decimal as D

import pytest
from django.core.cache import cache
from django.db import connection
from django.utils import timezone
from django_tenants.utils import schema_context

from apps.audit.models import AuditLog
from apps.constructora.leads import LeadError, convert_lead, create_inquiry, notify_new_lead
from apps.constructora.models import Lead, Project, Sale, Unit
from apps.constructora.public import PublicInquiryThrottle, PublicIPThrottle
from apps.constructora.settings_api import get_settings, rotate_public_key
from apps.loans.models import Customer
from tests.factories import (
    BuildingFactory,
    CustomerFactory,
    LeadFactory,
    ProjectFactory,
    UnitFactory,
)

ORIGEN = 'https://martinsa.com.do'
PUBLIC = '/api/public/v1/projects'
BASE = '/api/constructora'
LEADS = f'{BASE}/leads/'
RECIBIDA = {'detail': 'Solicitud recibida.'}
WABA = '4687006278248765'
PHONE_ID = '1256661814204576'


@pytest.fixture(autouse=True)
def _cache_limpio():
    # Los throttles de la API pública siguen activos en tests y el cache (locmem) es compartido.
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def KEY(constructora_on, tenant_schema, admin_user):
    clave = rotate_public_key(admin_user)
    ajustes = get_settings()
    ajustes.allowed_origins = [ORIGEN]
    ajustes.save(update_fields=['allowed_origins'])
    return {'HTTP_X_CREDIFLUX_KEY': clave}


@pytest.fixture
def proyecto(tenant_schema):
    return ProjectFactory(code='GAB3', name='Residencial Gabriel III', status=Project.Status.EN_VENTA)


@pytest.fixture
def unit(proyecto):
    return UnitFactory(building=BuildingFactory(project=proyecto, name='Edificio 2'), number='502',
                       floor=5, list_price=D('133894.00'))


@pytest.fixture
def url(proyecto):
    return f'{PUBLIC}/{proyecto.code}/inquiries/'


def _solicitud(**extra):
    datos = {'name': 'Miguel Rosario', 'phone': '829-555-0142', 'message': 'Me interesa'}
    datos.update(extra)
    return datos


def _enviar(api_client, url, KEY, datos, **headers):
    return api_client.post(url, datos, format='json', **KEY, **headers)


def _con_tasas(settings, **tasas):
    settings.REST_FRAMEWORK = {
        **settings.REST_FRAMEWORK,
        'DEFAULT_THROTTLE_RATES': {**settings.REST_FRAMEWORK['DEFAULT_THROTTLE_RATES'], **tasas},
    }


@pytest.fixture
def wa_tenant(tenant_schema):
    """El tenant de pruebas con credenciales de WhatsApp y la plantilla del aviso aprobada."""
    from apps.communications.models import WhatsAppTemplate
    from apps.tenants.models import Tenant

    Tenant.objects.filter(pk=tenant_schema.pk).update(
        whatsapp_phone_id=PHONE_ID, whatsapp_token='token-de-prueba', whatsapp_business_account_id=WABA,
    )
    WhatsAppTemplate.objects.update_or_create(
        name='crediflux_prospecto_nuevo', language='es', defaults={'key': 'prospecto_nuevo', 'status': 'APPROVED'},
    )
    return Tenant.objects.get(pk=tenant_schema.pk)


@pytest.fixture
def meta_envios(monkeypatch):
    """Captura los envíos a Meta (nada sale a la red)."""
    from apps.communications import meta_whatsapp

    envios = []

    def falso(phone_id, token, to, name, language, components):
        envios.append({'to': to, 'name': name, 'components': components})
        return f'wamid.{len(envios)}'

    monkeypatch.setattr(meta_whatsapp, 'send_template', falso)
    return envios


# ---------------------------------------------------------------------------
# Solicitud desde la web
# ---------------------------------------------------------------------------


def test_solicitud_crea_prospecto_y_avisa(api_client, KEY, url, unit, django_capture_on_commit_callbacks,
                                          mailoutbox):
    with django_capture_on_commit_callbacks(execute=True):
        r = api_client.post(url, {'name': 'Miguel Rosario', 'phone': '829-555-0142', 'unit': str(unit.id),
                                  'message': 'Me interesa'}, format='json', HTTP_ORIGIN=ORIGEN, **KEY)
    assert r.status_code == 201 and r.data == RECIBIDA
    lead = Lead.objects.get()
    assert (lead.status, lead.source, lead.origin) == ('nuevo', 'web', ORIGEN)
    assert (lead.project_id, lead.unit_id, lead.name, lead.phone) == (unit.building.project_id, unit.id,
                                                                     'Miguel Rosario', '829-555-0142')
    assert len(mailoutbox) == 1 and 'Miguel Rosario' in mailoutbox[0].body
    correo = mailoutbox[0]
    assert correo.subject == 'Nueva solicitud — Residencial Gabriel III'
    assert correo.to == ['admin@financiera.test']  # sin correos configurados: el del tenant
    assert correo.reply_to == []  # el prospecto no dio correo
    for texto in ('829-555-0142', 'Edificio 2 · 502', 'Me interesa', ORIGEN):
        assert texto in correo.body
    # El CORS de la API pública también cubre el POST desde la web del cliente.
    assert r['Access-Control-Allow-Origin'] == ORIGEN
    assert r['Cache-Control'] == 'no-store'


def test_respuesta_no_devuelve_el_prospecto(api_client, KEY, url):
    r = _enviar(api_client, url, KEY, _solicitud())
    assert r.status_code == 201 and r.json() == RECIBIDA
    assert str(Lead.objects.get().pk) not in r.content.decode()


def test_correo_con_reply_to_y_sin_unidad(api_client, KEY, url, django_capture_on_commit_callbacks, mailoutbox):
    ajustes = get_settings()
    ajustes.inquiry_emails = ['ventas@martinsa.com.do', 'gerencia@martinsa.com.do']
    ajustes.save(update_fields=['inquiry_emails'])
    with django_capture_on_commit_callbacks(execute=True):
        r = _enviar(api_client, url, KEY, _solicitud(phone='', email='miguel@correo.do'))
    assert r.status_code == 201
    assert sorted(m.to[0] for m in mailoutbox) == ['gerencia@martinsa.com.do', 'ventas@martinsa.com.do']
    assert all(m.reply_to == ['miguel@correo.do'] for m in mailoutbox)
    assert 'sin unidad fija' in mailoutbox[0].body
    assert Lead.objects.get().origin == ''  # sin cabecera Origin


def test_solicitud_no_crea_cliente_ni_venta_ni_bloquea_la_unidad(api_client, KEY, url, unit):
    clientes = Customer.objects.count()
    r = _enviar(api_client, url, KEY, _solicitud(unit=str(unit.id)))
    assert r.status_code == 201
    assert Customer.objects.count() == clientes
    assert not Sale.objects.exists()
    unit.refresh_from_db()
    assert unit.status == Unit.Status.DISPONIBLE
    assert Lead.objects.get().sale is None


def test_solicitud_repetida_no_duplica_ni_reavisa(api_client, KEY, url, unit, django_capture_on_commit_callbacks,
                                                  mailoutbox):
    with django_capture_on_commit_callbacks(execute=True):
        assert _enviar(api_client, url, KEY, _solicitud(unit=str(unit.id))).status_code == 201
    # El mismo teléfono escrito distinto (se comparan los dígitos) y otro mensaje.
    with django_capture_on_commit_callbacks(execute=True):
        r = _enviar(api_client, url, KEY, _solicitud(unit=str(unit.id), phone='(829) 555 0142', message='¿Sigue?'))
    assert r.status_code == 201 and r.data == RECIBIDA
    assert Lead.objects.count() == 1
    assert len(mailoutbox) == 1


def test_repetida_por_correo_sin_distinguir_mayusculas(api_client, KEY, url):
    assert _enviar(api_client, url, KEY, _solicitud(phone='', email='Miguel@Correo.do')).status_code == 201
    assert _enviar(api_client, url, KEY, _solicitud(phone='8095550000', email='miguel@correo.DO')).status_code == 201
    assert Lead.objects.count() == 1


def test_repetida_pasados_10_minutos_si_crea(api_client, KEY, url):
    assert _enviar(api_client, url, KEY, _solicitud()).status_code == 201
    Lead.objects.update(created_at=timezone.now() - timedelta(minutes=11))
    assert _enviar(api_client, url, KEY, _solicitud()).status_code == 201
    assert Lead.objects.count() == 2


def test_repetida_de_un_prospecto_ya_contactado_si_crea(api_client, KEY, url):
    assert _enviar(api_client, url, KEY, _solicitud()).status_code == 201
    Lead.objects.update(status=Lead.Status.CONTACTADO)
    assert _enviar(api_client, url, KEY, _solicitud()).status_code == 201
    assert Lead.objects.count() == 2


def test_misma_persona_otra_unidad_si_crea(api_client, KEY, url, unit, proyecto):
    otra = UnitFactory(building=unit.building, unit_type=unit.unit_type, number='503')
    assert _enviar(api_client, url, KEY, _solicitud(unit=str(unit.id))).status_code == 201
    assert _enviar(api_client, url, KEY, _solicitud(unit=str(otra.id))).status_code == 201
    # Y sin unidad también es otra solicitud.
    assert _enviar(api_client, url, KEY, _solicitud()).status_code == 201
    assert Lead.objects.count() == 3


def test_otra_persona_misma_unidad_si_crea(api_client, KEY, url, unit):
    assert _enviar(api_client, url, KEY, _solicitud(unit=str(unit.id))).status_code == 201
    assert _enviar(api_client, url, KEY, _solicitud(unit=str(unit.id), name='Ana Pérez',
                                                    phone='809-555-7777')).status_code == 201
    assert Lead.objects.count() == 2


def test_campo_trampa_lleno_responde_201_sin_crear(api_client, KEY, url, django_capture_on_commit_callbacks,
                                                    mailoutbox):
    with django_capture_on_commit_callbacks(execute=True) as callbacks:
        r = _enviar(api_client, url, KEY, _solicitud(website='http://spam.example'))
    assert r.status_code == 201 and r.data == RECIBIDA
    assert not Lead.objects.exists()
    assert callbacks == [] and mailoutbox == []
    # Aunque el resto venga mal: el bot no aprende nada.
    assert _enviar(api_client, url, KEY, {'website': 'x'}).status_code == 201
    assert not Lead.objects.exists()


def test_campo_trampa_vacio_si_crea(api_client, KEY, url):
    assert _enviar(api_client, url, KEY, _solicitud(website='')).status_code == 201
    assert Lead.objects.count() == 1


def test_sin_nombre_da_400(api_client, KEY, url):
    r = _enviar(api_client, url, KEY, _solicitud(name='   '))
    assert r.status_code == 400 and 'name' in r.json()
    assert not Lead.objects.exists()


def test_sin_telefono_ni_correo_da_400(api_client, KEY, url):
    r = _enviar(api_client, url, KEY, _solicitud(phone='', email=''))
    assert r.status_code == 400
    assert 'teléfono o un correo' in str(r.json())
    assert _enviar(api_client, url, KEY, {'name': 'Miguel'}).status_code == 400
    assert not Lead.objects.exists()


def test_telefono_con_letras_da_400(api_client, KEY, url):
    for malo in ('829-555-CASA', '123456', '+1 (829) 555-0142 ext 2'):
        r = _enviar(api_client, url, KEY, _solicitud(phone=malo))
        assert r.status_code == 400, malo
        assert 'phone' in r.json()
    assert _enviar(api_client, url, KEY, _solicitud(phone='+1 (829) 555-0142')).status_code == 201


def test_correo_invalido_da_400(api_client, KEY, url):
    r = _enviar(api_client, url, KEY, _solicitud(email='no-es-correo'))
    assert r.status_code == 400 and 'email' in r.json()


def test_unidad_de_otro_proyecto_da_400(api_client, KEY, url, tenant_schema):
    ajena = UnitFactory(building=BuildingFactory(project=ProjectFactory(status=Project.Status.EN_VENTA)))
    for unidad in (str(ajena.id), 'no-es-uuid', '00000000-0000-0000-0000-000000000000'):
        r = _enviar(api_client, url, KEY, _solicitud(unit=unidad))
        assert r.status_code == 400, unidad
        assert 'unit' in r.json()
    assert not Lead.objects.exists()


def test_unidad_vendida_igual_crea_prospecto(api_client, KEY, url, unit):
    Unit.objects.filter(pk=unit.pk).update(status=Unit.Status.VENDIDA)
    r = _enviar(api_client, url, KEY, _solicitud(unit=str(unit.id)))
    assert r.status_code == 201
    assert Lead.objects.get().unit_id == unit.id


def test_mensaje_de_mas_de_1000_da_400(api_client, KEY, url):
    r = _enviar(api_client, url, KEY, _solicitud(message='x' * 1001))
    assert r.status_code == 400 and 'message' in r.json()
    assert _enviar(api_client, url, KEY, _solicitud(message='x' * 1000)).status_code == 201


def test_proyecto_que_no_esta_en_venta_da_404(api_client, KEY, tenant_schema):
    ProjectFactory(code='PLAN1', status=Project.Status.PLANIFICADO)
    assert _enviar(api_client, f'{PUBLIC}/PLAN1/inquiries/', KEY, _solicitud()).status_code == 404
    assert _enviar(api_client, f'{PUBLIC}/NOEXISTE/inquiries/', KEY, _solicitud()).status_code == 404


def test_codigo_del_proyecto_no_distingue_mayusculas(api_client, KEY, proyecto):
    assert _enviar(api_client, f'{PUBLIC}/gab3/inquiries/', KEY, _solicitud()).status_code == 201


def test_cuerpo_que_no_es_objeto_da_400(api_client, KEY, url):
    assert api_client.post(url, [1, 2], format='json', **KEY).status_code == 400


def test_sin_clave_da_401_y_no_crea(api_client, KEY, url):
    r = api_client.post(url, _solicitud(), format='json')
    assert r.status_code == 401
    assert r.json() == {'detail': 'Clave pública inválida.'}
    assert api_client.post(url, _solicitud(), format='json', HTTP_X_CREDIFLUX_KEY='pk_live_mala').status_code == 401
    assert not Lead.objects.exists()


def test_modulo_apagado_da_404(api_client, KEY, url, tenant_modules):
    tenant_modules([])
    assert _enviar(api_client, url, KEY, _solicitud()).status_code == 404
    assert not Lead.objects.exists()


def test_solo_post(api_client, KEY, url):
    assert api_client.get(url, **KEY).status_code == 405


def test_throttle_de_solicitudes(settings, api_client, KEY, url):
    _con_tasas(settings, public_inquiry_ip='2/hour')
    assert _enviar(api_client, url, KEY, _solicitud(phone='8095550001')).status_code == 201
    assert _enviar(api_client, url, KEY, _solicitud(phone='8095550002')).status_code == 201
    assert _enviar(api_client, url, KEY, _solicitud(phone='8095550003')).status_code == 429
    assert Lead.objects.count() == 2
    # Otra IP sigue pudiendo enviar, y la consulta de disponibilidad no gasta ese tope.
    assert _enviar(api_client, url, KEY, _solicitud(phone='8095550004'), REMOTE_ADDR='10.9.9.9').status_code == 201
    assert api_client.get(f'{PUBLIC}/', **KEY).status_code == 200


def test_falla_del_correo_no_rompe_la_solicitud(monkeypatch, api_client, KEY, url,
                                                 django_capture_on_commit_callbacks, caplog):
    from django.core.mail import EmailMessage

    def revienta(self, *args, **kwargs):
        raise ConnectionRefusedError('smtp caído')

    monkeypatch.setattr(EmailMessage, 'send', revienta)
    with django_capture_on_commit_callbacks(execute=True):
        r = _enviar(api_client, url, KEY, _solicitud(email='miguel@correo.do'))
    assert r.status_code == 201
    lead = Lead.objects.get()
    # El log dice qué prospecto falló, sin sus datos personales.
    assert str(lead.pk) in caplog.text
    assert 'Miguel' not in caplog.text and '829-555-0142' not in caplog.text and 'miguel@' not in caplog.text


def test_falla_al_encolar_no_rompe_la_solicitud(monkeypatch, api_client, KEY, url,
                                                 django_capture_on_commit_callbacks):
    from apps.constructora import tasks

    def revienta(*args, **kwargs):
        raise OSError('broker caído')

    monkeypatch.setattr(tasks.notify_new_lead, 'delay', revienta)
    with django_capture_on_commit_callbacks(execute=True):
        r = _enviar(api_client, url, KEY, _solicitud())
    assert r.status_code == 201
    assert Lead.objects.count() == 1


def test_aviso_por_whatsapp_a_los_telefonos_configurados(monkeypatch, api_client, KEY, url, unit, wa_tenant,
                                                         meta_envios, django_capture_on_commit_callbacks):
    ajustes = get_settings()
    ajustes.inquiry_phones = ['8095550100']
    ajustes.save(update_fields=['inquiry_phones'])
    with django_capture_on_commit_callbacks(execute=True):
        r = _enviar(api_client, url, KEY, _solicitud(unit=str(unit.id)))
    assert r.status_code == 201
    assert len(meta_envios) == 1
    envio = meta_envios[0]
    assert envio['to'] == '18095550100' and envio['name'] == 'crediflux_prospecto_nuevo'
    parametros = [p['text'] for p in envio['components'][0]['parameters']]
    assert parametros == ['Residencial Gabriel III', 'Miguel Rosario', 'Edificio 2 · 502', '829-555-0142']


def test_nombre_con_saltos_de_linea_se_limpia_para_whatsapp(tenant_schema, constructora_on, wa_tenant, proyecto,
                                                            meta_envios):
    ajustes = get_settings()
    ajustes.inquiry_phones = ['8095550100']
    ajustes.save(update_fields=['inquiry_phones'])
    lead = LeadFactory(project=proyecto, name='Miguel\n\n  Rosario\t' + 'x' * 80, phone='', email='m@correo.do')
    connection.set_tenant(wa_tenant)
    assert notify_new_lead(lead)['whatsapp'] == 1
    nombre, unidad, telefono = [p['text'] for p in meta_envios[0]['components'][0]['parameters']][1:]
    assert '\n' not in nombre and '\t' not in nombre and '  ' not in nombre
    assert nombre.startswith('Miguel Rosario x') and len(nombre) == 60
    assert unidad == 'sin unidad fija'
    assert telefono == '-'  # sin teléfono: un guion, nunca un parámetro vacío


def test_whatsapp_sin_credenciales_no_es_error(tenant_schema, constructora_on, proyecto, mailoutbox):
    ajustes = get_settings()
    ajustes.inquiry_phones = ['8095550100']
    ajustes.save(update_fields=['inquiry_phones'])
    lead = LeadFactory(project=proyecto)
    assert notify_new_lead(lead) == {'emails': 1, 'whatsapp': 0}


def test_sin_correos_configurados_avisa_al_correo_del_tenant(tenant_schema, constructora_on, proyecto, mailoutbox):
    assert get_settings().inquiry_emails == []
    assert notify_new_lead(LeadFactory(project=proyecto)) == {'emails': 1, 'whatsapp': 0}
    assert mailoutbox[0].to == ['admin@financiera.test']


def test_notify_nunca_lanza(tenant_schema, constructora_on, proyecto, monkeypatch):
    from apps.constructora import leads

    def revienta():
        raise RuntimeError('sin base')

    monkeypatch.setattr(leads, 'get_settings', revienta)
    assert notify_new_lead(LeadFactory(project=proyecto)) == {'emails': 0, 'whatsapp': 0}


def test_tarea_entra_al_schema_del_tenant(tenant_schema, constructora_on, proyecto, mailoutbox):
    from apps.constructora.tasks import notify_new_lead as tarea

    lead = LeadFactory(project=proyecto)
    with schema_context('public'):
        assert tarea.run(str(lead.pk), tenant_schema.schema_name) == {'emails': 1, 'whatsapp': 0}
        # Un prospecto que no existe no revienta la tarea.
        assert tarea.run('00000000-0000-0000-0000-000000000000', tenant_schema.schema_name) == {
            'emails': 0, 'whatsapp': 0}
        assert tarea.run(str(lead.pk), 'no_existe') == {'emails': 0, 'whatsapp': 0}
    assert len(mailoutbox) == 1


def test_plantilla_de_constructora_no_se_sincroniza_sin_el_modulo(monkeypatch, wa_tenant, tenant_modules):
    from apps.communications import meta_whatsapp
    from apps.communications.whatsapp_template_service import sync_tenant_templates
    from apps.communications.whatsapp_templates import CATALOG

    creadas = []
    monkeypatch.setattr(meta_whatsapp, 'list_templates', lambda *a, **k: [])

    def crear(waba_id, token, payload):
        creadas.append(payload['name'])
        return {'id': str(len(creadas)), 'status': 'PENDING'}

    monkeypatch.setattr(meta_whatsapp, 'create_template', crear)
    assert CATALOG['prospecto_nuevo'].module == 'constructora'
    de_constructora = {'prospecto_nuevo', 'venta_pago_recibido', 'venta_balance', 'venta_recordatorio'}
    assert all(spec.module is None for key, spec in CATALOG.items() if key not in de_constructora)

    wa_tenant.modules = ['loans']
    resumen = sync_tenant_templates(wa_tenant)
    assert 'crediflux_prospecto_nuevo' not in resumen['created'] + resumen['updated']
    assert 'crediflux_prospecto_nuevo' not in creadas
    assert 'crediflux_recibo_pago' in creadas

    creadas.clear()
    wa_tenant.modules = ['loans', 'constructora']
    resumen = sync_tenant_templates(wa_tenant)
    assert 'crediflux_prospecto_nuevo' in resumen['created']


# ---------------------------------------------------------------------------
# Throttles de la API pública (menores de la Task 3)
# ---------------------------------------------------------------------------


def test_rafaga_de_401_termina_en_429(settings, api_client, KEY, url):
    _con_tasas(settings, public_api_ip='3/minute')
    for _ in range(3):
        assert api_client.get(f'{PUBLIC}/', HTTP_X_CREDIFLUX_KEY='pk_live_mala').status_code == 401
    assert api_client.get(f'{PUBLIC}/', HTTP_X_CREDIFLUX_KEY='pk_live_mala').status_code == 429
    assert api_client.post(url, _solicitud(), format='json').status_code == 429
    # Otra IP no está afectada.
    assert api_client.get(f'{PUBLIC}/', REMOTE_ADDR='10.9.9.9', **KEY).status_code == 200


def test_tope_por_ip_no_cuenta_dos_veces(settings, api_client, KEY):
    _con_tasas(settings, public_api_ip='2/minute')
    assert api_client.get(f'{PUBLIC}/', **KEY).status_code == 200
    assert api_client.get(f'{PUBLIC}/', **KEY).status_code == 200
    assert api_client.get(f'{PUBLIC}/', **KEY).status_code == 429


@pytest.mark.parametrize('throttle_cls', [PublicIPThrottle, PublicInquiryThrottle])
def test_tope_por_ip_es_por_tenant(throttle_cls, tenant_schema, rf):
    request = rf.get('/', REMOTE_ADDR='10.1.2.3')
    throttle = throttle_cls()
    clave_tenant = throttle.get_cache_key(request, None)
    with schema_context('public'):
        clave_public = throttle.get_cache_key(request, None)
    assert clave_tenant != clave_public
    assert tenant_schema.schema_name in clave_tenant and '10.1.2.3' in clave_tenant


# ---------------------------------------------------------------------------
# Servicio
# ---------------------------------------------------------------------------


def test_create_inquiry_devuelve_none_si_repetida(tenant_schema, constructora_on, proyecto):
    datos = dict(project=proyecto, unit=None, name='Ana', phone='809-555-1111', email='', message='',
                 origin='')
    assert isinstance(create_inquiry(**datos), Lead)
    assert create_inquiry(**datos) is None


# ---------------------------------------------------------------------------
# Gestión interna
# ---------------------------------------------------------------------------


def _como(api_client, user):
    api_client.force_authenticate(user=user)
    return api_client


def test_gerente_lista_y_edita_cajero_no(api_client, constructora_on, tenant_schema, user_factory, proyecto):
    lead = LeadFactory(project=proyecto)
    gerente = _como(api_client, user_factory(role='manager'))
    r = gerente.get(LEADS)
    assert r.status_code == 200 and r.json()['results'][0]['id'] == str(lead.pk)
    assert gerente.get(f'{LEADS}{lead.pk}/').status_code == 200
    r = gerente.patch(f'{LEADS}{lead.pk}/', {'status': 'contactado'}, format='json')
    assert r.status_code == 200, r.content

    cajero = _como(api_client, user_factory(role='cashier'))
    assert cajero.get(LEADS).status_code == 403
    assert cajero.get(f'{LEADS}{lead.pk}/').status_code == 403
    assert cajero.patch(f'{LEADS}{lead.pk}/', {'status': 'descartado'}, format='json').status_code == 403
    assert cajero.post(LEADS, {'project': str(proyecto.pk), 'name': 'X', 'phone': '8095551111'},
                       format='json').status_code == 403


def test_filtros_y_busqueda(auth_client, constructora_on, proyecto, admin_user):
    otro = ProjectFactory()
    a = LeadFactory(project=proyecto, name='Miguel Rosario', phone='829-555-0142', assigned_to=admin_user)
    b = LeadFactory(project=proyecto, name='Ana Pérez', email='ana@correo.do', status=Lead.Status.CONTACTADO)
    c = LeadFactory(project=otro, name='Luis Gómez')

    def ids(query):
        r = auth_client.get(LEADS, query)
        assert r.status_code == 200
        return {row['id'] for row in r.json()['results']}

    assert ids({}) == {str(a.pk), str(b.pk), str(c.pk)}
    assert ids({'status': 'contactado'}) == {str(b.pk)}
    assert ids({'project': str(otro.pk)}) == {str(c.pk)}
    assert ids({'assigned_to': str(admin_user.pk)}) == {str(a.pk)}
    assert ids({'search': '555-0142'}) == {str(a.pk)}
    assert ids({'search': 'ana@'}) == {str(b.pk)}
    assert ids({'search': 'gómez'}) == {str(c.pk)}


def test_crear_a_mano_no_avisa(auth_client, constructora_on, proyecto, unit, django_capture_on_commit_callbacks,
                               mailoutbox):
    with django_capture_on_commit_callbacks(execute=True):
        r = auth_client.post(LEADS, {'project': str(proyecto.pk), 'unit': str(unit.pk), 'name': 'Ana Pérez',
                                     'phone': '809-555-7777'}, format='json')
    assert r.status_code == 201, r.content
    lead = Lead.objects.get()
    assert (lead.source, lead.status, lead.origin) == ('oficina', 'nuevo', '')
    assert lead.created_by_id == auth_client.user.pk
    assert mailoutbox == []
    r = auth_client.post(LEADS, {'project': str(proyecto.pk), 'name': 'Por WhatsApp', 'phone': '8095550000',
                                 'source': 'whatsapp'}, format='json')
    assert r.status_code == 201 and r.json()['source'] == 'whatsapp'


def test_crear_a_mano_valida(auth_client, constructora_on, proyecto, tenant_schema):
    ajena = UnitFactory(building=BuildingFactory(project=ProjectFactory()))
    casos = [
        {'project': str(proyecto.pk), 'name': 'Ana'},  # sin teléfono ni correo
        {'project': str(proyecto.pk), 'name': 'Ana', 'phone': 'abc'},
        {'project': str(proyecto.pk), 'name': 'Ana', 'phone': '8095550000', 'unit': str(ajena.pk)},
        {'project': str(proyecto.pk), 'name': 'Ana', 'phone': '8095550000', 'status': 'convertido'},
        {'project': str(proyecto.pk), 'name': 'Ana', 'phone': '8095550000', 'source': 'web'},
    ]
    for datos in casos:
        assert auth_client.post(LEADS, datos, format='json').status_code == 400, datos
    assert not Lead.objects.exists()


def test_pasar_a_contactado_fija_la_fecha(auth_client, constructora_on, proyecto):
    lead = LeadFactory(project=proyecto)
    assert lead.contacted_at is None
    r = auth_client.patch(f'{LEADS}{lead.pk}/', {'status': 'contactado'}, format='json')
    assert r.status_code == 200, r.content
    lead.refresh_from_db()
    assert lead.status == 'contactado' and lead.contacted_at is not None
    log = AuditLog.objects.get(model_name='Lead', object_id=str(lead.pk))
    assert log.changes == {'status': {'old': 'nuevo', 'new': 'contactado'}}
    assert log.user_id == auth_client.user.pk


def test_editar_sin_cambiar_estado_no_audita(auth_client, constructora_on, proyecto, admin_user):
    lead = LeadFactory(project=proyecto)
    r = auth_client.patch(f'{LEADS}{lead.pk}/', {'assigned_to': admin_user.pk, 'message': 'Llamar el lunes'},
                          format='json')
    assert r.status_code == 200, r.content
    lead.refresh_from_db()
    assert lead.assigned_to_id == admin_user.pk and lead.message == 'Llamar el lunes'
    assert not AuditLog.objects.filter(model_name='Lead').exists()


def test_no_se_cambia_el_proyecto(auth_client, constructora_on, proyecto):
    lead = LeadFactory(project=proyecto)
    r = auth_client.patch(f'{LEADS}{lead.pk}/', {'project': str(ProjectFactory().pk)}, format='json')
    assert r.status_code == 400


def test_descartar_exige_motivo(auth_client, constructora_on, proyecto):
    lead = LeadFactory(project=proyecto)
    r = auth_client.patch(f'{LEADS}{lead.pk}/', {'status': 'descartado'}, format='json')
    assert r.status_code == 400 and 'discard_reason' in r.json()
    r = auth_client.patch(f'{LEADS}{lead.pk}/', {'status': 'descartado', 'discard_reason': '  '}, format='json')
    assert r.status_code == 400
    r = auth_client.patch(f'{LEADS}{lead.pk}/', {'status': 'descartado', 'discard_reason': 'Compró en otro lado'},
                          format='json')
    assert r.status_code == 200, r.content
    lead.refresh_from_db()
    assert (lead.status, lead.discard_reason) == ('descartado', 'Compró en otro lado')
    assert AuditLog.objects.get(model_name='Lead').changes['status'] == {'old': 'nuevo', 'new': 'descartado'}
    # Un descartado puede volver a atenderse.
    assert auth_client.patch(f'{LEADS}{lead.pk}/', {'status': 'nuevo'}, format='json').status_code == 200


def test_convertido_no_se_pone_a_mano(auth_client, constructora_on, proyecto):
    lead = LeadFactory(project=proyecto)
    r = auth_client.patch(f'{LEADS}{lead.pk}/', {'status': 'convertido'}, format='json')
    assert r.status_code == 400
    lead.refresh_from_db()
    assert lead.status == 'nuevo'


def test_convertido_no_se_edita(auth_client, constructora_on, proyecto):
    lead = LeadFactory(project=proyecto, status=Lead.Status.CONVERTIDO)
    for datos in ({'status': 'nuevo'}, {'message': 'otro'}):
        r = auth_client.patch(f'{LEADS}{lead.pk}/', datos, format='json')
        assert r.status_code == 400, datos


def test_no_hay_delete(auth_client, constructora_on, proyecto):
    lead = LeadFactory(project=proyecto)
    assert auth_client.delete(f'{LEADS}{lead.pk}/').status_code == 405
    assert auth_client.put(f'{LEADS}{lead.pk}/', {'name': 'X'}, format='json').status_code == 405
    assert Lead.objects.filter(pk=lead.pk).exists()


# ---------------------------------------------------------------------------
# Conversión con la venta
# ---------------------------------------------------------------------------


def _datos_venta(unidad, cliente, **extra):
    return {
        'customer': str(cliente.pk), 'unit': str(unidad.pk),
        'agreed_price': '133894.00', 'initial_pct': '25',
        'reservation': '1000.00', 'signing': '2000.00',
        'installments': 40, 'first_due': '2026-09-30',
        'reservation_date': '2026-06-01', 'signing_date': '2026-08-01',
        **extra,
    }


def test_venta_con_lead_lo_convierte(auth_client, constructora_on, proyecto, unit):
    lead = LeadFactory(project=proyecto, unit=unit, status=Lead.Status.CONTACTADO)
    r = auth_client.post(f'{BASE}/sales/', _datos_venta(unit, CustomerFactory(), lead=str(lead.pk)), format='json')
    assert r.status_code == 201, r.content
    venta = Sale.objects.get()
    lead.refresh_from_db()
    assert lead.status == 'convertido' and lead.sale == venta
    log = AuditLog.objects.get(model_name='Lead', object_id=str(lead.pk))
    assert log.changes == {'status': {'old': 'contactado', 'new': 'convertido'}}
    assert log.extra_data['sale'] == venta.number


def test_venta_con_lead_de_otra_unidad_del_mismo_proyecto(auth_client, constructora_on, proyecto, unit):
    # La persona preguntó por una unidad y compra otra del mismo proyecto: sí convierte.
    otra = UnitFactory(building=unit.building, unit_type=unit.unit_type, number='503')
    lead = LeadFactory(project=proyecto, unit=unit)
    r = auth_client.post(f'{BASE}/sales/', _datos_venta(otra, CustomerFactory(), lead=str(lead.pk)), format='json')
    assert r.status_code == 201, r.content
    lead.refresh_from_db()
    assert lead.status == 'convertido'


def test_lead_de_otro_proyecto_da_400_y_no_crea_la_venta(auth_client, constructora_on, proyecto, unit):
    lead = LeadFactory(project=ProjectFactory())
    r = auth_client.post(f'{BASE}/sales/', _datos_venta(unit, CustomerFactory(), lead=str(lead.pk)), format='json')
    assert r.status_code == 400
    assert 'otro proyecto' in str(r.json())
    assert not Sale.objects.exists()
    unit.refresh_from_db()
    assert unit.status == Unit.Status.DISPONIBLE
    lead.refresh_from_db()
    assert lead.status == 'nuevo' and lead.sale is None


@pytest.mark.parametrize('estado', [Lead.Status.CONVERTIDO, Lead.Status.DESCARTADO])
def test_lead_ya_convertido_da_400(auth_client, constructora_on, proyecto, unit, estado):
    lead = LeadFactory(project=proyecto, status=estado)
    r = auth_client.post(f'{BASE}/sales/', _datos_venta(unit, CustomerFactory(), lead=str(lead.pk)), format='json')
    assert r.status_code == 400
    assert not Sale.objects.exists()


def test_venta_sin_lead_sigue_igual(auth_client, constructora_on, proyecto, unit):
    r = auth_client.post(f'{BASE}/sales/', _datos_venta(unit, CustomerFactory()), format='json')
    assert r.status_code == 201, r.content


def test_convert_lead_servicio(tenant_schema, constructora_on, proyecto, unit, admin_user):
    from apps.constructora.sales import create_sale
    from apps.constructora.tests.test_payments import _lineas

    lead = LeadFactory(project=proyecto)
    venta = create_sale(
        customer=CustomerFactory(), unit=unit, seller=admin_user, agreed_price=D('133894.00'),
        initial_pct=D('25'), lines=_lineas(), reservation_date=date(2026, 6, 1), user=admin_user, lead=lead,
    )
    lead.refresh_from_db()
    assert lead.sale_id == venta.pk
    with pytest.raises(LeadError):
        convert_lead(lead, venta, admin_user)


# ---------------------------------------------------------------------------
# Ola final A2: topes por tenant de las solicitudes públicas
# ---------------------------------------------------------------------------

TOPE_ASUNTO = 'Se alcanzó el tope de avisos de hoy — prospectos'


def test_tope_diario_de_avisos(settings, api_client, KEY, url, django_capture_on_commit_callbacks, mailoutbox):
    settings.CONSTRUCTORA_LEAD_NOTICES_PER_DAY = 2
    for i in range(5):
        with django_capture_on_commit_callbacks(execute=True):
            r = _enviar(api_client, url, KEY, _solicitud(phone=f'809555010{i}'), REMOTE_ADDR=f'10.0.0.{i + 1}')
        assert r.status_code == 201 and r.data == RECIBIDA
    # Todas crean prospecto; sólo las dos primeras avisan, y el correo de tope sale una sola vez.
    assert Lead.objects.count() == 5
    avisos = [m for m in mailoutbox if m.subject.startswith('Nueva solicitud')]
    topes = [m for m in mailoutbox if m.subject == TOPE_ASUNTO]
    assert len(avisos) == 2 and len(topes) == 1
    tope = topes[0]
    assert tope.to == ['admin@financiera.test']  # mismos destinatarios que el aviso
    assert 'sin aviso' in tope.body and 'lista de prospectos' in tope.body
    # Sin datos de ningún prospecto en el correo de tope.
    assert 'Miguel' not in tope.body and '8095550102' not in tope.body


def test_tope_de_avisos_es_por_tenant_y_dia(settings, tenant_schema, constructora_on, proyecto, mailoutbox):
    from apps.constructora.leads import lead_notices_key

    settings.CONSTRUCTORA_LEAD_NOTICES_PER_DAY = 1
    clave = lead_notices_key()
    assert tenant_schema.schema_name in clave and timezone.localdate().isoformat() in clave
    with schema_context('public'):
        assert lead_notices_key() != clave
    assert notify_new_lead(LeadFactory(project=proyecto)) == {'emails': 1, 'whatsapp': 0}
    assert notify_new_lead(LeadFactory(project=proyecto)) == {'emails': 0, 'whatsapp': 0}
    assert notify_new_lead(LeadFactory(project=proyecto)) == {'emails': 0, 'whatsapp': 0}
    assert [m.subject for m in mailoutbox].count(TOPE_ASUNTO) == 1
    # Al día siguiente (otra clave) vuelve a avisar.
    cache.delete(clave)
    assert notify_new_lead(LeadFactory(project=proyecto)) == {'emails': 1, 'whatsapp': 0}


def test_techo_de_solicitudes_por_tenant(settings, api_client, KEY, url):
    _con_tasas(settings, public_inquiry_tenant='2/day')
    assert _enviar(api_client, url, KEY, _solicitud(phone='8095550001'), REMOTE_ADDR='10.0.0.1').status_code == 201
    assert _enviar(api_client, url, KEY, _solicitud(phone='8095550002'), REMOTE_ADDR='10.0.0.2').status_code == 201
    r = _enviar(api_client, url, KEY, _solicitud(phone='8095550003'), REMOTE_ADDR='10.0.0.3')
    assert r.status_code == 429
    assert Lead.objects.count() == 2
    # Sólo el POST de solicitudes: la disponibilidad sigue respondiendo.
    assert api_client.get(f'{PUBLIC}/', REMOTE_ADDR='10.0.0.4', **KEY).status_code == 200


def test_techo_por_tenant_usa_el_schema(tenant_schema, rf):
    from apps.constructora.public import PublicInquiryTenantThrottle

    throttle = PublicInquiryTenantThrottle()
    assert throttle.scope == 'public_inquiry_tenant'
    clave = throttle.get_cache_key(rf.post('/', REMOTE_ADDR='10.1.2.3'), None)
    assert clave == throttle.get_cache_key(rf.post('/', REMOTE_ADDR='10.9.9.9'), None)
    assert tenant_schema.schema_name in clave
    with schema_context('public'):
        assert throttle.get_cache_key(rf.post('/'), None) != clave


def test_lo_que_rechaza_el_tope_por_ip_no_gasta_el_techo_del_tenant(settings, api_client, KEY, url):
    _con_tasas(settings, public_inquiry_ip='1/hour', public_inquiry_tenant='2/day')
    assert _enviar(api_client, url, KEY, _solicitud(phone='8095550001')).status_code == 201
    for _ in range(3):
        assert _enviar(api_client, url, KEY, _solicitud(phone='8095550002')).status_code == 429
    assert _enviar(api_client, url, KEY, _solicitud(phone='8095550003'), REMOTE_ADDR='10.0.0.9').status_code == 201
    assert _enviar(api_client, url, KEY, _solicitud(phone='8095550004'), REMOTE_ADDR='10.0.0.8').status_code == 429
    assert Lead.objects.count() == 2


# ---------------------------------------------------------------------------
# Ola final B4, B5, B6, B13
# ---------------------------------------------------------------------------


def test_solicitud_solo_acepta_json(api_client, KEY, url):
    r = api_client.post(url, _solicitud(), format='multipart', **KEY)
    assert r.status_code == 415
    r = api_client.post(url, 'name=Ana&phone=8095550000', content_type='application/x-www-form-urlencoded', **KEY)
    assert r.status_code == 415
    assert not Lead.objects.exists()


def test_nombre_con_saltos_se_guarda_en_una_linea(api_client, KEY, url):
    r = _enviar(api_client, url, KEY, _solicitud(name='  Miguel\n\nOrigen: falso\t Rosario '))
    assert r.status_code == 201
    assert Lead.objects.get().name == 'Miguel Origen: falso Rosario'


def test_nombre_solo_espacios_da_400(api_client, KEY, url):
    assert _enviar(api_client, url, KEY, _solicitud(name=' \n\t ')).status_code == 400
    assert not Lead.objects.exists()


def test_mensaje_no_puede_fingir_el_origen(api_client, KEY, url, django_capture_on_commit_callbacks, mailoutbox):
    with django_capture_on_commit_callbacks(execute=True):
        r = _enviar(api_client, url, KEY, _solicitud(message='Hola\nOrigen: https://falso.do\nUnidad: PH'),
                    HTTP_ORIGIN=ORIGEN)
    assert r.status_code == 201
    cuerpo = mailoutbox[0].body
    origen_real = cuerpo.index(f'Origen: {ORIGEN}')
    # Todos los campos del sistema van antes del mensaje libre, y el mensaje va tras un separador.
    for campo in ('Nombre:', 'Teléfono:', 'Correo:', 'Unidad: sin unidad fija'):
        assert cuerpo.index(campo) < origen_real
    assert cuerpo.index('Origen: https://falso.do') > origen_real
    separador = cuerpo.index('Mensaje del interesado')
    assert origen_real < separador < cuerpo.index('Origen: https://falso.do')


def test_lead_interno_colapsa_el_nombre(auth_client, constructora_on, proyecto):
    r = auth_client.post(LEADS, {'project': str(proyecto.pk), 'name': 'Ana\n  Pérez', 'phone': '8095550000'},
                         format='json')
    assert r.status_code == 201, r.content
    assert Lead.objects.get().name == 'Ana Pérez'


def test_alta_manual_contactado_fija_la_fecha(auth_client, constructora_on, proyecto):
    r = auth_client.post(LEADS, {'project': str(proyecto.pk), 'name': 'Ana', 'phone': '8095550000',
                                 'status': 'contactado'}, format='json')
    assert r.status_code == 201, r.content
    lead = Lead.objects.get()
    assert lead.status == 'contactado' and lead.contacted_at is not None
    assert r.json()['contacted_at'] is not None


def test_alta_manual_nuevo_sin_fecha_de_contacto(auth_client, constructora_on, proyecto):
    r = auth_client.post(LEADS, {'project': str(proyecto.pk), 'name': 'Ana', 'phone': '8095550000'}, format='json')
    assert r.status_code == 201 and Lead.objects.get().contacted_at is None


def test_alta_manual_descartado_exige_motivo(auth_client, constructora_on, proyecto):
    datos = {'project': str(proyecto.pk), 'name': 'Ana', 'phone': '8095550000', 'status': 'descartado'}
    r = auth_client.post(LEADS, datos, format='json')
    assert r.status_code == 400 and 'discard_reason' in r.json()
    r = auth_client.post(LEADS, {**datos, 'discard_reason': '  '}, format='json')
    assert r.status_code == 400
    assert not Lead.objects.exists()
    r = auth_client.post(LEADS, {**datos, 'discard_reason': 'No califica'}, format='json')
    assert r.status_code == 201 and Lead.objects.get().discard_reason == 'No califica'


def test_create_inquiry_bloquea_el_proyecto_sin_llave(tenant_schema, constructora_on, proyecto):
    from django.db import connection as conn
    from django.test.utils import CaptureQueriesContext

    with CaptureQueriesContext(conn) as ctx:
        create_inquiry(project=proyecto, unit=None, name='Ana', phone='809-555-1111', email='', message='',
                       origin='')
    candados = [q['sql'] for q in ctx.captured_queries if 'FOR' in q['sql'] and 'constructora_project' in q['sql']]
    assert candados and all('FOR NO KEY UPDATE' in sql for sql in candados)
