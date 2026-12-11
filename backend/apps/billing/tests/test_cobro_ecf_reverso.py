"""Tarea 5: el reverso de un cobro anula su comprobante en cola o encola la nota de crédito (E34)."""
from datetime import datetime, timedelta, timezone as dt_tz
from decimal import Decimal
from unittest import mock

import pytest
import requests
from django.db import connection
from freezegun import freeze_time

from apps.billing.models import Invoice
from apps.billing.services import cobro_ecf
from apps.billing.services.cobro_ecf import anular_comprobante_de_cobro, encolar_comprobante_de_cobro
from apps.billing.services.cola_ecf import emitir_pendiente
from apps.billing.services.nexconnect import mapping
from apps.billing.services.nexconnect.provider import NexConnectProvider
from apps.loans.tests.test_payment_reverse_totp import (  # noqa: F401  (fixtures y ayudantes del reverso con TOTP)
    _cache_limpia, _codigo, _revertir, autorizador, cliente, gerente, reloj,
)

from .test_cola_ecf import T0, _ok, nx  # noqa: F401
from .test_nexconnect import NX_ID, FakeResponse, signed_response

pytestmark = pytest.mark.django_db


def _enviar_original(invoice, status='accepted'):
    """Deja el comprobante del cobro como ya emitido en NexConnect con el estado dado."""
    invoice.status = status
    invoice.encf_number = 'E320000000011'
    invoice.dgii_status = status
    invoice.dgii_response = {'provider': 'nexconnect', 'id': NX_ID, 'status': status}
    invoice.next_attempt_at = None
    invoice.save()
    return invoice


@pytest.fixture
def comprobante(nx, cobro):  # noqa: F811
    with freeze_time(T0):
        return encolar_comprobante_de_cobro(cobro, nx.tenant)


def _notas(original):
    return Invoice.objects.filter(reference_invoice=original)


def test_reverso_con_pendiente_lo_cancela_y_no_envia(nx, comprobante, cobro):
    session = nx.responder(_ok())

    resultado = anular_comprobante_de_cobro(cobro, 'Pago duplicado', nx.tenant)

    assert resultado.pk == comprobante.pk
    comprobante.refresh_from_db()
    assert comprobante.status == 'cancelled' and comprobante.next_attempt_at is None
    assert session.calls == []  # create_invoice nunca llamado
    with freeze_time(T0):
        assert emitir_pendiente(comprobante.id, nx.tenant) == 'omitido'
    assert session.calls == []
    assert not _notas(comprobante).exists()


def test_reverso_con_aceptado_encola_e34_total(nx, comprobante, cobro):
    _enviar_original(comprobante)

    with freeze_time(T0):
        nota = anular_comprobante_de_cobro(cobro, 'Pago duplicado', nx.tenant)

    assert nota.pk != comprobante.pk
    assert nota.ecf_type == '34' and nota.origin == 'reverso' and nota.status == 'queued'
    assert nota.reference_invoice == comprobante
    assert nota.total == comprobante.total and nota.total.amount == Decimal('100.00')
    assert nota.payment == cobro and nota.loan == cobro.loan
    assert nota.next_attempt_at == T0
    assert 'Pago duplicado' in nota.notes
    assert [(i.description, i.unit_price) for i in nota.items.order_by('line_number')] == [
        (i.description, i.unit_price) for i in comprobante.items.order_by('line_number')
    ]
    comprobante.refresh_from_db()
    assert comprobante.status == 'accepted'  # sigue vivo hasta que la DGII acepte la nota


def test_e34_modo_cierre_de_dia_espera_al_cierre(nx, comprobante, cobro):
    _enviar_original(comprobante)
    nx.tenant.ecf_modo_emision = 'cierre_dia'
    nx.tenant.save(update_fields=['ecf_modo_emision'])

    with freeze_time(T0):
        nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)

    assert nota.next_attempt_at == cobro_ecf.proximo_envio(nx.tenant, T0) and nota.next_attempt_at > T0


def test_motivo_se_recorta(nx, comprobante, cobro):
    _enviar_original(comprobante)

    nota = anular_comprobante_de_cobro(cobro, 'm' * 900, nx.tenant)

    assert len(nota.notes) == mapping.CANCELLATION_REASON_MAX


@pytest.fixture
def con_intento(comprobante):
    """Comprobante en cola que ya intentó enviarse (puede existir en NexConnect)."""
    Invoice.objects.filter(pk=comprobante.pk).update(emit_attempts=1, last_error='timeout')
    comprobante.refresh_from_db()
    return comprobante


