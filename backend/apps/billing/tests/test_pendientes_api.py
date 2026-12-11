"""Tarea 6: pendientes, reemisión y conciliación de los e-CF por cobro (API y servicios)."""
from datetime import datetime, timedelta, timezone as dt_tz
from decimal import Decimal
from unittest import mock

import pytest
from django.utils import timezone
from moneyed import Money

from apps.billing import tasks
from apps.billing.models import Invoice
from freezegun import freeze_time

from apps.billing.services.cobro_ecf import (
    ReemisionNoAplica, anular_comprobante_de_cobro, encolar_comprobante_de_cobro, reemitir,
)
from apps.billing.services.cola_ecf import INTENTOS_AVISO, emitir_pendiente
from apps.billing.services.conciliacion import cobros_sin_comprobante
from apps.loans.models import LoanPayment
from tests.authz_helpers import cambiar_rol

from .test_cola_ecf import T0, _error, _ok, encolada, nx  # noqa: F401  (fixtures)
from .test_nexconnect_invoice_flow import call

pytestmark = pytest.mark.django_db
D = Decimal
BASE = '/api/billing/invoices/'


def _ids(filas):
    return {f['id'] for f in filas}


def _rechazada(invoice, error='613: RNC inválido'):
    Invoice.objects.filter(pk=invoice.pk).update(status='rejected', last_error=error, emit_attempts=1,
                                                 next_attempt_at=None)
    invoice.refresh_from_db()
    return invoice


# --- conciliación (servicio) ---------------------------------------------------------------------

def test_conciliacion_vacia_con_todo_facturado(ecf_activo, cobro):
    encolar_comprobante_de_cobro(cobro)

    assert list(cobros_sin_comprobante(ecf_activo)) == []


def test_conciliacion_detecta_cobro_sin_comprobante(ecf_activo, cobro):
    invoice = encolar_comprobante_de_cobro(cobro)
    invoice.delete()

    assert list(cobros_sin_comprobante(ecf_activo)) == [cobro]


def test_conciliacion_un_comprobante_cancelado_no_cuenta_como_vivo(ecf_activo, cobro):
    Invoice.objects.filter(pk=encolar_comprobante_de_cobro(cobro).pk).update(status='cancelled')

    assert list(cobros_sin_comprobante(ecf_activo)) == [cobro]


def test_conciliacion_ignora_revertidos_capital_puro_y_previos_a_activacion(
        ecf_activo, cobro_factory, cobro_con_lineas):
    revertido = cobro_factory(status='reversed')
    capital_puro = cobro_con_lineas('5000.00', '0.00', '0.00')
    previo = cobro_factory()
    LoanPayment.objects.filter(pk=previo.pk).update(updated_at=ecf_activo.ecf_auto_desde - timedelta(days=1))
    valido = cobro_factory()
    solo_mora = cobro_con_lineas('0.00', '0.00', '75.00')

    assert set(cobros_sin_comprobante(ecf_activo)) == {valido, solo_mora}
    assert not {revertido, capital_puro, previo} & set(cobros_sin_comprobante(ecf_activo))


def test_conciliacion_vacia_con_la_emision_apagada(ecf_activo, cobro):
    ecf_activo.ecf_auto_emision = False

    assert list(cobros_sin_comprobante(ecf_activo)) == []


def test_conciliacion_incluye_cobro_en_usd_con_motivo(ecf_activo, auth_client, cobro_con_lineas):
    usd = cobro_con_lineas('1000.00', '120.00', '0.00', currency='USD')

    assert list(cobros_sin_comprobante(ecf_activo)) == [usd]
    fila = auth_client.get(f'{BASE}pendientes/').json()['sin_comprobante'][0]
    assert fila['id'] == str(usd.id) and fila['motivo'] == 'otra_moneda'
    assert fila['moneda'] == 'USD' and D(fila['facturable']) == D('120.00')


def test_conciliacion_cobro_con_fecha_previa_a_la_activacion_no_sale_aunque_se_guarde_despues(
        ecf_activo, cobro_factory):
    from apps.tenants.timezones import tenant_zone

    desde_local = ecf_activo.ecf_auto_desde.astimezone(tenant_zone(ecf_activo)).date()
    viejo = cobro_factory(payment_date=desde_local - timedelta(days=2))
    viejo.notes = 'tocado después de la activación'
    viejo.save()  # `updated_at` (auto_now) queda posterior a la activación
    assert viejo.updated_at >= ecf_activo.ecf_auto_desde
    del_dia = cobro_factory(payment_date=desde_local)

    assert list(cobros_sin_comprobante(ecf_activo)) == [del_dia]


def _factura_a_mano(client, pago, **extra):
    cuerpo = {
        'ecf_type': '32', 'customer': str(pago.loan.customer_id), 'loan': str(pago.loan_id), 'payment': str(pago.id),
        'issue_date': str(timezone.localdate()), 'payment_method': '01',
        'items': [{'line_number': 1, 'description': 'Intereses (USD) a mano', 'quantity': '1',
                   'unit_price': '120.00', 'unit_price_currency': 'DOP', 'itbis_rate': '0'}],
    }
    cuerpo.update(extra)
    return client.post(BASE, cuerpo, format='json')


