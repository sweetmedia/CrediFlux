"""Tarea 4: envío de la cola de e-CF, reintentos con espera y barrido (NexConnect simulado)."""
from datetime import datetime, timedelta, timezone as dt_tz
from unittest import mock

import pytest
import requests
from django.core.management import call_command
from django.db import connection
from django_celery_beat.models import IntervalSchedule, PeriodicTask
from freezegun import freeze_time

from apps.billing import tasks, views
from apps.billing.models import Invoice
from apps.billing.services import cola_ecf
from apps.billing.services.cobro_ecf import encolar_comprobante_de_cobro
from apps.billing.services.cola_ecf import emitir_pendiente, espera_tras, vencidos
from apps.billing.services.nexconnect.provider import NexConnectProvider
from apps.core.crypto import encrypt_secret

from .test_nexconnect import NX_ID, TEST_KEY, FakeResponse, make_client, signed_response
from .test_nexconnect_invoice_flow import call, make_user

pytestmark = pytest.mark.django_db

T0 = datetime(2026, 12, 9, 15, 0, tzinfo=dt_tz.utc)
CLIENT_PATH = 'apps.billing.services.nexconnect.provider.NexConnectClient'
_CAMPOS = ('ecf_provider', 'ecf_provider_api_key', 'ecf_auto_desde')


@pytest.fixture
def nx(ecf_activo):
    """Tenant con NexConnect, emisión automática desde siempre y un cliente simulado.

    `nx.responder(*respuestas)` fija lo que contesta NexConnect; `nx.session.calls` graba las peticiones.
    """
    original = {c: getattr(ecf_activo, c) for c in _CAMPOS}
    ecf_activo.ecf_provider = 'nexconnect'
    ecf_activo.ecf_provider_api_key = encrypt_secret(TEST_KEY)
    ecf_activo.ecf_auto_desde = datetime(2020, 1, 1, tzinfo=dt_tz.utc)
    ecf_activo.save(update_fields=list(_CAMPOS))

    class Estado:
        tenant = ecf_activo
        session = None

        def responder(self, *respuestas):
            client, self.session = make_client(*respuestas)
            patcher = mock.patch(CLIENT_PATH, return_value=client)
            patcher.start()
            self._patchers.append(patcher)
            return self.session

        _patchers = []

    estado = Estado()
    estado._patchers = []
    yield estado
    for p in estado._patchers:
        p.stop()
    for campo, valor in original.items():
        setattr(ecf_activo, campo, valor)
    ecf_activo.save(update_fields=list(_CAMPOS))


@pytest.fixture
def encolada(nx, cobro):
    """Factura de cobro en cola, ya vencida (modo inmediato), creada en T0."""
    with freeze_time(T0):
        invoice = encolar_comprobante_de_cobro(cobro, nx.tenant)
    assert invoice.status == 'queued'
    return invoice


def _ok(**kw):
    return FakeResponse(201, signed_response(**kw))


def _error(codigo, detalle='fallo'):
    return FakeResponse(codigo, {'detail': detalle})


def test_espera_tras_escalonada():
    assert [espera_tras(n) for n in (1, 2, 3, 4, 9)] == [
        timedelta(minutes=5), timedelta(minutes=15), timedelta(hours=1), timedelta(hours=6), timedelta(hours=6),
    ]


def test_envio_exitoso_deja_ncf_y_sale_de_la_cola(nx, encolada):
    nx.responder(_ok())
    with freeze_time(T0):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'enviado'

    encolada.refresh_from_db()
    assert encolada.status != 'queued' and encolada.status == 'signed'
    assert encolada.encf_number == 'E310000000007'
    assert encolada.emit_attempts == 1
    assert encolada.next_attempt_at is None and encolada.last_error == ''
    assert list(vencidos(T0 + timedelta(days=1))) == []


def test_primer_intento_fija_issue_date_de_hoy(nx, encolada):
    assert encolada.issue_date.isoformat() == '2026-12-09'
    nx.responder(_ok())
    with freeze_time(T0 + timedelta(days=1)):
        emitir_pendiente(encolada.id, nx.tenant)

    encolada.refresh_from_db()
    assert encolada.issue_date.isoformat() == '2026-12-10'
    assert '2026-12-10' in nx.session.calls[0]['json']['issued_at']


def test_reintento_no_cambia_issue_date(nx, encolada):
    nx.responder(_error(500), _ok())
    with freeze_time(T0):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'reintento'
    with freeze_time(T0 + timedelta(days=1)):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'enviado'

    encolada.refresh_from_db()
    assert encolada.issue_date.isoformat() == '2026-12-09'
    assert encolada.emit_attempts == 2


