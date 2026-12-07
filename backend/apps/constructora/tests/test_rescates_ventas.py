"""Plan 3b, tarea 2: co-comprador, borradores de venta, promesa de compraventa y códigos opcionales."""
import contextlib
import json
import re
import zlib
from base64 import a85decode
from datetime import date, timedelta
from decimal import Decimal as D
from types import SimpleNamespace
from unittest import mock

import pyotp
import pytest
from django.core.cache import cache
from django.utils import timezone
from rest_framework.test import APIClient

from apps.audit.models import AuditLog
from apps.constructora.drafts import MAX_DRAFTS
from apps.constructora.models import ConstructoraSettings, PlanRevision, Sale, SaleDraft, Unit
from apps.constructora.printouts import (
    price_in_words,
    render_balance,
    render_promise,
    render_statement,
)
from apps.constructora.sales import cancel_sale
from tests.factories import BuildingFactory, CustomerFactory, ProjectFactory, UnitFactory

from .test_payments import _nueva_venta

BASE = '/api/constructora'
HOST = 'tenant.test.localhost'
AHORA = 1_900_000_015


# ---------------------------------------------------------------------------
# Utilidades
# ---------------------------------------------------------------------------


def _texto_pdf(pdf: bytes) -> str:
    """Texto de un PDF de reportlab: decodifica sus flujos (ASCII85 + Flate) y junta los `(…) Tj`."""
    partes = []
    for flujo in re.findall(rb'stream\r?\n(.*?)endstream', pdf, re.S):
        datos = flujo.strip()
        with contextlib.suppress(Exception):  # flujo sin comprimir o que no es de contenido
            datos = zlib.decompress(a85decode(datos.removesuffix(b'~>')))
        for literal in re.findall(rb'\(((?:\\.|[^\\)])*)\)\s*Tj', datos):
            literal = re.sub(rb'\\([0-7]{3})', lambda m: bytes([int(m.group(1), 8)]), literal)
            literal = re.sub(rb'\\(.)', rb'\1', literal)
            partes.append(literal.decode('cp1252', errors='replace'))
    return ' '.join(' '.join(partes).split())


def _ajustes(**campos):
    obj, _ = ConstructoraSettings.objects.get_or_create(singleton=1)
    for campo, valor in campos.items():
        setattr(obj, campo, valor)
    obj.save()
    return obj


def _cliente(user):
    client = APIClient(HTTP_HOST=HOST)
    client.force_authenticate(user=user)
    client.user = user
    return client


@pytest.fixture(autouse=True)
def _cache_limpia():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def venta(constructora_on, tenant_schema, admin_user):
    return _nueva_venta(admin_user)


@pytest.fixture
def otra_gerente(constructora_on, tenant_schema, user_factory):
    return _cliente(user_factory(role='manager'))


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


# ---------------------------------------------------------------------------
# Co-comprador
# ---------------------------------------------------------------------------


def _datos_venta(unidad, cliente, **extra):
    return {
        'customer': str(cliente.pk), 'unit': str(unidad.pk), 'agreed_price': '133894.00', 'initial_pct': '25',
        'reservation': '1000.00', 'signing': '2000.00', 'installments': 40, 'first_due': '2026-09-30',
        'reservation_date': '2026-06-01', 'signing_date': '2026-08-01', **extra,
    }


@pytest.fixture
def unidad(constructora_on, tenant_schema):
    proyecto = ProjectFactory(code='GAB3', currency='USD', delivery_date=date(2029, 1, 31))
    return UnitFactory(building=BuildingFactory(project=proyecto), list_price=D('133894.00'))


def test_crear_venta_con_cocomprador_lo_devuelve_en_detalle_y_lista(auth_client, constructora_on, unidad):
    comprador, co = CustomerFactory(first_name='Ana', last_name='Pérez'), CustomerFactory(
        first_name='Luis', last_name='Gómez', id_type='cedula', id_number='00112345678')
    r = auth_client.post(f'{BASE}/sales/', _datos_venta(unidad, comprador, co_buyer=str(co.pk)), format='json')
    assert r.status_code == 201, r.json()
    assert r.json()['co_buyer'] == str(co.pk)
    detalle = r.json()['co_buyer_detail']
    assert detalle['id'] == str(co.pk) and detalle['name'] == 'Luis Gómez' and detalle['id_number'] == '00112345678'

    lista = auth_client.get(f'{BASE}/sales/').json()['results']
    assert lista[0]['co_buyer'] == str(co.pk) and lista[0]['co_buyer_detail']['name'] == 'Luis Gómez'
    log = AuditLog.objects.get(action='create', model_name='Sale', object_id=r.json()['id'])
    assert log.extra_data['co_buyer'] == str(co.pk)