def test_cobro_en_usd_sale_de_la_lista_al_enlazarle_una_factura_a_mano(ecf_activo, auth_client, cobro_con_lineas):
    usd = cobro_con_lineas('1000.00', '120.00', '0.00', currency='USD')
    assert auth_client.get(f'{BASE}pendientes/contador/').json() == {'total': 1}

    respuesta = _factura_a_mano(auth_client, usd)

    assert respuesta.status_code == 201, respuesta.content
    factura = Invoice.objects.get(payment=usd)
    assert factura.origin == 'manual'
    # I7: un borrador no cubre el cobro; sale de la lista cuando la factura se emite.
    assert auth_client.get(f'{BASE}pendientes/contador/').json() == {'total': 1}
    Invoice.objects.filter(pk=factura.pk).update(status='submitted')
    data = auth_client.get(f'{BASE}pendientes/').json()
    assert data['sin_comprobante'] == [] and data['total'] == 0
    assert auth_client.get(f'{BASE}pendientes/contador/').json() == {'total': 0}
    # Anulada la factura a mano, el cobro vuelve a la lista.
    Invoice.objects.filter(pk=factura.pk).update(status='cancelled')
    assert auth_client.get(f'{BASE}pendientes/contador/').json() == {'total': 1}


def test_factura_a_mano_con_cobro_de_otro_prestamo_da_400(ecf_activo, auth_client, cobro, cobro_factory, loan_factory):
    ajeno = cobro_factory(loan=loan_factory())

    respuesta = _factura_a_mano(auth_client, ajeno, loan=str(cobro.loan_id), customer=str(cobro.loan.customer_id))

    assert respuesta.status_code == 400 and 'payment' in respuesta.json()
    assert not Invoice.objects.filter(payment=ajeno).exists()


def test_otro_schema_no_ve_pendientes_ajenos(ecf_activo, cobro, cobro_factory, tenant_schema, public_tenant):
    """Con la emisión ACTIVA en el objeto tenant, lo que aparece depende del schema de la conexión."""
    from django.db import connection

    from apps.billing import views

    con_problema = _rechazada(encolar_comprobante_de_cobro(cobro, ecf_activo))
    sin_comprobante = cobro_factory()
    assert list(cobros_sin_comprobante(ecf_activo)) == [sin_comprobante]
    assert ecf_activo.ecf_auto_emision is True

    connection.set_schema_to_public()
    try:
        assert list(cobros_sin_comprobante(ecf_activo)) == []
        with mock.patch.object(views, 'current_tenant', return_value=ecf_activo):
            respuesta = call(views.InvoiceViewSet, {'get': 'pendientes'}, method='get')
        assert respuesta.status_code == 200
        assert respuesta.data == {'por_emitir': [], 'con_problemas': [], 'sin_comprobante': [], 'total': 0}
    finally:
        connection.set_tenant(tenant_schema)
    assert con_problema.status == 'rejected' and Invoice.objects.filter(pk=con_problema.pk).exists()


# --- pendientes (API) ----------------------------------------------------------------------------

def test_pendientes_separa_por_emitir_de_con_problemas(ecf_activo, auth_client, cobro_factory):
    ecf_activo.ecf_modo_emision = 'cierre_dia'  # nadie se envía solo durante la prueba
    por_emitir = encolar_comprobante_de_cobro(cobro_factory(), ecf_activo)
    con_intentos = encolar_comprobante_de_cobro(cobro_factory(), ecf_activo)
    Invoice.objects.filter(pk=con_intentos.pk).update(emit_attempts=INTENTOS_AVISO, last_error='fallo')
    rechazado = _rechazada(encolar_comprobante_de_cobro(cobro_factory(), ecf_activo))
    sin_comprobante = cobro_factory()

    data = auth_client.get(f'{BASE}pendientes/').json()

    assert _ids(data['por_emitir']) == {str(por_emitir.id)}
    assert _ids(data['con_problemas']) == {str(con_intentos.id), str(rechazado.id)}
    assert _ids(data['sin_comprobante']) == {str(sin_comprobante.id)}
    assert data['total'] == 3
    fila = next(f for f in data['con_problemas'] if f['id'] == str(rechazado.id))
    assert fila['status'] == 'rejected' and fila['last_error'] == '613: RNC inválido'
    assert fila['origin'] == 'cobro' and fila['ecf_type'] in ('31', '32') and D(fila['total']) == D('100.00')
    pago = rechazado.payment
    assert fila['payment'] == {'id': str(pago.id), 'payment_number': pago.payment_number}
    assert fila['loan'] == {'id': str(pago.loan.id), 'numero': pago.loan.loan_number}
    assert fila['customer'] == {'id': str(pago.loan.customer.id), 'nombre': pago.loan.customer.get_full_name()}
    assert {'encf_number', 'emit_attempts', 'next_attempt_at'} <= set(fila)


def test_pendientes_no_cuenta_los_aceptados_ni_los_rechazados_manuales(ecf_activo, auth_client, invoice_factory, cobro):
    aceptado = encolar_comprobante_de_cobro(cobro)
    Invoice.objects.filter(pk=aceptado.pk).update(status='accepted')
    manual = invoice_factory(status='rejected')  # origin 'manual'

    data = auth_client.get(f'{BASE}pendientes/').json()

    assert data == {'por_emitir': [], 'con_problemas': [], 'sin_comprobante': [], 'total': 0}
    assert manual.origin == 'manual'


def test_contador_suma_problemas_y_sin_comprobante(ecf_activo, auth_client, cobro_factory):
    ecf_activo.ecf_modo_emision = 'cierre_dia'
    encolar_comprobante_de_cobro(cobro_factory(), ecf_activo)  # por emitir: no cuenta
    _rechazada(encolar_comprobante_de_cobro(cobro_factory(), ecf_activo))
    cobro_factory()
    cobro_factory()

    assert auth_client.get(f'{BASE}pendientes/contador/').json() == {'total': 3}