def test_reverso_con_en_cola_con_intentos_encola_e34_y_deja_el_original(nx, con_intento, cobro):
    nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)

    assert 'None' not in nota.notes and nota.notes == 'Anulación: x'
    assert nota.pk != con_intento.pk and nota.ecf_type == '34' and nota.origin == 'reverso'
    assert nota.status == 'queued' and nota.reference_invoice == con_intento
    con_intento.refresh_from_db()
    assert con_intento.status == 'queued' and con_intento.emit_attempts == 1


def test_e34_espera_mientras_el_original_sigue_en_cola(nx, con_intento, cobro):
    with freeze_time(T0):
        nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    session = nx.responder(_ok())

    with freeze_time(T0):
        assert emitir_pendiente(nota.id, nx.tenant) == 'reintento'

    nota.refresh_from_db()
    assert nota.status == 'queued' and nota.emit_attempts == 0
    assert nota.next_attempt_at == T0 + timedelta(minutes=5)
    assert session.calls == []


def test_original_en_cola_aceptado_emite_la_e34(nx, con_intento, cobro):
    with freeze_time(T0):
        nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    _enviar_original(con_intento)
    nx.responder(_ok(ncf='E340000000005', ecf_type=34))

    with freeze_time(T0):
        assert emitir_pendiente(nota.id, nx.tenant) == 'enviado'

    nota.refresh_from_db()
    assert nota.encf_number == 'E340000000005'
    motivo = nx.session.calls[0]['json']['cancellation_reason']
    assert 'None' not in motivo and motivo.startswith('Anulación de E320000000011: ')
    assert len(motivo) <= mapping.CANCELLATION_REASON_MAX


def test_original_en_cola_rechazado_cancela_la_e34(nx, con_intento, cobro):
    with freeze_time(T0):
        nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    Invoice.objects.filter(pk=con_intento.pk).update(status='rejected')

    with freeze_time(T0):
        assert emitir_pendiente(nota.id, nx.tenant) == 'omitido'

    nota.refresh_from_db()
    assert nota.status == 'cancelled'


def test_original_rechazado_de_un_cobro_revertido_se_cancela_con_su_e34(nx, con_intento, cobro):
    """I6: si el original en tránsito termina rechazado y el cobro ya se revirtió, ninguno queda en problemas."""
    with freeze_time(T0):
        nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    cobro.status = 'reversed'
    cobro.save(update_fields=['status'])
    Invoice.objects.filter(pk=con_intento.pk).update(status='rejected', next_attempt_at=None)

    with freeze_time(T0):
        assert emitir_pendiente(nota.id, nx.tenant) == 'omitido'

    nota.refresh_from_db()
    con_intento.refresh_from_db()
    assert nota.status == 'cancelled' and con_intento.status == 'cancelled'


def test_reverso_con_anulacion_manual_en_curso_no_crea_otra_nota(nx, comprobante, cobro):
    _enviar_original(comprobante)
    nx.responder(_ok(ncf='E340000000004', ecf_type=34))
    NexConnectProvider(nx.tenant).cancel_invoice(comprobante, 'Error de digitación')
    manual = _notas(comprobante).get()
    assert manual.origin == 'manual'

    resultado = anular_comprobante_de_cobro(cobro, 'Pago duplicado', nx.tenant)

    assert resultado.pk == manual.pk
    assert _notas(comprobante).count() == 1


def _revertir_sin_paso_fiscal(cobro, motivo='Pago duplicado'):
    """El reverso se confirmó pero su paso fiscal falló (solo quedó el log)."""
    cobro.status = 'reversed'
    cobro.reversal_reason = motivo
    cobro.save(update_fields=['status', 'reversal_reason'])


def test_cobro_revertido_sin_intentos_no_se_emite(nx, comprobante, cobro):
    """Si el paso fiscal del reverso falló, el barrido cancela el comprobante en cola antes de enviarlo."""
    from apps.billing import tasks

    _revertir_sin_paso_fiscal(cobro)
    session = nx.responder(_ok())

    with freeze_time(T0):
        tasks.sweep_ecf_queue()

    comprobante.refresh_from_db()
    assert comprobante.status == 'cancelled' and comprobante.next_attempt_at is None
    assert comprobante.emit_attempts == 0 and session.calls == []