def test_error_de_red_reprograma_5_15_60_360(nx, encolada):
    nx.responder(*[requests.ConnectionError('caída')] * 4)
    ahora, deltas = T0, []
    for _ in range(4):
        with freeze_time(ahora):
            assert emitir_pendiente(encolada.id, nx.tenant) == 'reintento'
        encolada.refresh_from_db()
        assert encolada.status == 'queued'
        deltas.append(encolada.next_attempt_at - ahora)
        ahora = encolada.next_attempt_at

    assert deltas == [timedelta(minutes=5), timedelta(minutes=15), timedelta(hours=1), timedelta(hours=6)]
    assert 'conexión' in encolada.last_error
    assert encolada.emit_attempts == 4


@pytest.mark.parametrize('codigo', [500, 502, 429])
def test_error_500_y_429_son_transitorios(nx, encolada, codigo):
    nx.responder(_error(codigo))
    with freeze_time(T0):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'reintento'

    encolada.refresh_from_db()
    assert encolada.status == 'queued' and encolada.next_attempt_at == T0 + timedelta(minutes=5)
    assert str(codigo) in encolada.last_error


def test_error_400_pasa_a_rejected_con_motivo(nx, encolada):
    nx.responder(_error(400, 'RNC del comprador inválido'))
    with freeze_time(T0):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'rechazado'

    encolada.refresh_from_db()
    assert encolada.status == 'rejected' and encolada.next_attempt_at is None
    assert 'RNC del comprador inválido' in encolada.last_error
    assert list(vencidos(T0 + timedelta(days=30))) == []


def test_conflicto_409_no_se_rechaza_ni_ofrece_reemitir(nx, encolada, auth_client):
    """M2: el documento ya existe en NexConnect; reemitir crearía otro con otra clave. Queda en la cola,
    sin próximo intento automático, con un error propio y en «con problemas» (solo Reintentar, misma clave)."""
    nx.responder(_error(409))
    with freeze_time(T0):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'conflicto'

    encolada.refresh_from_db()
    assert encolada.status == 'queued' and encolada.next_attempt_at is None
    assert 'idempotencia' in encolada.last_error
    assert encolada not in vencidos(T0 + timedelta(days=1))
    pendientes = auth_client.get('/api/billing/invoices/pendientes/').json()
    assert [f['id'] for f in pendientes['con_problemas']] == [str(encolada.id)]
    assert pendientes['con_problemas'][0]['status'] == 'queued'


def test_no_vencido_se_omite(nx, encolada):
    Invoice.objects.filter(pk=encolada.pk).update(next_attempt_at=T0 + timedelta(hours=1))
    session = nx.responder(_ok())
    with freeze_time(T0):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'omitido'

    assert session.calls == []
    encolada.refresh_from_db()
    assert encolada.emit_attempts == 0 and encolada.status == 'queued'


def test_ya_enviado_se_omite(nx, encolada):
    nx.responder(_ok())
    with freeze_time(T0):
        emitir_pendiente(encolada.id, nx.tenant)
        assert emitir_pendiente(encolada.id, nx.tenant) == 'omitido'
    assert len(nx.session.calls) == 1


def test_dos_llamadas_concurrentes_un_solo_envio(nx, encolada):
    """Mientras la primera tiene la fila, la segunda no la obtiene (skip_locked) y se omite."""
    resultados = []
    def bloqueada(**kw):
        assert kw == {'skip_locked': True}
        return Invoice.objects.none()

    session = nx.responder(_ok())
    original = session.request

    def request_con_segunda_llamada(*a, **kw):
        with mock.patch.object(Invoice.objects, 'select_for_update', bloqueada):
            resultados.append(emitir_pendiente(encolada.id, nx.tenant))
        return original(*a, **kw)

    session.request = request_con_segunda_llamada
    with freeze_time(T0):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'enviado'

    assert resultados == ['omitido']
    assert len(session.calls) == 1


def test_reintento_tras_caida_reusa_clave_y_cuerpo(nx, encolada):
    nx.responder(requests.Timeout('sin respuesta'), _ok())
    with freeze_time(T0):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'reintento'
    with freeze_time(T0 + timedelta(minutes=6)):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'enviado'

    primera, segunda = nx.session.calls
    assert primera['headers']['Idempotency-Key'] == segunda['headers']['Idempotency-Key']
    assert primera['json'] == segunda['json']
    encolada.refresh_from_db()
    assert Invoice.objects.exclude(encf_number='').count() == 1
    assert encolada.encf_number == 'E310000000007'