def test_sin_permiso_de_facturacion_da_403(ecf_activo, api_client, user_factory, tenant_schema):
    cambiar_rol(tenant_schema, 'viewer', quitar=['billing.view'])
    api_client.force_authenticate(user=user_factory(role='viewer'))

    for url in (f'{BASE}pendientes/', f'{BASE}pendientes/contador/'):
        respuesta = api_client.get(url)
        assert respuesta.status_code == 403 and respuesta.json()['required_permission'] == 'billing.view'
    assert api_client.post(f'{BASE}generar-de-cobro/', {}, format='json').status_code == 403


def test_apagar_emision_conserva_historial(ecf_activo, auth_client, cobro):
    invoice = _rechazada(encolar_comprobante_de_cobro(cobro))
    ecf_activo.ecf_auto_emision = False
    ecf_activo.save(update_fields=['ecf_auto_emision'])

    listado = auth_client.get(BASE, {'origin': 'cobro'}).json()
    filas = listado['results'] if isinstance(listado, dict) else listado
    assert _ids(filas) == {str(invoice.id)}
    pendientes = auth_client.get(f'{BASE}pendientes/').json()
    assert _ids(pendientes['con_problemas']) == {str(invoice.id)} and pendientes['sin_comprobante'] == []


def test_filtros_status_ecf_type_y_loan_del_listado(ecf_activo, auth_client, cobro_factory, cobro):
    a = encolar_comprobante_de_cobro(cobro)
    otro = encolar_comprobante_de_cobro(cobro_factory(loan=None))
    Invoice.objects.filter(pk=otro.pk).update(status='accepted', ecf_type='31', loan=None)

    def ids(**filtros):
        data = auth_client.get(BASE, filtros).json()
        return _ids(data['results'] if isinstance(data, dict) else data)

    assert ids(status='queued') == {str(a.id)}
    assert ids(status='accepted') == {str(otro.id)}
    assert ids(ecf_type='31') == {str(otro.id)}
    assert ids(loan=str(cobro.loan.id)) == {str(a.id)}


# --- reintentar ----------------------------------------------------------------------------------

def test_reintentar_adelanta_el_envio(ecf_activo, auth_client, cobro, django_capture_on_commit_callbacks):
    ecf_activo.ecf_modo_emision = 'cierre_dia'
    invoice = encolar_comprobante_de_cobro(cobro, ecf_activo)
    futuro = timezone.now() + timedelta(hours=6)
    Invoice.objects.filter(pk=invoice.pk).update(next_attempt_at=futuro, emit_attempts=2)

    with mock.patch.object(tasks.emit_queued_invoice, 'apply_async') as delay, \
            django_capture_on_commit_callbacks(execute=True):
        respuesta = auth_client.post(f'{BASE}{invoice.id}/reintentar/', {}, format='json')

    assert respuesta.status_code == 200, respuesta.content
    invoice.refresh_from_db()
    assert invoice.next_attempt_at <= timezone.now() and invoice.emit_attempts == 2
    delay.assert_called_once_with(args=(ecf_activo.schema_name, str(invoice.id)), retry=False)


def test_reintentar_solo_si_esta_en_cola(ecf_activo, auth_client, cobro):
    invoice = _rechazada(encolar_comprobante_de_cobro(cobro))

    respuesta = auth_client.post(f'{BASE}{invoice.id}/reintentar/', {}, format='json')

    assert respuesta.status_code == 400
    invoice.refresh_from_db()
    assert invoice.status == 'rejected'


def test_reintentar_toma_el_candado_de_la_cola(ecf_activo, auth_client, cobro):
    from apps.billing import views

    invoice = encolar_comprobante_de_cobro(cobro)
    with mock.patch.object(views, 'bloquear_factura', wraps=views.bloquear_factura) as candado:
        assert auth_client.post(f'{BASE}{invoice.id}/reintentar/', {}, format='json').status_code == 200
    candado.assert_called_once()


# --- reemitir ------------------------------------------------------------------------------------

def test_reemitir_cancela_el_rechazado_y_encola_nuevo(ecf_activo, auth_client, cobro):
    rechazado = _rechazada(encolar_comprobante_de_cobro(cobro))
    cliente = cobro.loan.customer
    cliente.id_type, cliente.id_number = 'cedula', '001-1234567-8'
    cliente.save()

    respuesta = auth_client.post(f'{BASE}{rechazado.id}/reemitir/', {}, format='json')

    assert respuesta.status_code == 201, respuesta.content
    rechazado.refresh_from_db()
    nuevo = Invoice.objects.get(pk=respuesta.json()['id'])
    assert rechazado.status == 'cancelled' and nuevo.pk != rechazado.pk
    assert nuevo.status == 'queued' and nuevo.origin == 'cobro' and nuevo.payment == cobro
    assert nuevo.comprador_rnc == '00112345678' and nuevo.emit_attempts == 0
    assert nuevo.next_attempt_at <= timezone.now()
    assert nuevo.total == rechazado.total


def test_reemitir_un_aceptado_da_400(ecf_activo, auth_client, cobro):
    invoice = encolar_comprobante_de_cobro(cobro)
    Invoice.objects.filter(pk=invoice.pk).update(status='accepted')

    respuesta = auth_client.post(f'{BASE}{invoice.id}/reemitir/', {}, format='json')

    assert respuesta.status_code == 400
    invoice.refresh_from_db()
    assert invoice.status == 'accepted' and Invoice.objects.count() == 1