def test_barrido_acredita_cobro_revertido_con_comprobante_aceptado_una_sola_vez(nx, comprobante, cobro):
    """I2: reverso confirmado, original aceptado y sin nota: el barrido encola la E34 una sola vez."""
    _enviar_original(comprobante)
    _revertir_sin_paso_fiscal(cobro, 'Pago duplicado')

    assert cobro_ecf.acreditar_cobros_revertidos(nx.tenant) == 1
    nota = _notas(comprobante).get()
    assert nota.origin == 'reverso' and nota.status == 'queued' and nota.ecf_type == '34'
    assert NexConnectProvider.cancellation_reason(nota.notes) == 'Pago duplicado'

    assert cobro_ecf.acreditar_cobros_revertidos(nx.tenant) == 0
    assert _notas(comprobante).count() == 1


def test_barrido_no_recrea_la_nota_de_reverso_rechazada(nx, comprobante, cobro):
    _enviar_original(comprobante)
    _revertir_sin_paso_fiscal(cobro)
    cobro_ecf.acreditar_cobros_revertidos(nx.tenant)
    _notas(comprobante).update(status='rejected')

    assert cobro_ecf.acreditar_cobros_revertidos(nx.tenant) == 0
    assert _notas(comprobante).count() == 1


def test_barrido_ignora_cobros_vigentes_y_comprobantes_rechazados(nx, comprobante, cobro, cobro_factory):
    _enviar_original(comprobante)  # cobro vigente
    otro = cobro_factory()
    rechazado = encolar_comprobante_de_cobro(otro, nx.tenant)
    Invoice.objects.filter(pk=rechazado.pk).update(status='rejected', next_attempt_at=None, emit_attempts=1)
    _revertir_sin_paso_fiscal(otro)

    assert cobro_ecf.acreditar_cobros_revertidos(nx.tenant) == 0
    assert not Invoice.objects.filter(ecf_type='34').exists()
    rechazado.refresh_from_db()
    assert rechazado.status == 'rejected'


def test_cobro_revertido_con_intentos_sigue_su_curso(nx, con_intento, cobro):
    cobro.status = 'reversed'
    cobro.save(update_fields=['status'])
    nx.responder(_ok())

    with freeze_time(T0):
        assert emitir_pendiente(con_intento.id, nx.tenant) == 'enviado'


class _CandadoOcupado(Exception):
    """Lo que psycopg2 lanza con `nowait` y la fila tomada (`LockNotAvailable`)."""
    pgcode = '55P03'


def _original_bloqueado():
    """Simula que `_enviar` tiene la fila del original bloqueada (la llamada a NexConnect está en curso)."""
    from django.db import OperationalError

    real = Invoice.objects.select_for_update

    def falso(*args, **kwargs):
        if kwargs.get('nowait'):
            raise OperationalError('could not obtain lock on row in relation "billing_invoice"') from _CandadoOcupado()
        return real(*args, **kwargs)

    return mock.patch.object(Invoice.objects, 'select_for_update', side_effect=falso)


def test_reverso_con_original_bloqueado_no_espera_y_encola_la_e34(nx, comprobante, cobro):
    """I3: si el envío tiene el original bloqueado, el reverso no espera: lo trata como en tránsito."""
    with _original_bloqueado():
        nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)

    assert nota.pk != comprobante.pk and nota.ecf_type == '34' and nota.origin == 'reverso'
    assert nota.status == 'queued' and nota.reference_invoice_id == comprobante.pk
    comprobante.refresh_from_db()
    assert comprobante.status == 'queued'  # no se tocó: lo resuelve el envío en curso


def test_reverso_con_original_bloqueado_reutiliza_la_nota_viva(nx, con_intento, cobro):
    primera = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    with _original_bloqueado():
        assert anular_comprobante_de_cobro(cobro, 'x', nx.tenant).pk == primera.pk


def test_reverso_con_rechazado_lo_cancela(nx, comprobante, cobro):
    _enviar_original(comprobante, 'rejected')

    resultado = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)

    assert resultado.pk == comprobante.pk
    comprobante.refresh_from_db()
    assert comprobante.status == 'cancelled'
    assert not _notas(comprobante).exists()


def test_reverso_sin_comprobante_no_hace_nada(nx, cobro):
    assert anular_comprobante_de_cobro(cobro, 'x', nx.tenant) is None
    assert Invoice.objects.count() == 0