def test_venta_sin_cocomprador_lo_devuelve_nulo(auth_client, constructora_on, unidad):
    r = auth_client.post(f'{BASE}/sales/', _datos_venta(unidad, CustomerFactory()), format='json')
    assert r.status_code == 201
    assert r.json()['co_buyer'] is None and r.json()['co_buyer_detail'] is None
    assert r.json()['promise_signed_on'] is None


def test_mismo_cliente_dos_veces_da_400(auth_client, constructora_on, unidad):
    cliente = CustomerFactory()
    r = auth_client.post(f'{BASE}/sales/', _datos_venta(unidad, cliente, co_buyer=str(cliente.pk)), format='json')
    assert r.status_code == 400
    assert 'mismo cliente' in json.dumps(r.json(), ensure_ascii=False)
    assert Sale.objects.count() == 0
    assert Unit.objects.get(pk=unidad.pk).status == 'disponible'


def test_poner_y_quitar_cocomprador(auth_client, venta):
    co = CustomerFactory(first_name='Marta', last_name='Díaz')
    r = auth_client.patch(f'{BASE}/sales/{venta.pk}/co-buyer/', {'co_buyer': str(co.pk)}, format='json')
    assert r.status_code == 200, r.json()
    assert r.json()['co_buyer_detail']['name'] == 'Marta Díaz'
    log = AuditLog.objects.filter(model_name='Sale', object_id=str(venta.pk), changes__co_buyer__new=str(co.pk))
    assert log.count() == 1

    r = auth_client.patch(f'{BASE}/sales/{venta.pk}/co-buyer/', {'co_buyer': None}, format='json')
    assert r.status_code == 200
    assert r.json()['co_buyer'] is None
    venta.refresh_from_db()
    assert venta.co_buyer_id is None


def test_cocomprador_no_puede_ser_el_comprador_ni_faltar(auth_client, venta):
    r = auth_client.patch(f'{BASE}/sales/{venta.pk}/co-buyer/', {'co_buyer': str(venta.customer_id)}, format='json')
    assert r.status_code == 400
    assert 'mismo cliente' in r.json()['detail']
    r = auth_client.patch(f'{BASE}/sales/{venta.pk}/co-buyer/', {}, format='json')
    assert r.status_code == 400


def test_no_se_cambia_el_cocomprador_en_venta_cancelada_ni_entregada(auth_client, admin_user, venta):
    co = CustomerFactory()
    Sale.objects.filter(pk=venta.pk).update(status='entregada')
    r = auth_client.patch(f'{BASE}/sales/{venta.pk}/co-buyer/', {'co_buyer': str(co.pk)}, format='json')
    assert r.status_code == 400 and 'entregada' in r.json()['detail']
    Sale.objects.filter(pk=venta.pk).update(status='separada')
    cancel_sale(venta, reason='Prueba', user=admin_user)
    r = auth_client.patch(f'{BASE}/sales/{venta.pk}/co-buyer/', {'co_buyer': str(co.pk)}, format='json')
    assert r.status_code == 400 and 'cancelada' in r.json()['detail']
    venta.refresh_from_db()
    assert venta.co_buyer_id is None


def test_cocomprador_protegido_contra_borrado(venta):
    co = CustomerFactory()
    venta.co_buyer = co
    venta.save()
    from django.db.models import ProtectedError

    with pytest.raises(ProtectedError):
        co.delete()


def test_la_busqueda_de_ventas_encuentra_por_cocomprador(auth_client, venta):
    co = CustomerFactory(first_name='Zacarías', last_name='Quiñones')
    venta.co_buyer = co
    venta.save()
    r = auth_client.get(f'{BASE}/sales/', {'search': 'Quiñones'})
    assert [s['id'] for s in r.json()['results']] == [str(venta.pk)]
    assert auth_client.get(f'{BASE}/sales/', {'search': 'Nadie'}).json()['results'] == []