def test_reemitir_sin_emision_activa_no_cancela_el_rechazado(ecf_activo, cobro):
    rechazado = _rechazada(encolar_comprobante_de_cobro(cobro))
    ecf_activo.ecf_auto_emision = False

    with pytest.raises(ReemisionNoAplica):
        reemitir(rechazado, ecf_activo)

    rechazado.refresh_from_db()
    assert rechazado.status == 'rejected' and Invoice.objects.count() == 1


def test_pasaporte_sobre_250k_rechazado_y_reemitible(nx, auth_client, cobro_factory):  # noqa: F811
    cliente_pago = cobro_factory(
        amount=Money(D('300000.00'), 'DOP'), principal_paid=Money(D('0.00'), 'DOP'),
        interest_paid=Money(D('300000.00'), 'DOP'),
    )
    cliente = cliente_pago.loan.customer
    cliente.id_type, cliente.id_number = 'passport', 'XK1234567'
    cliente.save()
    with mock.patch('apps.billing.tasks.emit_queued_invoice.apply_async'):
        invoice = encolar_comprobante_de_cobro(cliente_pago, nx.tenant)
    assert invoice.comprador_rnc == ''
    nx.responder(_error(400, 'Se exige RNC o cédula desde RD$250,000'), _ok())

    assert emitir_pendiente(invoice.id, nx.tenant) == 'rechazado'
    invoice.refresh_from_db()
    assert invoice.status == 'rejected' and 'RD$250,000' in invoice.last_error

    cliente.id_type, cliente.id_number = 'cedula', '001-7654321-0'
    cliente.save()
    respuesta = auth_client.post(f'{BASE}{invoice.id}/reemitir/', {}, format='json')

    assert respuesta.status_code == 201, respuesta.content
    nuevo = Invoice.objects.get(pk=respuesta.json()['id'])
    assert nuevo.status == 'queued' and nuevo.comprador_rnc == '00176543210' and nuevo.ecf_type == '32'
    assert nuevo.pk != invoice.pk


# --- generar-de-cobro ----------------------------------------------------------------------------

def test_generar_de_cobro_crea_el_que_faltaba(ecf_activo, auth_client, cobro):
    LoanPayment.objects.filter(pk=cobro.pk).update(updated_at=ecf_activo.ecf_auto_desde - timedelta(days=3))
    ecf_activo.ecf_auto_desde = timezone.now() + timedelta(days=1)  # el cobro es anterior a la activación
    ecf_activo.save(update_fields=['ecf_auto_desde'])
    assert encolar_comprobante_de_cobro(cobro, ecf_activo) is None

    respuesta = auth_client.post(f'{BASE}generar-de-cobro/', {'payment': str(cobro.id)}, format='json')

    assert respuesta.status_code == 201, respuesta.content
    invoice = Invoice.objects.get(payment=cobro)
    assert invoice.origin == 'cobro' and invoice.status == 'queued' and respuesta.json()['id'] == str(invoice.id)
    # Idempotente: pedirlo otra vez devuelve el mismo.
    otra = auth_client.post(f'{BASE}generar-de-cobro/', {'payment': str(cobro.id)}, format='json')
    assert otra.status_code == 200 and otra.json()['id'] == str(invoice.id)
    assert Invoice.objects.count() == 1


def test_generar_de_cobro_en_usd_da_400_con_motivo(ecf_activo, auth_client, cobro_con_lineas):
    usd = cobro_con_lineas('1000.00', '120.00', '0.00', currency='USD')

    respuesta = auth_client.post(f'{BASE}generar-de-cobro/', {'payment': str(usd.id)}, format='json')

    assert respuesta.status_code == 400
    assert respuesta.json()['code'] == 'otra_moneda' and 'otra moneda' in respuesta.json()['error']
    assert Invoice.objects.count() == 0


@pytest.mark.parametrize('caso, codigo', [('capital', 'sin_interes_ni_mora'), ('apagada', 'emision_apagada')])
def test_generar_de_cobro_otros_motivos_de_400(ecf_activo, auth_client, cobro_con_lineas, caso, codigo):
    pago = cobro_con_lineas('500.00', '0.00', '0.00' if caso == 'capital' else '40.00')
    if caso == 'apagada':
        ecf_activo.ecf_auto_emision = False
        ecf_activo.save(update_fields=['ecf_auto_emision'])

    respuesta = auth_client.post(f'{BASE}generar-de-cobro/', {'payment': str(pago.id)}, format='json')

    assert respuesta.status_code == 400 and respuesta.json()['code'] == codigo


def test_generar_de_cobro_con_cobro_inexistente_da_404(ecf_activo, auth_client):
    for valor in ('00000000-0000-0000-0000-000000000000', 'no-es-uuid', None):
        respuesta = auth_client.post(f'{BASE}generar-de-cobro/', {'payment': valor}, format='json')
        assert respuesta.status_code == 404


# --- ronda 1: carreras de generar-de-cobro, permisos y reverso rechazado --------------------------

def test_generar_de_cobro_si_encolar_devuelve_none_da_400_con_motivo(ecf_activo, auth_client, cobro):
    from apps.billing import views

    with mock.patch.object(views, 'encolar_comprobante_de_cobro', return_value=None):
        respuesta = auth_client.post(f'{BASE}generar-de-cobro/', {'payment': str(cobro.id)}, format='json')

    assert respuesta.status_code == 400 and respuesta.json()['code'] == 'no_genera'