def test_sin_clave_queda_en_cola_con_error(nx, encolada):
    nx.tenant.ecf_provider_api_key = ''
    nx.tenant.save(update_fields=['ecf_provider_api_key'])
    with freeze_time(T0):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'reintento'

    encolada.refresh_from_db()
    assert encolada.status == 'queued' and 'API key' in encolada.last_error
    assert encolada.next_attempt_at == T0 + timedelta(minutes=5)


def test_aceptado_solo_tras_respuesta_dgii(nx, encolada):
    nx.responder(_ok(status='submitted', dgii_tracking_id='TRK-1'))
    with freeze_time(T0):
        emitir_pendiente(encolada.id, nx.tenant)

    encolada.refresh_from_db()
    assert encolada.status == 'submitted' and encolada.status != 'accepted'


def test_rechazo_por_la_dgii_deja_codigo_y_motivo_en_last_error(nx, encolada):
    nx.responder(_ok(), FakeResponse(200, {
        'id': NX_ID, 'status': 'rejected', 'dgii_error_code': '613', 'dgii_error_message': 'RNC inválido',
    }))
    with freeze_time(T0):
        emitir_pendiente(encolada.id, nx.tenant)
    encolada.refresh_from_db()
    NexConnectProvider(nx.tenant).query_status(encolada)

    encolada.refresh_from_db()
    assert encolada.status == 'rejected'
    assert encolada.last_error == '613: RNC inválido'


def test_rechazo_de_factura_manual_no_toca_last_error(nx, invoice_factory):
    invoice = invoice_factory(dgii_response={'provider': 'nexconnect', 'id': NX_ID}, status='submitted',
                              encf_number='E310000000050')
    nx.responder(FakeResponse(200, {'id': NX_ID, 'status': 'rejected', 'dgii_error_code': '1',
                                    'dgii_error_message': 'x'}))
    NexConnectProvider(nx.tenant).query_status(invoice)

    invoice.refresh_from_db()
    assert invoice.status == 'rejected' and invoice.last_error == ''


def test_emision_manual_de_factura_ya_enviada_por_la_cola_no_llama_otra_vez(nx, encolada):
    """El endpoint manual toma el mismo candado y revalida: la copia vieja en memoria dice 'queued'."""
    obsoleta = Invoice.objects.get(pk=encolada.pk)
    nx.responder(_ok())
    with freeze_time(T0):
        emitir_pendiente(encolada.id, nx.tenant)
    assert obsoleta.status == 'queued'

    with mock.patch.object(views, 'current_tenant', return_value=nx.tenant), \
            mock.patch.object(views.InvoiceViewSet, 'get_object', return_value=obsoleta):
        response = call(views.InvoiceViewSet, {'post': 'emit'}, user=make_user(), pk=str(obsoleta.id))

    assert response.status_code == 400, response.data
    assert 'ya fue emitida' in response.data['error']
    assert len(nx.session.calls) == 1


def test_emision_manual_de_factura_en_cola_funciona(nx, encolada):
    nx.responder(_ok())
    with mock.patch.object(views, 'current_tenant', return_value=nx.tenant), \
            mock.patch.object(views.InvoiceViewSet, 'get_object', return_value=encolada):
        response = call(views.InvoiceViewSet, {'post': 'emit'}, user=make_user(), pk=str(encolada.id))

    assert response.status_code == 200, response.data
    encolada.refresh_from_db()
    assert encolada.status == 'signed' and len(nx.session.calls) == 1


# ---------------------------------------------------------------- ronda de revisión 1

def test_caida_tras_aceptar_nexconnect_no_cambia_cuerpo_ni_clave_al_dia_siguiente(nx, encolada):
    """create_invoice acepta, _apply revienta y se revierte: el reintento de otro día manda lo mismo."""
    nx.responder(_ok(), _ok())
    with freeze_time(T0), mock.patch.object(NexConnectProvider, '_apply', side_effect=RuntimeError('cae')):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'reintento'
    encolada.refresh_from_db()
    assert encolada.status == 'queued' and encolada.emit_attempts == 1
    assert encolada.issue_date.isoformat() == '2026-12-09'
    assert encolada.last_error == cola_ecf.ERROR_INESPERADO and 'RuntimeError' not in encolada.last_error
    assert encolada.next_attempt_at == T0 + timedelta(minutes=5)

    with freeze_time(T0 + timedelta(days=1)):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'enviado'

    primera, segunda = nx.session.calls
    assert primera['json'] == segunda['json']
    assert primera['headers']['Idempotency-Key'] == segunda['headers']['Idempotency-Key']
    encolada.refresh_from_db()
    assert encolada.issue_date.isoformat() == '2026-12-09' and encolada.emit_attempts == 2
    assert encolada.encf_number == 'E310000000007'