def test_reverso_con_emision_apagada_igual_acredita(nx, comprobante, cobro):
    _enviar_original(comprobante)
    nx.tenant.ecf_auto_emision = False
    nx.tenant.save(update_fields=['ecf_auto_emision'])

    nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)

    assert nota is not None and nota.ecf_type == '34'


def test_reverso_dos_veces_no_duplica_nota(nx, comprobante, cobro):
    _enviar_original(comprobante)

    primera = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    segunda = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)

    assert primera.pk == segunda.pk
    assert _notas(comprobante).count() == 1


@pytest.fixture
def nota_en_cola(nx, comprobante, cobro):
    _enviar_original(comprobante, 'accepted')
    with freeze_time(T0):
        nota = anular_comprobante_de_cobro(cobro, 'Pago duplicado', nx.tenant)
    return nota


@pytest.mark.parametrize('estado', ['signed', 'submitted'])
def test_e34_espera_si_el_original_sigue_en_transito(nx, nota_en_cola, estado):
    original = nota_en_cola.reference_invoice
    Invoice.objects.filter(pk=original.pk).update(status=estado)
    session = nx.responder(_ok())

    with freeze_time(T0):
        assert emitir_pendiente(nota_en_cola.id, nx.tenant) == 'reintento'

    nota_en_cola.refresh_from_db()
    assert nota_en_cola.status == 'queued' and nota_en_cola.emit_attempts == 0
    assert nota_en_cola.next_attempt_at == T0 + timedelta(minutes=5)
    assert session.calls == []


@pytest.mark.parametrize('estado', ['rejected', 'cancelled'])
def test_e34_se_cancela_si_el_original_fue_rechazado(nx, nota_en_cola, estado):
    Invoice.objects.filter(pk=nota_en_cola.reference_invoice_id).update(status=estado)
    session = nx.responder(_ok())

    with freeze_time(T0):
        assert emitir_pendiente(nota_en_cola.id, nx.tenant) == 'omitido'

    nota_en_cola.refresh_from_db()
    assert nota_en_cola.status == 'cancelled' and nota_en_cola.next_attempt_at is None
    assert nota_en_cola.emit_attempts == 0 and session.calls == []


def test_e34_se_emite_cuando_el_original_es_aceptado(nx, nota_en_cola):
    session = nx.responder(_ok(ncf='E340000000003', ecf_type=34))

    with freeze_time(T0):
        assert emitir_pendiente(nota_en_cola.id, nx.tenant) == 'enviado'

    nota_en_cola.refresh_from_db()
    assert nota_en_cola.status == 'signed' and nota_en_cola.encf_number == 'E340000000003'
    assert nota_en_cola.emit_attempts == 1 and nota_en_cola.next_attempt_at is None
    cuerpo = session.calls[0]['json']
    assert cuerpo['ecf_type'] == 34
    assert cuerpo['ncf_modificado'] == 'E320000000011'
    assert cuerpo['indicador_nota_credito'] == mapping.INDICADOR_NC_ANULACION
    assert 'Pago duplicado' in cuerpo['cancellation_reason']


def test_e34_con_nexconnect_caido_reintenta_sin_perder_la_nota(nx, nota_en_cola):
    nx.responder(requests.ConnectionError('caída'))

    with freeze_time(T0):
        assert emitir_pendiente(nota_en_cola.id, nx.tenant) == 'reintento'

    nota_en_cola.refresh_from_db()
    assert nota_en_cola.status == 'queued' and nota_en_cola.emit_attempts == 1
    assert nota_en_cola.next_attempt_at == T0 + timedelta(minutes=5)


def test_endpoint_reverse_no_falla_con_nexconnect_caido(
    nx, comprobante, cobro, cliente, autorizador, reloj, django_capture_on_commit_callbacks,
):
    _enviar_original(comprobante)
    nx.responder(*[requests.ConnectionError('caída')] * 3)

    with django_capture_on_commit_callbacks(execute=True):
        resp = _revertir(cliente, cobro, authorizer_id=autorizador.id, code=_codigo(autorizador, reloj))

    assert resp.status_code == 200, resp.content
    cobro.refresh_from_db()
    assert cobro.status == 'reversed'
    nota = _notas(comprobante).get()
    assert nota.origin == 'reverso' and nota.status == 'queued'
    assert nota.emit_attempts == 1 and 'conexión' in nota.last_error