def test_generar_de_cobro_carrera_devuelve_el_comprobante_vivo_con_200(ecf_activo, auth_client, cobro):
    from django.db import IntegrityError

    from apps.billing import views

    encolar_comprobante_de_cobro(cobro, ecf_activo)  # la otra petición (ya confirmada) lo creó primero

    with mock.patch.object(views, 'encolar_comprobante_de_cobro',
                           side_effect=IntegrityError('billing_un_comprobante_vivo_por_cobro')):
        respuesta = auth_client.post(f'{BASE}generar-de-cobro/', {'payment': str(cobro.id)}, format='json')

    assert respuesta.status_code == 200, respuesta.content
    assert respuesta.json()['id'] == str(Invoice.objects.get(payment=cobro, origin='cobro').id)


@pytest.mark.parametrize('accion', ['reintentar', 'reemitir', 'cancelar'])
def test_reintentar_y_reemitir_sin_billing_submit_dan_403(
        ecf_activo, api_client, user_factory, tenant_schema, cobro, accion):
    invoice = encolar_comprobante_de_cobro(cobro)
    cambiar_rol(tenant_schema, 'accountant', quitar=['billing.submit'])
    api_client.force_authenticate(user=user_factory(role='accountant'))

    respuesta = api_client.post(f'{BASE}{invoice.id}/{accion}/', {}, format='json')

    assert respuesta.status_code == 403 and respuesta.json()['required_permission'] == 'billing.submit'
    invoice.refresh_from_db()
    assert invoice.status == 'queued'


def _reverso_rechazado(nx, cobro):
    """Original aceptado, su reverso encolado y luego rechazado por la DGII."""
    from .test_cobro_ecf_reverso import _enviar_original

    with freeze_time(T0):
        original = _enviar_original(encolar_comprobante_de_cobro(cobro, nx.tenant))
        nota = anular_comprobante_de_cobro(cobro, 'Pago duplicado', nx.tenant)
    assert nota.origin == 'reverso' and nota.status == 'queued'
    Invoice.objects.filter(pk=nota.pk).update(status='rejected', last_error='613: nota inválida', next_attempt_at=None)
    return original, Invoice.objects.get(pk=nota.pk)


def _notas_vivas(original):
    return Invoice.objects.filter(reference_invoice=original, ecf_type='34').exclude(status__in=('cancelled', 'rejected'))


def test_reemitir_un_reverso_rechazado_encola_otra_nota_del_mismo_original(nx, auth_client, cobro):
    original, rechazada = _reverso_rechazado(nx, cobro)
    assert rechazada in Invoice.objects.filter(status='rejected')
    en_problemas = auth_client.get(f'{BASE}pendientes/').json()['con_problemas']
    assert _ids(en_problemas) == {str(rechazada.id)}

    respuesta = auth_client.post(f'{BASE}{rechazada.id}/reemitir/', {}, format='json')

    assert respuesta.status_code == 201, respuesta.content
    rechazada.refresh_from_db()
    nueva = Invoice.objects.get(pk=respuesta.json()['id'])
    assert rechazada.status == 'cancelled' and nueva.pk != rechazada.pk
    assert nueva.origin == 'reverso' and nueva.status == 'queued' and nueva.reference_invoice_id == original.pk
    assert nueva.ecf_type == '34' and nueva.emit_attempts == 0 and nueva.next_attempt_at <= timezone.now()
    assert nueva.notes.endswith('Pago duplicado')
    assert list(_notas_vivas(original)) == [nueva]
    assert auth_client.get(f'{BASE}pendientes/').json()['con_problemas'] == []


@pytest.mark.parametrize('estado', ['cancelled', 'rejected'])
def test_reemitir_un_reverso_con_el_original_ya_anulado_o_rechazado_lo_cancela(nx, auth_client, cobro, estado):
    """I6 (b): la nota ya no tiene objeto; se cancela y la fila sale de «con problemas» con un aviso."""
    original, rechazada = _reverso_rechazado(nx, cobro)
    Invoice.objects.filter(pk=original.pk).update(status=estado)

    respuesta = auth_client.post(f'{BASE}{rechazada.id}/reemitir/', {}, format='json')

    assert respuesta.status_code == 200, respuesta.content
    assert respuesta.json()['id'] == str(rechazada.id) and respuesta.json()['status'] == 'cancelled'
    assert respuesta.json()['message']
    rechazada.refresh_from_db()
    assert rechazada.status == 'cancelled' and not _notas_vivas(original).exists()
    assert str(rechazada.id) not in _ids(auth_client.get(f'{BASE}pendientes/').json()['con_problemas'])


def test_reemitir_un_cobro_revertido_cancela_el_rechazado(ecf_activo, auth_client, cobro):
    """I6 (a): el cobro se revirtió mientras su comprobante estaba en tránsito y luego fue rechazado."""
    rechazado = _rechazada(encolar_comprobante_de_cobro(cobro))
    LoanPayment.objects.filter(pk=cobro.pk).update(status='reversed')

    respuesta = auth_client.post(f'{BASE}{rechazado.id}/reemitir/', {}, format='json')

    assert respuesta.status_code == 200, respuesta.content
    assert 'revertido' in respuesta.json()['message']
    rechazado.refresh_from_db()
    assert rechazado.status == 'cancelled' and Invoice.objects.count() == 1