def test_excepcion_inesperada_reprograma_y_deja_el_error_visible(nx, encolada):
    nx.responder(*[_ok()] * 4)
    ahora, deltas = T0, []
    for _ in range(4):
        with freeze_time(ahora), mock.patch.object(NexConnectProvider, '_apply', side_effect=ValueError('x')):
            assert emitir_pendiente(encolada.id, nx.tenant) == 'reintento'
        encolada.refresh_from_db()
        deltas.append(encolada.next_attempt_at - ahora)
        ahora = encolada.next_attempt_at
    assert deltas == [timedelta(minutes=5), timedelta(minutes=15), timedelta(hours=1), timedelta(hours=6)]
    assert encolada.emit_attempts == 4 and encolada.last_error == cola_ecf.ERROR_INESPERADO


@pytest.mark.parametrize('estado', ['weird_status', ''])
def test_estado_desconocido_de_nexconnect_no_deja_la_factura_en_la_cola(nx, encolada, estado):
    nx.responder(_ok(status=estado), _ok(status='accepted'))
    with freeze_time(T0):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'enviado'

    encolada.refresh_from_db()
    assert encolada.status == 'submitted' and encolada.dgii_status == estado
    assert encolada.encf_number and list(vencidos(T0 + timedelta(days=9))) == []

    tasks._check_pending_nexconnect(nx.tenant)  # la consulta de estado lo recoge
    encolada.refresh_from_db()
    assert len(nx.session.calls) == 2 and encolada.status == 'accepted'


def test_rechazo_inmediato_devuelve_rechazado_y_reemplaza_el_error_viejo(nx, encolada):
    nx.responder(_error(500), _ok(status='rejected'))
    with freeze_time(T0):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'reintento'
    assert Invoice.objects.get(pk=encolada.pk).last_error
    with freeze_time(T0 + timedelta(hours=1)):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'rechazado'

    encolada.refresh_from_db()
    assert encolada.status == 'rejected' and encolada.next_attempt_at is None
    assert encolada.last_error == 'Rechazado por la DGII'


def test_rechazo_inmediato_con_codigo_y_motivo(nx, encolada):
    nx.responder(_ok(status='rejected', dgii_error_code='613', dgii_error_message='RNC inválido'))
    with freeze_time(T0):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'rechazado'
    assert Invoice.objects.get(pk=encolada.pk).last_error == '613: RNC inválido'


def test_emision_manual_de_factura_en_cola_fija_fecha_e_intento(nx, encolada):
    """Manual falla (502); la cola reintenta otro día con el mismo cuerpo y la misma clave."""
    Invoice.objects.filter(pk=encolada.pk).update(next_attempt_at=T0 + timedelta(days=30))
    nx.responder(_error(500), _ok())
    with freeze_time(T0), mock.patch.object(views, 'current_tenant', return_value=nx.tenant), \
            mock.patch.object(views.InvoiceViewSet, 'get_object', return_value=encolada):
        response = call(views.InvoiceViewSet, {'post': 'emit'}, user=make_user(), pk=str(encolada.id))
    assert response.status_code == 502
    encolada.refresh_from_db()
    assert encolada.emit_attempts == 1 and encolada.issue_date.isoformat() == '2026-12-09'

    Invoice.objects.filter(pk=encolada.pk).update(next_attempt_at=T0)
    with freeze_time(T0 + timedelta(days=1)):
        assert emitir_pendiente(encolada.id, nx.tenant) == 'enviado'
    primera, segunda = nx.session.calls
    assert primera['json'] == segunda['json']
    assert primera['headers']['Idempotency-Key'] == segunda['headers']['Idempotency-Key']