def test_balance_y_estado_nombran_a_ambos_compradores(venta, admin_user):
    venta.co_buyer = CustomerFactory(first_name='Zacarías', last_name='Quiñones')
    venta.save()
    from apps.constructora.printouts import sale_queryset

    sale = sale_queryset().get(pk=venta.pk)
    for pdf in (
        render_balance(sale, today=date(2026, 7, 1), user=admin_user),
        render_statement(sale, today=date(2026, 7, 1), user=admin_user),
    ):
        texto = _texto_pdf(pdf)
        assert venta.customer.get_full_name() in texto
        assert 'Zacarías Quiñones' in texto
        assert 'CO-COMPRADOR' in texto


def test_el_balance_sin_cocomprador_no_lo_menciona(venta, admin_user):
    from apps.constructora.printouts import sale_queryset

    texto = _texto_pdf(render_balance(sale_queryset().get(pk=venta.pk), today=date(2026, 7, 1), user=admin_user))
    assert venta.customer.get_full_name() in texto
    assert 'CO-COMPRADOR' not in texto


# ---------------------------------------------------------------------------
# Borradores
# ---------------------------------------------------------------------------


def test_borrador_crear_leer_editar_borrar(auth_client, constructora_on):
    r = auth_client.post(f'{BASE}/sale-drafts/', {'label': 'Ana · 3B', 'data': {'step': 2, 'unit': 'x'}}, format='json')
    assert r.status_code == 201, r.json()
    borrador = r.json()
    assert borrador['label'] == 'Ana · 3B' and borrador['data'] == {'step': 2, 'unit': 'x'}
    assert SaleDraft.objects.get(pk=borrador['id']).owner == auth_client.user

    r = auth_client.get(f'{BASE}/sale-drafts/')
    assert r.status_code == 200 and [d['id'] for d in r.json()] == [borrador['id']]

    r = auth_client.patch(f'{BASE}/sale-drafts/{borrador["id"]}/', {'data': {'step': 3}}, format='json')
    assert r.status_code == 200 and r.json()['data'] == {'step': 3} and r.json()['label'] == 'Ana · 3B'

    assert auth_client.delete(f'{BASE}/sale-drafts/{borrador["id"]}/').status_code == 204
    assert not SaleDraft.objects.exists()


def test_cada_usuario_ve_solo_sus_borradores(auth_client, otra_gerente):
    mio = auth_client.post(f'{BASE}/sale-drafts/', {'label': 'A', 'data': {}}, format='json').json()
    ajeno = otra_gerente.post(f'{BASE}/sale-drafts/', {'label': 'B', 'data': {}}, format='json').json()
    assert [d['id'] for d in auth_client.get(f'{BASE}/sale-drafts/').json()] == [mio['id']]
    assert [d['id'] for d in otra_gerente.get(f'{BASE}/sale-drafts/').json()] == [ajeno['id']]

    assert auth_client.get(f'{BASE}/sale-drafts/{ajeno["id"]}/').status_code == 404
    assert auth_client.patch(f'{BASE}/sale-drafts/{ajeno["id"]}/', {'label': 'x'}, format='json').status_code == 404
    assert auth_client.delete(f'{BASE}/sale-drafts/{ajeno["id"]}/').status_code == 404
    assert SaleDraft.objects.filter(pk=ajeno['id']).exists()


def test_el_borrador_21_da_400(auth_client, constructora_on):
    for n in range(MAX_DRAFTS):
        assert auth_client.post(f'{BASE}/sale-drafts/', {'label': str(n), 'data': {}}, format='json').status_code == 201
    r = auth_client.post(f'{BASE}/sale-drafts/', {'label': 'uno más', 'data': {}}, format='json')
    assert r.status_code == 400
    assert r.json()['code'] == 'demasiados_borradores'
    assert SaleDraft.objects.count() == MAX_DRAFTS