def test_reemitir_un_cobro_cubierto_por_factura_a_mano_cancela_el_rechazado(
    ecf_activo, auth_client, cobro, invoice_factory,
):
    """I6 (c): el cobro ya tiene su comprobante hecho a mano."""
    rechazado = _rechazada(encolar_comprobante_de_cobro(cobro))
    invoice_factory(payment=cobro, status='accepted', encf_number='E320000000099')

    respuesta = auth_client.post(f'{BASE}{rechazado.id}/reemitir/', {}, format='json')

    assert respuesta.status_code == 200, respuesta.content
    assert 'a mano' in respuesta.json()['message']
    rechazado.refresh_from_db()
    assert rechazado.status == 'cancelled'
    assert Invoice.objects.filter(payment=cobro, origin='cobro').exclude(status='cancelled').count() == 0


def test_reemitir_un_reverso_con_otra_nota_viva_da_400(nx, auth_client, cobro):
    from apps.billing.services.nexconnect.provider import NexConnectProvider

    original, rechazada = _reverso_rechazado(nx, cobro)
    otra = NexConnectProvider._build_cancellation_note(original, 'Anulación manual')

    respuesta = auth_client.post(f'{BASE}{rechazada.id}/reemitir/', {}, format='json')

    assert respuesta.status_code == 400
    rechazada.refresh_from_db()
    assert rechazada.status == 'rejected' and list(_notas_vivas(original)) == [otra]


# --- ronda 2: un solo comprobante vivo por cobro, venga de donde venga ----------------------------

def test_factura_a_mano_sobre_un_cobro_con_comprobante_vivo_da_400(ecf_activo, auth_client, cobro):
    automatico = encolar_comprobante_de_cobro(cobro, ecf_activo)

    respuesta = _factura_a_mano(auth_client, cobro)

    assert respuesta.status_code == 400 and 'payment' in respuesta.json()
    assert list(Invoice.objects.filter(payment=cobro)) == [automatico]
    # Con el automático anulado, sí se puede hacer a mano.
    Invoice.objects.filter(pk=automatico.pk).update(status='cancelled')
    assert _factura_a_mano(auth_client, cobro).status_code == 201


def test_factura_a_mano_sobre_un_cobro_ya_cubierto_por_otra_a_mano_da_400(ecf_activo, auth_client, cobro):
    assert _factura_a_mano(auth_client, cobro).status_code == 201
    assert _factura_a_mano(auth_client, cobro).status_code == 400


def test_generar_de_cobro_sobre_un_cobro_cubierto_a_mano_da_400_ya_facturado(ecf_activo, auth_client, cobro):
    assert _factura_a_mano(auth_client, cobro).status_code == 201

    respuesta = auth_client.post(f'{BASE}generar-de-cobro/', {'payment': str(cobro.id)}, format='json')

    assert respuesta.status_code == 400 and respuesta.json()['code'] == 'ya_facturado'
    assert Invoice.objects.filter(payment=cobro).count() == 1
    assert encolar_comprobante_de_cobro(cobro, ecf_activo) is None  # tampoco el encolado automático


def test_generar_de_cobro_con_comprobante_de_cobro_vivo_devuelve_ese_con_200(ecf_activo, auth_client, cobro):
    vivo = encolar_comprobante_de_cobro(cobro, ecf_activo)

    respuesta = auth_client.post(f'{BASE}generar-de-cobro/', {'payment': str(cobro.id)}, format='json')

    assert respuesta.status_code == 200 and respuesta.json()['id'] == str(vivo.id)


def test_reemitir_no_lo_bloquea_el_rechazado_que_reemplaza(ecf_activo, auth_client, cobro):
    rechazado = _rechazada(encolar_comprobante_de_cobro(cobro))

    assert auth_client.post(f'{BASE}{rechazado.id}/reemitir/', {}, format='json').status_code == 201


def test_payment_no_se_reasigna_al_editar_un_borrador(ecf_activo, auth_client, cobro, cobro_factory, invoice_factory):
    borrador = invoice_factory(payment=cobro, loan=cobro.loan)
    otro = cobro_factory()

    respuesta = auth_client.patch(f'{BASE}{borrador.id}/', {'payment': str(otro.id), 'notes': 'x'}, format='json')

    assert respuesta.status_code == 200, respuesta.content
    borrador.refresh_from_db()
    assert borrador.payment_id == cobro.id and borrador.notes == 'x'


def test_motivo_de_anulacion_con_dos_puntos_sobrevive_al_reemitir_el_reverso(nx, auth_client, cobro):
    from apps.billing.services.nexconnect.provider import NexConnectProvider

    from .test_cobro_ecf_reverso import _enviar_original

    with freeze_time(T0):
        original = _enviar_original(encolar_comprobante_de_cobro(cobro, nx.tenant))
        nota = anular_comprobante_de_cobro(cobro, 'Cliente dijo: pago duplicado', nx.tenant)
    Invoice.objects.filter(pk=nota.pk).update(status='rejected', next_attempt_at=None)
    assert NexConnectProvider.cancellation_reason(nota.notes) == 'Cliente dijo: pago duplicado'

    respuesta = auth_client.post(f'{BASE}{nota.id}/reemitir/', {}, format='json')

    assert respuesta.status_code == 201, respuesta.content
    nueva = Invoice.objects.get(pk=respuesta.json()['id'])
    assert NexConnectProvider.cancellation_reason(nueva.notes) == 'Cliente dijo: pago duplicado'
    assert nueva.reference_invoice_id == original.pk


@pytest.mark.parametrize('texto, motivo', [
    ('Anulación de E320000000011: Pago duplicado', 'Pago duplicado'),
    ('Anulación: Pago duplicado', 'Pago duplicado'),
    ('Anulación de E320000000011: a: b: c', 'a: b: c'),
    ('Otro texto', ''),
    ('', ''),
])
def test_cancellation_reason_es_el_inverso_de_cancellation_text(texto, motivo):
    from apps.billing.services.nexconnect.provider import NexConnectProvider

    assert NexConnectProvider.cancellation_reason(texto) == motivo