@pytest.mark.parametrize('estado', ['weird_status', ''])
def test_emision_manual_de_factura_en_cola_con_estado_desconocido_queda_enviada(nx, encolada, estado):
    Invoice.objects.filter(pk=encolada.pk).update(last_error='error viejo', next_attempt_at=T0)
    nx.responder(_ok(status=estado))
    with freeze_time(T0), mock.patch.object(views, 'current_tenant', return_value=nx.tenant), \
            mock.patch.object(views.InvoiceViewSet, 'get_object', return_value=encolada):
        response = call(views.InvoiceViewSet, {'post': 'emit'}, user=make_user(), pk=str(encolada.id))

    assert response.status_code == 200, response.data
    encolada.refresh_from_db()
    assert encolada.status == 'submitted' and encolada.encf_number
    assert encolada.next_attempt_at is None and encolada.last_error == ''
    assert list(vencidos(T0 + timedelta(days=9))) == []


def test_emision_manual_de_factura_en_cola_con_502_deja_error_y_reprograma(nx, encolada):
    nx.responder(_error(502, 'puerta de enlace'))
    with freeze_time(T0), mock.patch.object(views, 'current_tenant', return_value=nx.tenant), \
            mock.patch.object(views.InvoiceViewSet, 'get_object', return_value=encolada):
        response = call(views.InvoiceViewSet, {'post': 'emit'}, user=make_user(), pk=str(encolada.id))

    assert response.status_code == 502
    encolada.refresh_from_db()
    assert encolada.status == 'queued' and encolada.emit_attempts == 1
    assert encolada.last_error and encolada.next_attempt_at == T0 + timedelta(minutes=5)


def test_emision_manual_de_factura_en_cola_con_error_definitivo_la_rechaza_como_la_cola(nx, encolada):
    nx.responder(_error(400, 'RNC inválido'))
    with freeze_time(T0), mock.patch.object(views, 'current_tenant', return_value=nx.tenant), \
            mock.patch.object(views.InvoiceViewSet, 'get_object', return_value=encolada):
        response = call(views.InvoiceViewSet, {'post': 'emit'}, user=make_user(), pk=str(encolada.id))

    assert response.status_code == 400
    encolada.refresh_from_db()
    assert encolada.status == 'rejected' and encolada.next_attempt_at is None
    assert 'RNC inválido' in encolada.last_error and encolada.emit_attempts == 1
    assert list(vencidos(T0 + timedelta(days=9))) == []


def test_emision_manual_de_factura_en_cola_con_excepcion_inesperada_reprograma_y_responde_limpio(nx, encolada):
    nx.responder(_ok())
    with freeze_time(T0), mock.patch.object(views, 'current_tenant', return_value=nx.tenant), \
            mock.patch.object(views.InvoiceViewSet, 'get_object', return_value=encolada), \
            mock.patch.object(NexConnectProvider, '_apply', side_effect=ValueError('cae')):
        response = call(views.InvoiceViewSet, {'post': 'emit'}, user=make_user(), pk=str(encolada.id))

    assert response.status_code == 502 and 'reintentará' in response.data['error']
    encolada.refresh_from_db()
    assert encolada.status == 'queued' and encolada.emit_attempts == 1
    assert encolada.last_error == cola_ecf.ERROR_INESPERADO and encolada.next_attempt_at == T0 + timedelta(minutes=5)


def test_tarea_emit_queued_invoice_omite_tenant_con_otro_proveedor(nx, encolada):
    nx.tenant.ecf_provider = 'dgmax'
    nx.tenant.save(update_fields=['ecf_provider'])
    session = nx.responder(_ok())
    with freeze_time(T0):
        assert tasks.emit_queued_invoice(nx.tenant.schema_name, str(encolada.id)) == 'omitido'
    assert session.calls == []


# ---------------------------------------------------------------- barrido

def test_barrido_envia_lo_vencido(nx, encolada):
    nx.responder(_ok(), _ok())  # el segundo es la consulta de estado que sigue al envío
    with freeze_time(T0):
        resultado = tasks.sweep_ecf_queue()

    encolada.refresh_from_db()
    assert encolada.status == 'signed'
    assert resultado[nx.tenant.schema_name] == {'enviado': 1}


def test_barrido_sigue_si_un_tenant_falla(nx, encolada, other_tenant):
    """`other` (orden alfabético anterior) revienta; el vencido del tenant de pruebas igual se envía."""
    nx.responder(_ok(), _ok())
    real = cola_ecf.vencidos

    def vencidos_que_falla(ahora):
        if connection.schema_name == 'other':
            raise RuntimeError('tenant roto')
        return real(ahora)

    other_tenant.ecf_provider = 'nexconnect'
    other_tenant.save(update_fields=['ecf_provider'])
    with freeze_time(T0), mock.patch.object(cola_ecf, 'vencidos', vencidos_que_falla):
        tasks.sweep_ecf_queue()

    connection.set_tenant(nx.tenant)  # el contexto del tenant roto deja el schema público
    encolada.refresh_from_db()
    assert encolada.status == 'signed'