def test_el_tope_de_borradores_es_por_usuario(auth_client, otra_gerente):
    for _ in range(MAX_DRAFTS):
        auth_client.post(f'{BASE}/sale-drafts/', {'data': {}}, format='json')
    assert otra_gerente.post(f'{BASE}/sale-drafts/', {'data': {}}, format='json').status_code == 201


def test_borrador_de_30_kb_o_que_no_es_objeto_da_400(auth_client, constructora_on):
    r = auth_client.post(f'{BASE}/sale-drafts/', {'label': 'grande', 'data': {'notas': 'x' * 30_000}}, format='json')
    assert r.status_code == 400 and 'data' in r.json()
    for malo in ([], 'texto', 3, None):
        r = auth_client.post(f'{BASE}/sale-drafts/', {'data': malo}, format='json')
        assert r.status_code == 400, malo
    assert auth_client.post(f'{BASE}/sale-drafts/', {'label': 'x' * 121, 'data': {}}, format='json').status_code == 400
    assert not SaleDraft.objects.exists()
    # Justo debajo del tope pasa.
    assert auth_client.post(f'{BASE}/sale-drafts/', {'data': {'n': 'x' * 19_000}}, format='json').status_code == 201


def test_el_borrador_no_bloquea_la_unidad_ni_consume_numero(auth_client, unidad):
    r = auth_client.post(f'{BASE}/sale-drafts/', {'data': {'unit': str(unidad.pk)}}, format='json')
    assert r.status_code == 201
    assert Unit.objects.get(pk=unidad.pk).status == 'disponible'
    from apps.constructora.models import SaleSequence

    assert not SaleSequence.objects.exists()


def test_crear_venta_con_borrador_lo_borra(auth_client, unidad):
    borrador = SaleDraft.objects.create(owner=auth_client.user, label='Ana', data={'a': 1})
    r = auth_client.post(f'{BASE}/sales/', _datos_venta(unidad, CustomerFactory(), draft=str(borrador.pk)), format='json')
    assert r.status_code == 201, r.json()
    assert not SaleDraft.objects.filter(pk=borrador.pk).exists()


def test_si_la_venta_falla_el_borrador_sigue(auth_client, unidad):
    borrador = SaleDraft.objects.create(owner=auth_client.user, label='Ana', data={'a': 1})
    Unit.objects.filter(pk=unidad.pk).update(status='vendida')  # la unidad ya no está disponible
    r = auth_client.post(f'{BASE}/sales/', _datos_venta(unidad, CustomerFactory(), draft=str(borrador.pk)), format='json')
    assert r.status_code == 400
    assert SaleDraft.objects.filter(pk=borrador.pk).exists()
    assert Sale.objects.count() == 0


def test_no_se_usa_el_borrador_de_otro_usuario(auth_client, otra_gerente, unidad):
    ajeno = SaleDraft.objects.create(owner=otra_gerente.user, label='B', data={})
    r = auth_client.post(f'{BASE}/sales/', _datos_venta(unidad, CustomerFactory(), draft=str(ajeno.pk)), format='json')
    assert r.status_code == 400 and 'draft' in r.json()
    assert SaleDraft.objects.filter(pk=ajeno.pk).exists()
    assert Sale.objects.count() == 0


def test_borrador_enlaza_prospecto_y_lo_suelta_si_se_borra(auth_client, constructora_on):
    from apps.constructora.models import Lead

    lead = Lead.objects.create(project=ProjectFactory(), name='Interesado', phone='8095550000')
    r = auth_client.post(f'{BASE}/sale-drafts/', {'data': {}, 'lead': str(lead.pk)}, format='json')
    assert r.status_code == 201 and r.json()['lead'] == str(lead.pk)
    Lead.objects.filter(pk=lead.pk).delete()
    assert SaleDraft.objects.get(pk=r.json()['id']).lead_id is None


# ---------------------------------------------------------------------------
# Promesa de compraventa
# ---------------------------------------------------------------------------


def _promesa(client, venta):
    return client.get(f'{BASE}/sales/{venta.pk}/promise.pdf')