def test_reemitir_reverso_bloquea_primero_el_original_y_luego_la_nota(nx, cobro):
    from django.db import connection
    from django.test.utils import CaptureQueriesContext

    original, rechazada = _reverso_rechazado(nx, cobro)

    with CaptureQueriesContext(connection) as consultas:
        reemitir(rechazada, nx.tenant)

    bloqueos = [q['sql'] for q in consultas.captured_queries if 'FOR UPDATE' in q['sql']]
    assert str(original.pk) in bloqueos[0] and str(rechazada.pk) in bloqueos[1]


def test_listado_trae_el_cobro_de_cada_comprobante(ecf_activo, auth_client, cobro):
    invoice = encolar_comprobante_de_cobro(cobro)

    data = auth_client.get(BASE, {'loan': str(cobro.loan_id), 'origin': 'cobro'}).json()
    fila = (data['results'] if isinstance(data, dict) else data)[0]

    assert fila['id'] == str(invoice.id)
    assert fila['payment'] == str(cobro.id)
    assert fila['payment_number'] == cobro.payment_number


# --- I4: una cola que no avanza se ve ---------------------------------------------------------------

def test_en_cola_atrasado_mas_de_30_minutos_cuenta_como_problema(ecf_activo, auth_client, cobro_factory):
    ahora = timezone.now()
    al_dia = encolar_comprobante_de_cobro(cobro_factory(), ecf_activo)
    atascado = encolar_comprobante_de_cobro(cobro_factory(), ecf_activo)
    Invoice.objects.filter(pk=al_dia.pk).update(next_attempt_at=ahora - timedelta(minutes=10))
    Invoice.objects.filter(pk=atascado.pk).update(next_attempt_at=ahora - timedelta(minutes=31))

    data = auth_client.get(f'{BASE}pendientes/').json()

    assert _ids(data['por_emitir']) == {str(al_dia.id)}
    assert _ids(data['con_problemas']) == {str(atascado.id)}
    assert auth_client.get(f'{BASE}pendientes/contador/').json() == {'total': 1}


def test_nota_de_reverso_esperando_mas_de_24_horas_cuenta_como_problema(nx, auth_client, cobro_factory):  # noqa: F811
    from apps.billing.services.cobro_ecf import anular_comprobante_de_cobro

    vieja_pago, nueva_pago = cobro_factory(), cobro_factory()
    notas = []
    for pago in (vieja_pago, nueva_pago):
        original = encolar_comprobante_de_cobro(pago, nx.tenant)
        Invoice.objects.filter(pk=original.pk).update(emit_attempts=1, next_attempt_at=timezone.now())
        notas.append(anular_comprobante_de_cobro(pago, 'x', nx.tenant))
    Invoice.objects.filter(pk__in=[n.pk for n in notas]).update(
        next_attempt_at=timezone.now() + timedelta(minutes=5))
    Invoice.objects.filter(pk=notas[0].pk).update(created_at=timezone.now() - timedelta(hours=25))

    data = auth_client.get(f'{BASE}pendientes/').json()

    assert str(notas[0].id) in _ids(data['con_problemas'])
    assert str(notas[1].id) in _ids(data['por_emitir'])


@pytest.mark.parametrize('estado, cubre', [
    ('draft', False), ('generated', False), ('signed', True), ('submitted', True), ('accepted', True),
])
def test_factura_a_mano_cubre_el_cobro_solo_si_ya_se_emitio(ecf_activo, cobro, invoice_factory, estado, cubre):
    invoice_factory(payment=cobro, status=estado, origin='manual')

    assert (cobro not in cobros_sin_comprobante(ecf_activo)) is cubre


# --- cancelar un comprobante en cola -------------------------------------------------------------

def _con_intentos(invoice, n=3, error='NexConnect 409: el documento ya existe con otro contenido'):
    Invoice.objects.filter(pk=invoice.pk).update(emit_attempts=n, last_error=error, next_attempt_at=None)
    invoice.refresh_from_db()
    return invoice


def test_cancelar_sin_intentos_es_libre_y_el_cobro_vuelve_a_sin_comprobante(ecf_activo, auth_client, cobro):
    invoice = encolar_comprobante_de_cobro(cobro)

    respuesta = auth_client.post(f'{BASE}{invoice.id}/cancelar/', {}, format='json')

    assert respuesta.status_code == 200, respuesta.content
    assert respuesta.json()['status'] == 'cancelled'
    invoice.refresh_from_db()
    assert invoice.status == 'cancelled' and invoice.next_attempt_at is None
    assert invoice.last_error == 'Cancelado a mano.'
    pendientes = auth_client.get(f'{BASE}pendientes/').json()
    assert str(invoice.id) not in _ids(pendientes['por_emitir']) | _ids(pendientes['con_problemas'])
    assert _ids(pendientes['sin_comprobante']) == {str(cobro.id)}


@pytest.mark.parametrize('cuerpo', [{}, {'confirmar': True}, {'confirmar': True, 'motivo': '   '},
                                    {'motivo': 'ya existe'}, {'confirmar': 'true', 'motivo': 'ya existe'}])