def test_endpoint_reverse_cancela_el_comprobante_en_cola(
    nx, comprobante, cobro, cliente, autorizador, reloj,
):
    session = nx.responder(_ok())

    resp = _revertir(cliente, cobro, authorizer_id=autorizador.id, code=_codigo(autorizador, reloj))

    assert resp.status_code == 200, resp.content
    comprobante.refresh_from_db()
    assert comprobante.status == 'cancelled'
    assert session.calls == []


def test_endpoint_reverse_sobrevive_si_lo_fiscal_falla(
    nx, comprobante, cobro, cliente, autorizador, reloj,
):
    with mock.patch(
        'apps.billing.services.cobro_ecf.anular_comprobante_de_cobro', side_effect=RuntimeError('boom'),
    ):
        resp = _revertir(cliente, cobro, authorizer_id=autorizador.id, code=_codigo(autorizador, reloj))

    assert resp.status_code == 200, resp.content
    cobro.refresh_from_db()
    assert cobro.status == 'reversed'


def test_tras_reverso_se_puede_encolar_otro_cobro(nx, comprobante, cobro, cobro_factory):
    anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    comprobante.refresh_from_db()
    assert comprobante.status == 'cancelled'

    otro = cobro_factory(loan=cobro.loan)
    nuevo = encolar_comprobante_de_cobro(otro, nx.tenant)

    assert nuevo is not None and nuevo.status == 'queued' and nuevo.payment == otro
    # la restricción única parcial tampoco estorba al mismo pago una vez cancelado su comprobante
    de_nuevo = encolar_comprobante_de_cobro(cobro, nx.tenant)
    assert de_nuevo is not None and de_nuevo.pk != comprobante.pk and de_nuevo.status == 'queued'


def test_cancel_invoice_manual_sigue_igual(nx, comprobante):
    _enviar_original(comprobante)
    session = nx.responder(_ok(ncf='E340000000004', ecf_type=34))

    resultado = NexConnectProvider(nx.tenant).cancel_invoice(comprobante, 'Error de digitación')

    assert resultado['created'] is True and resultado['ncf'] == 'E340000000004'
    nota = _notas(comprobante).get()
    assert nota.origin == 'manual' and nota.status == 'signed'
    assert session.calls[0]['json']['cancellation_reason'].endswith('Error de digitación')


def test_anulacion_manual_fallida_queda_en_borrador_y_el_reverso_la_encola(nx, comprobante, cobro):
    """Reproduce el hallazgo: la E34 manual cuyo envío falló queda viva (borrador) y nadie la enviaría."""
    from apps.billing.services.ecf_provider import ECFProviderError

    _enviar_original(comprobante)
    nx.responder(requests.ConnectionError('caída'))
    with pytest.raises(ECFProviderError):
        NexConnectProvider(nx.tenant).cancel_invoice(comprobante, 'Error de digitación')
    manual = _notas(comprobante).get()
    assert manual.origin == 'manual' and manual.status == 'draft' and manual.emit_attempts == 0
    assert not manual.dgii_response

    with freeze_time(T0):
        nota = anular_comprobante_de_cobro(cobro, 'Pago duplicado', nx.tenant)

    assert nota.pk == manual.pk and _notas(comprobante).count() == 1
    nota.refresh_from_db()
    assert nota.origin == 'reverso' and nota.status == 'queued' and nota.next_attempt_at == T0

    # la cola la envía y el original queda anulado al aceptarse
    nx.responder(_ok(ncf='E340000000006', ecf_type=34))
    with freeze_time(T0):
        assert emitir_pendiente(nota.id, nx.tenant) == 'enviado'

    # un reintento manual posterior reutiliza esa misma nota, sin duplicar
    nota.refresh_from_db()
    assert nota.encf_number == 'E340000000006' and _notas(comprobante).count() == 1
    resultado = NexConnectProvider(nx.tenant).cancel_invoice(comprobante, 'otra vez')
    assert resultado['created'] is False and _notas(comprobante).count() == 1


def test_e34_no_se_reescribe_si_ya_tiene_id_de_nexconnect(nx, comprobante, cobro):
    _enviar_original(comprobante)
    nx.responder(_ok(ncf='E340000000004', ecf_type=34))
    NexConnectProvider(nx.tenant).cancel_invoice(comprobante, 'Error de digitación')
    manual = _notas(comprobante).get()
    antes = (manual.origin, manual.status, manual.notes)

    nota = anular_comprobante_de_cobro(cobro, 'Pago duplicado', nx.tenant)

    nota.refresh_from_db()
    assert nota.pk == manual.pk and (nota.origin, nota.status, nota.notes) == antes