def test_precio_en_letras():
    assert price_in_words(D('133894.00'), 'USD') == (
        'CIENTO TREINTA Y TRES MIL OCHOCIENTOS NOVENTA Y CUATRO DÓLARES ESTADOUNIDENSES CON 00/100')
    assert price_in_words(D('2500000.50'), 'DOP') == (
        'DOS MILLONES QUINIENTOS MIL PESOS DOMINICANOS CON 50/100')
    assert price_in_words(D('1000000'), 'USD') == 'UN MILLÓN DE DÓLARES ESTADOUNIDENSES CON 00/100'
    assert price_in_words(D('1'), 'DOP') == 'UN PESO DOMINICANO CON 00/100'
    assert price_in_words(D('21000'), 'DOP') == 'VEINTIÚN MIL PESOS DOMINICANOS CON 00/100'


def test_promesa_pdf_con_clausulas_modelo(auth_client, venta, tenant):
    venta.co_buyer = CustomerFactory(first_name='Zacarías', last_name='Quiñones')
    venta.save()
    r = _promesa(auth_client, venta)
    assert r.status_code == 200
    assert r['Content-Type'] == 'application/pdf'
    assert r['Content-Disposition'].startswith('inline')
    assert r['Cache-Control'] == 'private, no-store'
    assert r.content.startswith(b'%PDF')
    texto = _texto_pdf(r.content)
    assert venta.number in texto
    assert venta.customer.get_full_name() in texto and 'Zacarías Quiñones' in texto
    assert venta.customer.id_number in texto
    assert tenant.business_name in texto
    assert 'Cuota 1 / 40' in texto and 'Cuota 40 / 40' in texto
    assert 'CIENTO TREINTA Y TRES MIL OCHOCIENTOS NOVENTA Y CUATRO DÓLARES ESTADOUNIDENSES' in texto
    assert 'US$ 133,894.00' in texto and 'Saldo a la entrega' in texto
    assert 'MODELO' in texto and 'revisar con su abogado' in texto
    assert 'FIRMAS' in texto
    assert 'download' not in r['Content-Disposition']
    assert _promesa(auth_client, venta).status_code == 200
    assert auth_client.get(f'{BASE}/sales/{venta.pk}/promise.pdf', {'download': '1'})['Content-Disposition'].startswith(
        'attachment')


def test_promesa_con_clausulas_propias_no_lleva_la_marca(auth_client, venta):
    _ajustes(promise_clauses='PRIMERA: el comprador paga puntual.\n\nSEGUNDA: se entrega en 2029 <b>tal cual</b>.')
    texto = _texto_pdf(_promesa(auth_client, venta).content)
    assert 'PRIMERA: el comprador paga puntual.' in texto
    # El marcado del usuario no se interpreta: sale como texto (reportlab separa los signos con espacios).
    assert 'SEGUNDA:seentregaen2029<b>talcual</b>.' in texto.replace(' ', '')
    assert 'MODELO' not in texto
    assert 'OBJETO' not in texto  # no salen las cláusulas modelo


def test_promesa_con_clausulas_en_blanco_usa_el_modelo(auth_client, venta):
    _ajustes(promise_clauses='   \n\n  ')
    assert 'MODELO' in _texto_pdf(_promesa(auth_client, venta).content)


def test_promesa_sin_cocomprador_no_lo_menciona(auth_client, venta):
    assert 'CO-COMPRADOR' not in _texto_pdf(_promesa(auth_client, venta).content)


def test_promesa_de_venta_cancelada_da_400(auth_client, admin_user, venta):
    cancel_sale(venta, reason='Prueba', user=admin_user)
    r = _promesa(auth_client, venta)
    assert r.status_code == 400
    assert r.json()['code'] == 'venta_cancelada'
    assert r['Content-Type'].startswith('application/json')


def test_promesa_de_venta_inexistente_da_404(auth_client, constructora_on):
    assert auth_client.get(f'{BASE}/sales/00000000-0000-0000-0000-000000000000/promise.pdf').status_code == 404


def test_promesa_en_pesos_usa_pesos_dominicanos(admin_user, constructora_on, tenant_schema, tenant):
    from apps.constructora.printouts import sale_queryset

    venta = _nueva_venta(admin_user, currency='DOP')
    pdf = render_promise(sale_queryset().get(pk=venta.pk), today=date(2026, 7, 1), user=admin_user, tenant=tenant)
    texto = _texto_pdf(pdf)
    assert 'PESOS DOMINICANOS CON 00/100' in texto and 'RD$ 133,894.00' in texto
    assert 'USD' not in texto