def test_cancelar_con_intentos_exige_confirmar_y_motivo(ecf_activo, auth_client, cobro, cuerpo):
    invoice = _con_intentos(encolar_comprobante_de_cobro(cobro))

    respuesta = auth_client.post(f'{BASE}{invoice.id}/cancelar/', cuerpo, format='json')

    assert respuesta.status_code == 400 and respuesta.json()['code'] == 'requiere_confirmacion'
    invoice.refresh_from_db()
    assert invoice.status == 'queued' and invoice.last_error.startswith('NexConnect 409')


def test_cancelar_con_intentos_confirmado_guarda_el_motivo_y_el_ultimo_error(ecf_activo, auth_client, cobro):
    invoice = _con_intentos(encolar_comprobante_de_cobro(cobro))

    respuesta = auth_client.post(f'{BASE}{invoice.id}/cancelar/',
                                 {'confirmar': True, 'motivo': ' Verificado en NexFacturas: no existe '}, format='json')

    assert respuesta.status_code == 200, respuesta.content
    invoice.refresh_from_db()
    assert invoice.status == 'cancelled' and invoice.emit_attempts == 3
    assert invoice.last_error == ('Cancelado a mano: Verificado en NexFacturas: no existe. '
                                  'Último error: NexConnect 409: el documento ya existe con otro contenido')


def test_cancelar_atascado_permite_cambiar_de_proveedor(ecf_activo, auth_client, cobro):
    """El hallazgo que motivó la acción: una fila atascada ya no deja al tenant sin salida."""
    invoice = _con_intentos(encolar_comprobante_de_cobro(cobro))
    assert Invoice.objects.filter(status='queued').exists()

    auth_client.post(f'{BASE}{invoice.id}/cancelar/', {'confirmar': True, 'motivo': 'cambio de proveedor'},
                     format='json')

    assert not Invoice.objects.filter(status='queued').exists()


@pytest.mark.parametrize('estado', ['rejected', 'accepted', 'submitted', 'cancelled', 'draft'])
def test_cancelar_solo_si_esta_en_cola(ecf_activo, auth_client, cobro, estado):
    invoice = encolar_comprobante_de_cobro(cobro)
    Invoice.objects.filter(pk=invoice.pk).update(status=estado, next_attempt_at=None)

    respuesta = auth_client.post(f'{BASE}{invoice.id}/cancelar/', {'confirmar': True, 'motivo': 'x'}, format='json')

    assert respuesta.status_code == 400 and respuesta.json()['code'] == 'no_en_cola'
    invoice.refresh_from_db()
    assert invoice.status == estado


def test_cancelar_con_un_envio_en_curso_da_409_y_no_toca_la_fila(ecf_activo, auth_client, cobro):
    from .test_cobro_ecf_reverso import _original_bloqueado

    invoice = encolar_comprobante_de_cobro(cobro)

    with _original_bloqueado():
        respuesta = auth_client.post(f'{BASE}{invoice.id}/cancelar/', {}, format='json')

    assert respuesta.status_code == 409 and respuesta.json()['code'] == 'envio_en_curso'
    invoice.refresh_from_db()
    assert invoice.status == 'queued'


def test_cancelar_una_nota_de_reverso_siempre_pide_confirmacion(nx, auth_client, cobro):  # noqa: F811
    original = encolar_comprobante_de_cobro(cobro, nx.tenant)
    Invoice.objects.filter(pk=original.pk).update(status='accepted', encf_number='E320000000001',
                                                  next_attempt_at=None, emit_attempts=1)
    nota = anular_comprobante_de_cobro(cobro, 'Pago duplicado', nx.tenant)
    assert nota.origin == 'reverso' and nota.emit_attempts == 0

    sin_confirmar = auth_client.post(f'{BASE}{nota.id}/cancelar/', {}, format='json')
    confirmado = auth_client.post(f'{BASE}{nota.id}/cancelar/',
                                  {'confirmar': True, 'motivo': 'Se anula a mano'}, format='json')

    assert sin_confirmar.status_code == 400 and sin_confirmar.json()['code'] == 'requiere_confirmacion'
    assert confirmado.status_code == 200, confirmado.content
    nota.refresh_from_db()
    original.refresh_from_db()
    assert nota.status == 'cancelled' and original.status == 'accepted'  # el original no se toca


def test_cancelar_el_comprobante_cancela_su_nota_de_reverso_sin_enviar(nx, auth_client, cobro):  # noqa: F811
    original = _con_intentos(encolar_comprobante_de_cobro(cobro, nx.tenant))
    nota = anular_comprobante_de_cobro(cobro, 'Pago duplicado', nx.tenant)
    assert nota.pk != original.pk and nota.status == 'queued'

    respuesta = auth_client.post(f'{BASE}{original.id}/cancelar/',
                                 {'confirmar': True, 'motivo': 'No existe en NexConnect'}, format='json')

    assert respuesta.status_code == 200, respuesta.content
    nota.refresh_from_db()
    assert nota.status == 'cancelled'


# --- cobros sin comprobante con un borrador a mano -----------------------------------------------

def test_sin_comprobante_indica_el_borrador_a_mano_enlazado(ecf_activo, auth_client, cobro, invoice_factory):
    sin_borrador = auth_client.get(f'{BASE}pendientes/').json()['sin_comprobante'][0]
    borrador = invoice_factory(payment=cobro, status='draft', ecf_type='32')

    con_borrador = auth_client.get(f'{BASE}pendientes/').json()['sin_comprobante'][0]

    assert sin_borrador['id'] == str(cobro.id) and sin_borrador['borrador'] is None
    assert con_borrador['id'] == str(cobro.id) and con_borrador['borrador'] == str(borrador.id)