def test_barrido_no_toca_tenant_con_otro_proveedor(nx, encolada):
    nx.tenant.ecf_provider = 'dgmax'
    nx.tenant.save(update_fields=['ecf_provider'])
    session = nx.responder(_ok())
    with freeze_time(T0):
        tasks.sweep_ecf_queue()

    assert session.calls == []
    encolada.refresh_from_db()
    assert encolada.status == 'queued'


def test_tarea_emit_queued_invoice_envia(nx, encolada):
    nx.responder(_ok())
    with freeze_time(T0):
        assert tasks.emit_queued_invoice(nx.tenant.schema_name, str(encolada.id)) == 'enviado'
    assert tasks.emit_queued_invoice('no-existe', str(encolada.id)) == 'omitido'


# ---------------------------------------------------------------- agenda

def test_modo_inmediato_agenda_tarea_al_confirmar_commit(nx, cobro, django_capture_on_commit_callbacks):
    with mock.patch.object(tasks.emit_queued_invoice, 'apply_async') as apply_async:
        with django_capture_on_commit_callbacks(execute=True) as callbacks:
            invoice = encolar_comprobante_de_cobro(cobro, nx.tenant)
        assert len(callbacks) == 1
    apply_async.assert_called_once_with(args=(nx.tenant.schema_name, str(invoice.id)), retry=False)


def test_no_agenda_antes_del_commit(nx, cobro):
    with mock.patch.object(tasks.emit_queued_invoice, 'apply_async') as apply_async:
        encolar_comprobante_de_cobro(cobro, nx.tenant)
    apply_async.assert_not_called()


def test_modo_cierre_no_agenda_tarea(nx, cobro, django_capture_on_commit_callbacks):
    nx.tenant.ecf_modo_emision = 'cierre_dia'
    nx.tenant.save(update_fields=['ecf_modo_emision'])
    with mock.patch.object(tasks.emit_queued_invoice, 'apply_async') as apply_async:
        with django_capture_on_commit_callbacks(execute=True) as callbacks:
            invoice = encolar_comprobante_de_cobro(cobro, nx.tenant)
    assert invoice.status == 'queued' and invoice.next_attempt_at > invoice.created_at
    assert callbacks == []
    apply_async.assert_not_called()


def test_broker_caido_no_escapa_del_commit(nx, cobro, django_capture_on_commit_callbacks):
    """C2: sin Redis el agendado falla tras el commit; se registra y el barrido recoge la fila."""
    from kombu.exceptions import OperationalError

    with mock.patch.object(tasks.emit_queued_invoice, 'apply_async', side_effect=OperationalError('sin broker')):
        with django_capture_on_commit_callbacks(execute=True):
            invoice = encolar_comprobante_de_cobro(cobro, nx.tenant)

    invoice.refresh_from_db()
    assert invoice.status == 'queued' and invoice in vencidos(invoice.next_attempt_at)


def test_cobro_por_api_con_broker_caido_responde_201(nx, auth_client, active_loan, django_capture_on_commit_callbacks):
    from kombu.exceptions import OperationalError

    from apps.loans.models import LoanPayment

    with mock.patch.object(tasks.emit_queued_invoice, 'apply_async', side_effect=OperationalError('sin broker')):
        with django_capture_on_commit_callbacks(execute=True):
            response = auth_client.post('/api/loans/payments/', {
                'loan': str(active_loan.id), 'amount': '1000.00', 'amount_currency': 'DOP',
                'payment_method': 'cash',
            }, format='json')

    assert response.status_code == 201, response.content
    assert LoanPayment.objects.get(pk=response.data['id']).status == 'completed'
    assert Invoice.objects.get(payment_id=response.data['id']).status == 'queued'


def test_tarea_de_envio_no_guarda_resultado():
    assert tasks.emit_queued_invoice.ignore_result is True


def test_setup_periodic_tasks_registra_barrido():
    call_command('setup_periodic_tasks')
    call_command('setup_periodic_tasks')

    barrido = PeriodicTask.objects.filter(task='billing.sweep_ecf_queue')
    assert barrido.count() == 1
    tarea = barrido.get()
    assert tarea.interval.every == 5 and tarea.interval.period == 'minutes' and tarea.enabled
    assert not PeriodicTask.objects.filter(task='billing.check_pending_submissions').exists()