def _firmar(client, venta, valor):
    return client.post(f'{BASE}/sales/{venta.pk}/promise-signed/', {'date': valor}, format='json')


def test_promesa_firmada_registra_y_borra_la_fecha(auth_client, venta):
    r = _firmar(auth_client, venta, '2026-06-15')
    assert r.status_code == 200, r.json()
    assert r.json()['promise_signed_on'] == '2026-06-15'
    venta.refresh_from_db()
    assert venta.promise_signed_on == date(2026, 6, 15)
    assert AuditLog.objects.filter(
        model_name='Sale', object_id=str(venta.pk), changes__promise_signed_on__new='2026-06-15').count() == 1
    assert _firmar(auth_client, venta, '2026-06-01').status_code == 200  # el mismo día de la separación vale

    r = _firmar(auth_client, venta, None)
    assert r.status_code == 200 and r.json()['promise_signed_on'] is None
    venta.refresh_from_db()
    assert venta.promise_signed_on is None


def test_promesa_firmada_rechaza_fecha_futura_anterior_o_ausente(auth_client, venta):
    manana = (timezone.localdate() + timedelta(days=1)).isoformat()
    r = _firmar(auth_client, venta, manana)
    assert r.status_code == 400 and 'futura' in r.json()['detail']
    r = _firmar(auth_client, venta, '2026-05-31')
    assert r.status_code == 400 and 'separación' in r.json()['detail']
    assert auth_client.post(f'{BASE}/sales/{venta.pk}/promise-signed/', {}, format='json').status_code == 400
    assert _firmar(auth_client, venta, 'no-es-fecha').status_code == 400
    venta.refresh_from_db()
    assert venta.promise_signed_on is None


def test_promesa_firmada_en_venta_cancelada_da_400(auth_client, admin_user, venta):
    cancel_sale(venta, reason='Prueba', user=admin_user)
    r = _firmar(auth_client, venta, '2026-06-15')
    assert r.status_code == 400 and 'cancelada' in r.json()['detail']


# ---------------------------------------------------------------------------
# Cancelar con código (cancel_requires_totp)
# ---------------------------------------------------------------------------


def _cancelar(client, venta, **cuerpo):
    return client.post(f'{BASE}/sales/{venta.pk}/cancel/', cuerpo, format='json')


def test_con_el_interruptor_apagado_cancela_como_antes(auth_client, venta):
    assert ConstructoraSettings.objects.count() == 0 or not ConstructoraSettings.objects.get().cancel_requires_totp
    r = _cancelar(auth_client, venta, reason='Se arrepintió')
    assert r.status_code == 200 and r.json()['sale']['status'] == 'cancelada'
    log = AuditLog.objects.get(model_name='Sale', object_id=str(venta.pk), extra_data__reason='Se arrepintió')
    assert 'authorized_by' not in log.extra_data


def test_cancelar_con_totp_exige_autorizador_y_codigo(auth_client, venta, autorizador, reloj):
    _ajustes(cancel_requires_totp=True)
    r = _cancelar(auth_client, venta, reason='Se arrepintió')
    assert r.status_code == 400
    assert 'authorizer_id' in r.json()
    r = _cancelar(auth_client, venta, reason='Se arrepintió', authorizer_id=autorizador.pk)
    assert r.status_code == 400 and 'code' in r.json()
    assert Sale.objects.get(pk=venta.pk).status == 'separada'
    assert cache.get(f'revert_auth_fail:{autorizador.pk}') is None  # ni cuenta intento


def test_motivo_y_estado_se_validan_antes_de_gastar_el_codigo(auth_client, admin_user, venta, autorizador, reloj):
    _ajustes(cancel_requires_totp=True)
    r = _cancelar(auth_client, venta, reason='  ', authorizer_id=autorizador.pk, code=_malo(autorizador, reloj))
    assert r.status_code == 400 and 'motivo' in r.json()['detail']
    assert cache.get(f'revert_auth_fail:{autorizador.pk}') is None

    Sale.objects.filter(pk=venta.pk).update(status='entregada')
    r = _cancelar(auth_client, venta, reason='x', authorizer_id=autorizador.pk, code=_malo(autorizador, reloj))
    assert r.status_code == 400 and 'entregada' in r.json()['detail']
    assert cache.get(f'revert_auth_fail:{autorizador.pk}') is None
    assert not AuditLog.objects.filter(extra_data__event='sale_cancel_auth_failed').exists()