def test_e34_aceptada_deja_el_original_anulado(nx, con_intento, cobro):
    with freeze_time(T0):
        nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    _enviar_original(con_intento)
    nx.responder(_ok(ncf='E340000000005', ecf_type=34, status='accepted'))

    with freeze_time(T0):
        assert emitir_pendiente(nota.id, nx.tenant) == 'enviado'

    nota.refresh_from_db()
    con_intento.refresh_from_db()
    assert nota.status == 'accepted'
    assert con_intento.status == 'cancelled'


# --- M1: una fila en cola no se envía por fuera del protocolo de la cola ---------------------------

def _emitir_a_mano(nx, invoice):
    from apps.billing import views

    from .test_nexconnect_invoice_flow import call, make_user

    with mock.patch.object(views, 'current_tenant', return_value=nx.tenant), \
            mock.patch.object(views.InvoiceViewSet, 'get_object', return_value=invoice):
        return call(views.InvoiceViewSet, {'post': 'emit'}, user=make_user(), pk=str(invoice.id))


def test_emitir_a_mano_un_reverso_con_el_original_en_transito_no_envia(nx, con_intento, cobro):
    nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    session = nx.responder(_ok(ncf='E340000000005', ecf_type=34))

    respuesta = _emitir_a_mano(nx, nota)

    assert respuesta.status_code == 400, respuesta.data
    assert session.calls == []
    nota.refresh_from_db()
    assert nota.status == 'queued' and nota.emit_attempts == 0


def test_emitir_a_mano_un_reverso_con_el_original_rechazado_cancela_la_nota(nx, con_intento, cobro):
    nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    Invoice.objects.filter(pk=con_intento.pk).update(status='rejected')
    session = nx.responder(_ok(ncf='E340000000005', ecf_type=34))

    respuesta = _emitir_a_mano(nx, nota)

    assert respuesta.status_code == 400, respuesta.data
    assert session.calls == []
    nota.refresh_from_db()
    assert nota.status == 'cancelled'


def test_emitir_a_mano_un_reverso_con_el_original_aceptado_lo_envia(nx, con_intento, cobro):
    nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    _enviar_original(con_intento)
    nx.responder(_ok(ncf='E340000000005', ecf_type=34))

    respuesta = _emitir_a_mano(nx, nota)

    assert respuesta.status_code == 200, respuesta.data
    nota.refresh_from_db()
    assert nota.encf_number == 'E340000000005' and nota.emit_attempts == 1


def test_submit_heredado_rechaza_una_fila_en_cola(nx, comprobante):
    from apps.billing import views

    from .test_nexconnect_invoice_flow import call, make_user

    session = nx.responder(_ok())
    with mock.patch.object(views, 'current_tenant', return_value=nx.tenant):
        respuesta = call(views.ECFProviderViewSet, {'post': 'submit_invoice'}, user=make_user(),
                         data={'invoice_id': str(comprobante.id)})

    assert respuesta.status_code == 400, respuesta.data
    assert session.calls == []
    comprobante.refresh_from_db()
    assert comprobante.status == 'queued' and comprobante.emit_attempts == 0


def test_cancel_heredado_no_envia_la_nota_de_reverso_en_cola(nx, comprobante, cobro):
    _enviar_original(comprobante)
    nota = anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    session = nx.responder(_ok(ncf='E340000000005', ecf_type=34))

    resultado = NexConnectProvider(nx.tenant).cancel_invoice(comprobante, 'Otra razón')

    assert session.calls == []
    assert resultado['credit_note_id'] == str(nota.id) and resultado['created'] is False
    nota.refresh_from_db()
    assert nota.status == 'queued' and nota.emit_attempts == 0


def test_reverso_con_otro_error_de_base_de_datos_no_se_trata_como_candado(nx, comprobante, cobro):
    """Solo el 55P03 (fila tomada) significa «en tránsito»; cualquier otro error operacional sube."""
    from django.db import OperationalError

    real = Invoice.objects.select_for_update

    def falso(*args, **kwargs):
        if kwargs.get('nowait'):
            raise OperationalError('server closed the connection unexpectedly')
        return real(*args, **kwargs)

    with mock.patch.object(Invoice.objects, 'select_for_update', side_effect=falso), \
            pytest.raises(OperationalError):
        anular_comprobante_de_cobro(cobro, 'x', nx.tenant)
    assert not _notas(comprobante).exists()