def test_setup_periodic_tasks_borra_la_tarea_antigua():
    PeriodicTask.objects.create(name='vieja', task='billing.check_pending_submissions',
                                interval=IntervalSchedule.objects.create(every=10, period='minutes'))
    call_command('setup_periodic_tasks')
    assert not PeriodicTask.objects.filter(task='billing.check_pending_submissions').exists()


# ---------------------------------------------------------------- I1: webhook antes del reintento

def _evento_de(invoice, status='accepted', **obj):
    import base64

    from .test_nexconnect_webhooks import make_event

    return make_event(
        status=status, metadata={'crediflux_invoice_id': str(invoice.id)},
        codigo_seguridad='AbC123', xml_signed_b64=base64.b64encode(b'<ECF>firmado</ECF>').decode(), **obj,
    )


def test_webhook_sobre_fila_en_cola_deja_encf_codigo_y_xml(nx, encolada):
    """El POST se cortó (intento contado) y el webhook llega antes del reintento: queda completo."""
    from apps.billing.services.nexconnect.webhooks import process_event

    Invoice.objects.filter(pk=encolada.pk).update(emit_attempts=1)

    assert process_event(nx.tenant, _evento_de(encolada)) == 'applied'

    encolada.refresh_from_db()
    assert encolada.status == 'accepted'
    assert encolada.encf_number == 'E310000000007'
    assert encolada.security_code == 'AbC123'
    assert encolada.signed_xml == '<ECF>firmado</ECF>'
    assert emitir_pendiente(encolada.id, nx.tenant) == 'omitido'  # el reintento ya no lo toca


def test_webhook_no_pisa_el_encf_ya_guardado(nx, encolada):
    from apps.billing.services.nexconnect.webhooks import process_event

    Invoice.objects.filter(pk=encolada.pk).update(
        encf_number='E320000000001', security_code='ZZZ999', signed_xml='<original/>',
        dgii_response={'provider': 'nexconnect', 'id': NX_ID}, status='submitted')

    process_event(nx.tenant, _evento_de(encolada, ncf='E310000000099'))

    encolada.refresh_from_db()
    assert (encolada.encf_number, encolada.security_code, encolada.signed_xml) == (
        'E320000000001', 'ZZZ999', '<original/>')


def test_consulta_de_aceptado_sin_encf_trae_el_documento_completo(nx, encolada):
    from .test_nexconnect import signed_response

    Invoice.objects.filter(pk=encolada.pk).update(
        status='accepted', dgii_status='accepted', next_attempt_at=None,
        dgii_response={'provider': 'nexconnect', 'id': NX_ID})
    session = nx.responder(
        FakeResponse(200, {'id': NX_ID, 'status': 'accepted', 'dgii_tracking_id': 'TRK'}),
        FakeResponse(200, signed_response(status='accepted')),
    )

    tasks._check_pending_nexconnect(nx.tenant)

    encolada.refresh_from_db()
    assert [c['url'] for c in session.calls] == [
        f'http://nexconnect.test/v1/invoices/{NX_ID}/status', f'http://nexconnect.test/v1/invoices/{NX_ID}']
    assert encolada.status == 'accepted'
    assert (encolada.encf_number, encolada.security_code) == ('E310000000007', 'AbC123')
    assert encolada.signed_xml == '<ECF>firmado</ECF>'


def test_consulta_de_aceptado_completo_no_vuelve_a_consultarse(nx, encolada):
    Invoice.objects.filter(pk=encolada.pk).update(
        status='accepted', dgii_status='accepted', next_attempt_at=None, encf_number='E310000000007',
        dgii_response={'provider': 'nexconnect', 'id': NX_ID})
    session = nx.responder()

    tasks._check_pending_nexconnect(nx.tenant)

    assert session.calls == []


# ---------------------------------------------------------------- I5: barrido sin solapes ni consultas de más

def test_barrido_no_se_solapa_con_otro_en_curso(nx, encolada):
    from django.core.cache import cache

    session = nx.responder(_ok(), _ok())
    assert cache.add(tasks.CANDADO_BARRIDO, 'otro', 60)
    try:
        with freeze_time(T0):
            assert tasks.sweep_ecf_queue() == 'en_curso'
    finally:
        cache.delete(tasks.CANDADO_BARRIDO)

    assert session.calls == []
    encolada.refresh_from_db()
    assert encolada.status == 'queued'