def test_codigo_malo_cuenta_intento_y_la_venta_no_cambia(auth_client, venta, autorizador, reloj):
    _ajustes(cancel_requires_totp=True)
    for quedan in (2, 1, 0):
        r = _cancelar(auth_client, venta, reason='x', authorizer_id=autorizador.pk, code=_malo(autorizador, reloj))
        assert r.status_code == 400
        assert r.json() == {'code': [f'Código incorrecto. Quedan {quedan} intentos.']}
    r = _cancelar(auth_client, venta, reason='x', authorizer_id=autorizador.pk, code=_codigo(autorizador, reloj))
    assert r.status_code == 429  # bloqueado aun con el código bueno
    venta.refresh_from_db()
    assert venta.status == 'separada' and venta.cancel_reason == ''
    assert Unit.objects.get(pk=venta.unit_id).status == 'bloqueada'
    fallos = AuditLog.objects.filter(extra_data__event='sale_cancel_auth_failed', object_id=str(venta.pk))
    assert fallos.count() == 3
    for log in fallos:
        assert log.extra_data['authorizer_id'] == autorizador.pk
        assert _codigo(autorizador, reloj) not in str(log.extra_data)


def test_codigo_bueno_cancela_y_audita_al_autorizador(auth_client, venta, autorizador, reloj):
    _ajustes(cancel_requires_totp=True)
    r = _cancelar(auth_client, venta, reason='Se arrepintió', authorizer_id=autorizador.pk,
                  code=_codigo(autorizador, reloj))
    assert r.status_code == 200, r.json()
    assert r.json()['sale']['status'] == 'cancelada'
    venta.refresh_from_db()
    assert venta.status == 'cancelada' and venta.cancelled_by == auth_client.user
    log = AuditLog.objects.get(model_name='Sale', object_id=str(venta.pk), extra_data__reason='Se arrepintió')
    assert log.extra_data['authorized_by'] == {'id': autorizador.pk, 'name': autorizador.get_full_name()}
    assert Unit.objects.get(pk=venta.unit_id).status == 'disponible'


# ---------------------------------------------------------------------------
# Reacomodo sin motivo (replan_requires_reason)
# ---------------------------------------------------------------------------


def _reacomodo(client, venta, **extra):
    return client.post(
        f'{BASE}/sales/{venta.pk}/plan/', {'tramos': [{'count': 3, 'amount': '300.00'}, {'count': 37}], **extra},
        format='json',
    )


def test_el_reacomodo_pide_motivo_por_defecto(auth_client, venta):
    r = _reacomodo(auth_client, venta)
    assert r.status_code == 400 and r.json() == {'reason': ['Indica el motivo del reacomodo.']}
    assert not PlanRevision.objects.exists()


def test_reacomodo_sin_motivo_si_el_interruptor_esta_apagado(auth_client, venta):
    _ajustes(replan_requires_reason=False)
    r = _reacomodo(auth_client, venta, reason='   ', confirm_warnings=True)
    assert r.status_code == 201, r.json()
    assert r.json()['revision']['reason'] == 'Sin motivo'
    assert PlanRevision.objects.get().reason == 'Sin motivo'


def test_reacomodo_con_motivo_lo_guarda_aunque_no_se_exija(auth_client, venta):
    _ajustes(replan_requires_reason=False)
    r = _reacomodo(auth_client, venta, reason='Pidió más plazo', confirm_warnings=True)
    assert r.status_code == 201, r.json()
    assert PlanRevision.objects.get().reason == 'Pidió más plazo'


# ---------------------------------------------------------------------------
# Ajustes
# ---------------------------------------------------------------------------


def test_los_ajustes_exponen_y_guardan_los_campos_nuevos(auth_client, constructora_on):
    r = auth_client.get(f'{BASE}/settings/')
    assert r.status_code == 200
    assert r.json()['promise_clauses'] == ''
    assert r.json()['cancel_requires_totp'] is False
    assert r.json()['replan_requires_reason'] is True

    r = auth_client.patch(f'{BASE}/settings/', {
        'promise_clauses': 'Primera.\n\nSegunda.', 'cancel_requires_totp': True, 'replan_requires_reason': False,
    }, format='json')
    assert r.status_code == 200, r.json()
    assert r.json()['promise_clauses'] == 'Primera.\n\nSegunda.'
    assert r.json()['cancel_requires_totp'] is True and r.json()['replan_requires_reason'] is False
    obj = ConstructoraSettings.objects.get()
    assert (obj.promise_clauses, obj.cancel_requires_totp, obj.replan_requires_reason) == (
        'Primera.\n\nSegunda.', True, False)
    assert AuditLog.objects.filter(action='config_change', changes__cancel_requires_totp__new=True).exists()


def test_las_clausulas_no_pasan_de_20000_caracteres(auth_client, constructora_on):
    r = auth_client.patch(f'{BASE}/settings/', {'promise_clauses': 'x' * 20_001}, format='json')
    assert r.status_code == 400 and 'promise_clauses' in r.json()
    r = auth_client.patch(f'{BASE}/settings/', {'promise_clauses': 'x' * 20_000}, format='json')
    assert r.status_code == 200


def test_el_modulo_apagado_da_404_en_las_rutas_nuevas(auth_client, tenant_modules):
    tenant_modules([])
    for metodo, ruta in (
        ('get', f'{BASE}/sale-drafts/'),
        ('get', f'{BASE}/sales/00000000-0000-0000-0000-000000000000/promise.pdf'),
        ('patch', f'{BASE}/sales/00000000-0000-0000-0000-000000000000/co-buyer/'),
        ('post', f'{BASE}/sales/00000000-0000-0000-0000-000000000000/promise-signed/'),
    ):
        assert getattr(auth_client, metodo)(ruta).status_code == 404, ruta


# ---------------------------------------------------------------------------
# «Ver ejemplo» de la promesa (settings/promise-preview/)
# ---------------------------------------------------------------------------

PREVIEW = f'{BASE}/settings/promise-preview/'


def test_ejemplo_de_promesa_es_un_pdf_marcado_con_datos_ficticios(auth_client, constructora_on):
    r = auth_client.post(PREVIEW, {}, format='json')
    assert r.status_code == 200
    assert r['Content-Type'] == 'application/pdf'
    assert r['Cache-Control'] == 'private, no-store'
    assert r.content.startswith(b'%PDF')
    texto = _texto_pdf(r.content)
    assert 'EJEMPLO' in texto and 'SIN VALOR' in texto
    assert 'COMPRADOR DE EJEMPLO' in texto
    assert 'MODELO' in texto  # sin cláusulas, las modelo


def test_ejemplo_usa_las_clausulas_del_editor_y_no_guarda_nada(auth_client, constructora_on):
    ventas, ajustes = Sale.objects.count(), ConstructoraSettings.objects.filter(singleton=1).first()
    r = auth_client.post(PREVIEW, {'promise_clauses': 'PRIMERA: texto de prueba.'}, format='json')
    assert r.status_code == 200
    texto = _texto_pdf(r.content)
    assert 'PRIMERA: texto de prueba.' in texto and 'MODELO' not in texto
    assert Sale.objects.count() == ventas
    after = ConstructoraSettings.objects.filter(singleton=1).first()
    assert (after.promise_clauses if after else '') == (ajustes.promise_clauses if ajustes else '')


def test_ejemplo_con_clausulas_demasiado_largas_da_400(auth_client, constructora_on):
    r = auth_client.post(PREVIEW, {'promise_clauses': 'x' * 20001}, format='json')
    assert r.status_code == 400 and 'promise_clauses' in r.json()


def test_ejemplo_sin_permiso_de_configuracion_da_403(api_client, user_factory, constructora_on):
    api_client.force_authenticate(user=user_factory(role='viewer'))
    assert api_client.post(PREVIEW, {}, format='json').status_code == 403


def test_ejemplo_con_el_modulo_apagado_da_404(auth_client):
    assert auth_client.post(PREVIEW, {}, format='json').status_code == 404