def test_barrido_suelta_el_candado_aunque_falle(nx, encolada):
    from django.core.cache import cache

    with mock.patch.object(tasks, '_barrer_tenants', side_effect=RuntimeError('cae')):
        with pytest.raises(RuntimeError):
            tasks.sweep_ecf_queue()

    assert cache.get(tasks.CANDADO_BARRIDO) is None


def test_setup_periodic_tasks_el_barrido_caduca_antes_del_siguiente():
    call_command('setup_periodic_tasks')

    tarea = PeriodicTask.objects.get(task='billing.sweep_ecf_queue')
    assert tarea.expire_seconds is not None and 0 < tarea.expire_seconds < 300


def _enviada(invoice_factory, encf, nx_id, **extra):
    return invoice_factory(
        status='submitted', dgii_status='submitted', encf_number=encf,
        dgii_response={'provider': 'nexconnect', 'id': nx_id}, **extra)


def test_consulta_sin_cambio_de_estado_no_deja_registro(nx, invoice_factory):
    from apps.billing.models import ECFSubmission

    sin_cambio = _enviada(invoice_factory, 'E310000000071', 'nx-1')
    nx.responder(FakeResponse(200, {'id': 'nx-1', 'status': 'submitted'}))
    NexConnectProvider(nx.tenant).query_status(sin_cambio)
    assert not ECFSubmission.objects.filter(invoice=sin_cambio).exists()

    nx.responder(FakeResponse(200, {'id': 'nx-1', 'status': 'accepted'}))
    NexConnectProvider(nx.tenant).query_status(sin_cambio)
    assert ECFSubmission.objects.filter(invoice=sin_cambio, action='query_status').count() == 1


def test_consulta_escalonada_por_antiguedad(nx, invoice_factory):
    """< 1 h: cada barrido; > 1 h: cada 30 min; > 24 h: cada 6 h (según la última vez que se tocó)."""
    casos = {
        # nombre: (enviada hace, tocada hace, ¿se consulta?)
        'nueva': (timedelta(minutes=10), timedelta(minutes=5), True),
        'hora_reciente': (timedelta(hours=2), timedelta(minutes=10), False),
        'hora_vieja': (timedelta(hours=2), timedelta(minutes=40), True),
        'dia_reciente': (timedelta(hours=30), timedelta(hours=2), False),
        'dia_vieja': (timedelta(hours=30), timedelta(hours=7), True),
    }
    for n, (nombre, (enviada, tocada, _)) in enumerate(casos.items()):
        inv = _enviada(invoice_factory, f'E3100000001{n:02d}', nombre, dgii_submitted_at=T0 - enviada)
        Invoice.objects.filter(pk=inv.pk).update(updated_at=T0 - tocada)
    esperadas = [nombre for nombre, (_, _, si) in casos.items() if si]
    session = nx.responder(*[FakeResponse(200, {'status': 'submitted'}) for _ in esperadas])

    with freeze_time(T0):
        tasks._check_pending_nexconnect(nx.tenant)

    consultadas = {c['url'].split('/')[-2] for c in session.calls}
    assert consultadas == set(esperadas)


def test_barrido_sin_trabajo_no_escribe_info(nx, caplog):
    import logging

    nx.responder()
    with caplog.at_level(logging.INFO, logger='apps.billing.tasks'):
        tasks.sweep_ecf_queue()

    assert [r for r in caplog.records if r.name == 'apps.billing.tasks' and r.levelno == logging.INFO] == []


# ---------------------------------------------------------------- M3: errores cortos en español para la UI

def test_error_de_red_deja_un_mensaje_corto_sin_texto_crudo(nx, encolada):
    nx.responder(requests.ConnectionError("HTTPSConnectionPool(host='api.nexconnect.do', port=443): Max retries"))
    with freeze_time(T0):
        emitir_pendiente(encolada.id, nx.tenant)

    encolada.refresh_from_db()
    assert encolada.last_error == 'Sin conexión con NexConnect; se reintentará.'


def test_error_5xx_deja_el_codigo_y_un_mensaje_corto(nx, encolada):
    nx.responder(FakeResponse(503, text='<html>Service Unavailable</html>'))
    with freeze_time(T0):
        emitir_pendiente(encolada.id, nx.tenant)

    encolada.refresh_from_db()
    assert encolada.last_error == 'NexConnect 503: el servicio no respondió bien; se reintentará.'
    assert '<html>' not in encolada.last_error
