"""Comprobante fiscal (e-CF) de cada cobro: se encola en la misma transacción del cobro.

Solo se factura el interés y la mora efectivamente cobrados; nunca el capital ni lo condonado.
Este módulo no envía nada: crea el `Invoice` en cola (`queued`) y, si ya toca enviarlo, agenda la tarea
al confirmarse la transacción del cobro (el barrido de `billing.sweep_ecf_queue` es la red de seguridad).
"""
import logging
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from datetime import timezone as dt_timezone
from decimal import Decimal

from django.db import OperationalError, transaction
from django.utils import timezone

from apps.tenants.timezones import tenant_zone

from . import solo_digitos
from .conciliacion import comprobantes_vivos_del_cobro

logger = logging.getLogger(__name__)

ZERO = Decimal('0.00')
MONEDA_FACTURABLE = 'DOP'


@dataclass(frozen=True)
class Concepto:
    codigo: str          # 'interes' | 'mora'
    campo: str           # atributo en PaymentAllocation y LoanPayment
    descripcion: str     # plantilla con {numero}
    itbis_rate: str      # '0' = exento
    fundamento: str


CONCEPTOS: tuple[Concepto, ...] = (
    Concepto('interes', 'interest_paid', 'Intereses préstamo {numero}', '0', 'DGII CA4504 / CA3311'),
    Concepto('mora', 'late_fee_paid', 'Mora préstamo {numero}', '0', 'DGII, hilo «capital, interés y mora»'),
)

FORMA_PAGO = {'cash': '01', 'check': '02', 'bank_transfer': '02', 'card': '03', 'mobile_payment': '08'}


def montos_facturables(payment) -> dict[str, Decimal]:
    """Monto a facturar por concepto: Σ de las líneas del reparto o, sin líneas, los totales del pago."""
    lineas = list(payment.allocations.all())
    montos = {}
    for concepto in CONCEPTOS:
        if lineas:
            total = sum((getattr(ln, concepto.campo).amount for ln in lineas), ZERO)
        else:
            total = getattr(payment, concepto.campo).amount
        montos[concepto.codigo] = total
    return montos


def tipo_ecf(customer) -> str:
    return '31' if customer.id_type == 'rnc' else '32'


def proximo_envio(tenant, ahora: datetime) -> datetime:
    """Cuándo se intenta enviar: ya, o la próxima hora de cierre del tenant (estrictamente futura)."""
    if tenant.ecf_modo_emision != 'cierre_dia':
        return ahora
    zona = tenant_zone(tenant)
    local = ahora.astimezone(zona)
    dia = local.date()
    cierre = datetime.combine(dia, tenant.ecf_hora_cierre, tzinfo=zona)
    if cierre <= local:
        cierre = datetime.combine(dia + timedelta(days=1), tenant.ecf_hora_cierre, tzinfo=zona)
    return cierre.astimezone(dt_timezone.utc)


def _identificacion(customer) -> str:
    if customer.id_type in ('rnc', 'cedula'):
        return solo_digitos(customer.id_number)[:11]
    return ''


def agendar_envio(invoice, tenant) -> None:
    """Encola la tarea de envío al confirmarse la transacción en curso.

    Sin broker (Redis caído) no espera ni reintenta (`retry=False`) y el fallo sólo se registra: la transacción
    ya se confirmó y la fila sigue vencida en la cola, así que el barrido la envía en menos de 5 minutos.
    """
    from apps.billing.tasks import emit_queued_invoice

    schema_name, invoice_id = tenant.schema_name, str(invoice.id)

    def _agendar():
        try:
            emit_queued_invoice.apply_async(args=(schema_name, invoice_id), retry=False)
        except Exception:
            logger.exception('No se pudo agendar el envío del e-CF %s (lo recoge el barrido)', invoice_id)

    transaction.on_commit(_agendar)


def candado_ocupado(error: OperationalError) -> bool:
    """Si el `OperationalError` es el de `select_for_update(nowait=True)` con la fila tomada (55P03)."""
    return getattr(error.__cause__, 'pgcode', None) == '55P03'


MOTIVOS = {
    'emision_apagada': 'La emisión automática de comprobantes está apagada.',
    'aun_no_activa': 'El cobro es anterior a la activación de la emisión automática.',
    'no_completado': 'El cobro no está completado.',
    'otra_moneda': 'El cobro es en otra moneda: el comprobante se emite a mano.',
    'sin_interes_ni_mora': 'El cobro no tiene interés ni mora: el capital no se factura.',
    'ya_facturado': 'El cobro ya tiene un comprobante que no es el automático (hecho a mano).',
}


def motivo_sin_comprobante(payment, tenant, *, ahora=None, ignorar_desde=False) -> str | None:
    """Por qué el cobro no genera comprobante (clave de `MOTIVOS`), o `None` si genera.

    Fuente única de los requisitos de `encolar_comprobante_de_cobro`. `ignorar_desde` salta solo la regla
    de `ecf_auto_desde` (generación manual de un cobro anterior a la activación).
    """
    ahora = ahora or timezone.now()
    if not tenant.ecf_auto_emision:
        return 'emision_apagada'
    if not ignorar_desde and (tenant.ecf_auto_desde is None or ahora < tenant.ecf_auto_desde):
        return 'aun_no_activa'
    if payment.status != 'completed':
        return 'no_completado'
    if payment.amount.currency.code != MONEDA_FACTURABLE:
        return 'otra_moneda'
    if not any(m > 0 for m in montos_facturables(payment).values()):
        return 'sin_interes_ni_mora'
    # Cubierto por un comprobante vivo de otro origen (p. ej. hecho a mano): no se duplica. El de origen
    # `cobro` no cuenta aquí: `encolar_comprobante_de_cobro` lo devuelve (idempotente).
    if comprobantes_vivos_del_cobro(payment).exclude(origin='cobro').exists():
        return 'ya_facturado'
    return None


def encolar_comprobante_de_cobro(payment, tenant=None, *, ignorar_desde: bool = False):
    """Crea el `Invoice` en cola del cobro `payment` (idempotente). `None` si no corresponde.

    `ignorar_desde` salta solo la regla de `ecf_auto_desde`; el resto de los requisitos se mantiene.
    """
    from apps.billing.models import Invoice, InvoiceItem

    if tenant is None:
        from django.db import connection
        tenant = connection.tenant
    ahora = timezone.now()
    if motivo_sin_comprobante(payment, tenant, ahora=ahora, ignorar_desde=ignorar_desde) is not None:
        return None
    montos = montos_facturables(payment)

    vivo = Invoice.objects.filter(payment=payment, origin='cobro').exclude(status='cancelled').first()
    if vivo is not None:
        return vivo

    loan = payment.loan
    customer = loan.customer
    hoy: date = ahora.astimezone(tenant_zone(tenant)).date()
    invoice = Invoice.objects.create(
        origin='cobro',
        status='queued',
        loan=loan,
        payment=payment,
        customer=customer,
        ecf_type=tipo_ecf(customer),
        issue_date=hoy,
        payment_method=FORMA_PAGO.get(payment.payment_method, '01'),
        emisor_rnc=solo_digitos(tenant.tax_id)[:11],
        emisor_razon_social=(tenant.business_name or tenant.name or '')[:255],
        comprador_rnc=_identificacion(customer),
        comprador_razon_social=customer.get_full_name()[:255],
        next_attempt_at=proximo_envio(tenant, ahora),
    )
    numero = 0
    for concepto in CONCEPTOS:
        monto = montos[concepto.codigo]
        if monto <= 0:
            continue
        numero += 1
        InvoiceItem.objects.create(
            invoice=invoice,
            line_number=numero,
            description=concepto.descripcion.format(numero=loan.loan_number),
            quantity=1,
            unit_price=monto,
            itbis_rate=concepto.itbis_rate,
        )
    invoice.recalculate_totals()
    if invoice.next_attempt_at <= ahora:
        agendar_envio(invoice, tenant)
    return invoice


def encolar_sin_fallar(payment, tenant=None) -> None:
    """`encolar_comprobante_de_cobro` en un savepoint propio: lo fiscal nunca hace fallar el cobro.

    Si falla, se registra y el cobro sigue; la conciliación (`cobros_sin_comprobante`) lo lista para generarlo.
    """
    try:
        with transaction.atomic():
            encolar_comprobante_de_cobro(payment, tenant)
    except Exception:
        logger.exception('No se pudo encolar el comprobante e-CF del pago %s', payment.pk)


def anular_comprobante_de_cobro(payment, motivo: str, tenant=None):
    """Reverso de un cobro: anula el comprobante vivo del cobro o encola la nota de crédito (E34) que lo acredita.

    - sin comprobante vivo: `None`;
    - rechazado, o en cola sin ningún intento de envío (nunca llegó a la DGII): pasa a `cancelled` y se devuelve el mismo;
    - ya enviado o aceptado, o en cola con intentos hechos (puede existir ya en NexConnect): se encola una E34 por el total (`origin='reverso'`) y se devuelve; si ya hay una
      nota viva para ese comprobante, se devuelve esa;
    - bloqueado por un envío en curso: no espera el candado; se trata como en tránsito (E34 en cola).

    Busca el comprobante directo por el cobro, sin mirar la configuración de emisión automática: un reverso
    debe acreditar lo ya emitido aunque el tenant haya apagado la emisión después. No llama a la red; debe
    correr dentro de la transacción del reverso (orden de bloqueos: préstamo → pago → factura).
    """
    from apps.billing.models import Invoice

    if tenant is None:
        from django.db import connection
        tenant = connection.tenant
    with transaction.atomic():
        try:
            # Sin esperar: la cola retiene el candado del original durante la llamada a NexConnect.
            with transaction.atomic():
                original = (
                    Invoice.objects.select_for_update(nowait=True)
                    .filter(payment=payment, origin='cobro')
                    .exclude(status='cancelled')
                    .order_by('created_at')
                    .first()
                )
        except OperationalError as error:
            if not candado_ocupado(error):
                raise
            # Bloqueado por un envío en curso: está en tránsito. Se encola la E34, que espera a que se resuelva.
            original = (
                Invoice.objects.filter(payment=payment, origin='cobro')
                .exclude(status='cancelled').order_by('created_at').first()
            )
            if original is None:
                return None
            return nota_de_reverso_en_cola(original, motivo, tenant)
        if original is None:
            return None
        # En cola con intentos hechos puede existir ya en NexConnect: se trata como en tránsito (sigue
        # reintentando con su misma clave) y se acredita con una E34 que espera a que se resuelva.
        if original.status == 'rejected' or (original.status == 'queued' and original.emit_attempts == 0):
            original.status = 'cancelled'
            original.next_attempt_at = None
            original.save(update_fields=['status', 'next_attempt_at', 'updated_at'])
            return original

        return nota_de_reverso_en_cola(original, motivo, tenant)


LIMITE_REVERSOS_POR_BARRIDO = 100


def acreditar_cobros_revertidos(tenant, limite: int = LIMITE_REVERSOS_POR_BARRIDO) -> int:
    """Paso del barrido: cobros revertidos cuyo comprobante sigue vivo sin nada que lo acredite.

    Ocurre cuando el paso fiscal del reverso falló (solo quedó el log). Para cada comprobante de origen `cobro`
    no anulado ni rechazado de un pago `reversed`, sin nota de reverso (de cualquier estado: una rechazada se
    reemite a mano, no aquí) ni nota de anulación viva, repite `anular_comprobante_de_cobro` (idempotente).
    Bloquea el pago antes que la factura (orden préstamo → pago → factura). Devuelve cuántos acreditó.
    """
    from django.db.models import Exists, OuterRef

    from apps.billing.models import Invoice
    from apps.loans.models import LoanPayment

    from .nexconnect.provider import CREDIT_NOTE_TYPE, DEAD_NOTE_STATUSES

    notas = Invoice.objects.filter(reference_invoice=OuterRef('pk'), ecf_type=CREDIT_NOTE_TYPE)
    pagos = list(
        Invoice.objects.filter(origin='cobro', payment__status='reversed')
        .exclude(status__in=('cancelled', 'rejected'))
        .exclude(Exists(notas.filter(origin='reverso')))
        .exclude(Exists(notas.exclude(status__in=DEAD_NOTE_STATUSES)))
        .order_by('created_at')
        .values_list('payment_id', flat=True)[:limite]
    )
    hechos = 0
    for payment_id in dict.fromkeys(pagos):
        try:
            with transaction.atomic():
                pago = LoanPayment.objects.select_for_update().filter(pk=payment_id, status='reversed').first()
                if pago is None:
                    continue
                if anular_comprobante_de_cobro(pago, pago.reversal_reason or 'Reverso del cobro', tenant):
                    hechos += 1
        except Exception:
            logger.exception('No se pudo acreditar el comprobante del cobro revertido %s', payment_id)
    return hechos


def nota_de_reverso_en_cola(original, motivo, tenant):
    """La E34 de reverso de `original` en la cola: reutiliza cualquier nota viva o crea una nueva.

    Debe correr dentro de una transacción con `original` bloqueado (la comparten el reverso del cobro y la
    reemisión de una nota de reverso rechazada).
    """
    from .nexconnect.provider import NexConnectProvider, nexconnect_invoice_id

    # Cualquier nota de anulación viva, sea cual sea su origen (p. ej. una anulación manual en curso).
    nota = NexConnectProvider._live_cancellation_note(original)
    ahora = timezone.now()
    if nota is not None:
        if nota.status != 'queued' and not nexconnect_invoice_id(nota):
            # Anulación manual cuyo envío falló: sigue viva pero nadie la enviaría. Pasa a la cola con
            # el mismo cuerpo (no se tocan fecha, motivo ni líneas) y se cuenta como ya intentada, para
            # que la cola conserve su `issue_date` y la misma Idempotency-Key.
            nota.origin = 'reverso'
            nota.status = 'queued'
            nota.emit_attempts = max(nota.emit_attempts, 1)
            nota.next_attempt_at = proximo_envio(tenant, ahora)
            nota.save(update_fields=['origin', 'status', 'emit_attempts', 'next_attempt_at', 'updated_at'])
            if nota.next_attempt_at <= ahora:
                agendar_envio(nota, tenant)
        return nota
    nota = NexConnectProvider._build_cancellation_note(
        original, motivo, origin='reverso', status='queued',
        next_attempt_at=proximo_envio(tenant, ahora),
    )
    if nota.next_attempt_at <= ahora:
        agendar_envio(nota, tenant)
    return nota


class CancelacionNoAplica(Exception):
    """El comprobante no se puede cancelar; `code` distingue el motivo para la UI."""

    def __init__(self, mensaje: str, code: str):
        super().__init__(mensaje)
        self.code = code


SOLO_EN_COLA = 'Solo se puede cancelar un comprobante en cola.'
ENVIO_EN_CURSO = 'El comprobante se está enviando ahora mismo; inténtalo de nuevo en un momento.'
FALTA_CONFIRMAR = ('Este comprobante pudo haber llegado a NexConnect o acredita un comprobante ya emitido: '
                   'para cancelarlo hay que confirmar e indicar el motivo.')


def requiere_confirmacion(invoice) -> bool:
    """Cancelar pide confirmación y motivo si ya hubo intentos de envío o si es una nota de reverso.

    Con intentos hechos el documento puede existir ya en NexConnect (la respuesta se perdió, o un 409): al
    cancelarlo aquí deja de seguirse. Una nota de reverso acredita un comprobante ya emitido: sin ella, ese
    comprobante queda sin anular y hay que anularlo a mano.
    """
    return invoice.emit_attempts > 0 or invoice.origin == 'reverso'


def cancelar_en_cola(invoice, motivo: str = '', *, confirmar: bool = False, usuario=None):
    """Saca de la cola un comprobante que no avanza (p. ej. un 409 o un proveedor que se va a cambiar).

    Solo para filas `queued`. Si `requiere_confirmacion`, exige `confirmar` y un `motivo`, que queda en
    `last_error` junto al último error. No llama a la red y no espera el candado de un envío en curso. Al
    cancelar un comprobante de cobro, sus notas de reverso en cola que nunca se enviaron se cancelan también
    (ya no hay nada que acreditar); el cobro vuelve a «sin comprobante» si sigue completado.
    """
    from apps.billing.models import Invoice

    motivo = (motivo or '').strip()
    with transaction.atomic():
        try:
            with transaction.atomic():
                actual = Invoice.objects.select_for_update(nowait=True).filter(pk=invoice.pk).first()
        except OperationalError as error:
            if not candado_ocupado(error):
                raise
            raise CancelacionNoAplica(ENVIO_EN_CURSO, 'envio_en_curso') from error
        if actual is None or actual.status != 'queued':
            raise CancelacionNoAplica(SOLO_EN_COLA, 'no_en_cola')
        if requiere_confirmacion(actual):
            if not confirmar or not motivo:
                raise CancelacionNoAplica(FALTA_CONFIRMAR, 'requiere_confirmacion')
        partes = ['Cancelado a mano' + (f': {motivo}' if motivo else '') + '.']
        if actual.last_error:
            partes.append(f'Último error: {actual.last_error}')
        actual.status = 'cancelled'
        actual.next_attempt_at = None
        actual.last_error = ' '.join(partes)
        actual.save(update_fields=['status', 'next_attempt_at', 'last_error', 'updated_at'])
        if actual.origin == 'cobro':
            notas = Invoice.objects.select_for_update(skip_locked=True).filter(
                reference_invoice=actual, origin='reverso', status='queued', emit_attempts=0)
            for nota in notas:
                _cancelar(nota)
        logger.warning('e-CF en cola %s cancelado a mano por %s (intentos: %s, origen: %s): %s',
                       actual.id, getattr(usuario, 'pk', None), actual.emit_attempts, actual.origin,
                       motivo or 'sin motivo')
        return actual


class ReemisionNoAplica(Exception):
    """El comprobante no se puede reemitir (no es un rechazado de cobro, o el cobro ya no genera)."""


@dataclass(frozen=True)
class SinReemision:
    """Reemitir ya no tiene objeto: el rechazado se canceló (sale de «con problemas») y `mensaje` dice por qué."""
    invoice: object
    mensaje: str


SIN_OBJETO_REVERTIDO = 'El cobro fue revertido: el comprobante rechazado se canceló y no hace falta reemitirlo.'
SIN_OBJETO_A_MANO = 'El cobro ya tiene un comprobante hecho a mano: el rechazado se canceló.'
SIN_OBJETO_ORIGINAL = ('El comprobante original ya está anulado o rechazado: la nota de crédito rechazada se '
                       'canceló y no hace falta reemitirla.')


def reemitir(invoice, tenant=None):
    """Reemite un comprobante rechazado: de un cobro (factura nueva) o de un reverso (nueva E34 del mismo original).

    Cancela el rechazado y encola el nuevo, que se intenta enviar de inmediato (`next_attempt_at = ahora`), sin
    esperar al cierre del día. Todo ocurre en una transacción: si no se puede, el rechazado queda como estaba y se
    lanza `ReemisionNoAplica`. El de cobro toma los datos frescos del cliente (p. ej. la cédula corregida).

    Si ya no hay nada que reemitir (cobro revertido o cubierto por una factura a mano; nota cuyo original ya está
    anulado o rechazado), cancela el rechazado y devuelve `SinReemision` con el motivo.
    """
    from apps.billing.models import Invoice

    if tenant is None:
        from django.db import connection
        tenant = connection.tenant
    with transaction.atomic():
        # Mismo orden de bloqueos que `anular_comprobante_de_cobro`: primero el original, luego la nota.
        referencia = Invoice.objects.filter(pk=invoice.pk).values_list('origin', 'reference_invoice_id').first()
        original = None
        if referencia and referencia[0] == 'reverso' and referencia[1] is not None:
            original = Invoice.objects.select_for_update().filter(pk=referencia[1]).first()
        actual = Invoice.objects.select_for_update().get(pk=invoice.pk)
        if actual.status != 'rejected' or actual.origin not in ('cobro', 'reverso'):
            raise ReemisionNoAplica('Solo se puede reemitir un comprobante de cobro o de reverso rechazado.')
        if actual.origin == 'cobro':
            nuevo = _reemitir_de_cobro(actual, tenant)
        else:
            nuevo = _reemitir_reverso(actual, original, tenant)
        if isinstance(nuevo, SinReemision):
            return nuevo
        ahora = timezone.now()
        if nuevo.next_attempt_at is None or nuevo.next_attempt_at > ahora:
            nuevo.next_attempt_at = ahora
            nuevo.save(update_fields=['next_attempt_at', 'updated_at'])
            agendar_envio(nuevo, tenant)
        return nuevo


def _cancelar(invoice):
    invoice.status = 'cancelled'
    invoice.next_attempt_at = None
    invoice.save(update_fields=['status', 'next_attempt_at', 'updated_at'])


def _reemitir_de_cobro(rechazado, tenant):
    if rechazado.payment_id is None:
        raise ReemisionNoAplica('El comprobante no tiene cobro asociado.')
    pago = rechazado.payment
    if pago.status != 'completed':
        _cancelar(rechazado)
        return SinReemision(rechazado, SIN_OBJETO_REVERTIDO)
    if comprobantes_vivos_del_cobro(pago).exclude(origin='cobro').exists():
        _cancelar(rechazado)
        return SinReemision(rechazado, SIN_OBJETO_A_MANO)
    _cancelar(rechazado)
    nuevo = encolar_comprobante_de_cobro(rechazado.payment, tenant, ignorar_desde=True)
    if nuevo is None:
        motivo = motivo_sin_comprobante(rechazado.payment, tenant, ignorar_desde=True)
        raise ReemisionNoAplica(MOTIVOS.get(motivo, 'El cobro ya no genera comprobante.'))
    return nuevo


def _reemitir_reverso(rechazada, original, tenant):
    from .ecf_provider import CANCELLABLE_STATUSES
    from .nexconnect.provider import NexConnectProvider

    if original is None or original.pk != rechazada.reference_invoice_id:
        raise ReemisionNoAplica('El comprobante original ya no se puede anular.')
    if original.status in ('cancelled', 'rejected'):
        _cancelar(rechazada)
        return SinReemision(rechazada, SIN_OBJETO_ORIGINAL)
    if original.status not in CANCELLABLE_STATUSES:
        raise ReemisionNoAplica('El comprobante original ya no se puede anular.')
    if NexConnectProvider._live_cancellation_note(original) is not None:
        raise ReemisionNoAplica('El comprobante original ya tiene otra nota de anulación en curso.')
    _cancelar(rechazada)
    motivo = NexConnectProvider.cancellation_reason(rechazada.notes) or 'Reverso del cobro'
    return nota_de_reverso_en_cola(original, motivo, tenant)


def comprobante_fiscal_de(payment) -> dict | None:
    """Datos fiscales del cobro para el detalle y el recibo, o `None` si no tiene comprobante.

    El comprobante más reciente de origen `cobro` (vivo, o el cancelado si no hay vivo y tiene nota de crédito);
    si no hay ninguno de ese origen, una factura hecha a mano viva enlazada al cobro (es su comprobante real).
    `nota_credito` es la nota de anulación asociada al original, sea cual sea su origen.
    """
    from apps.billing.models import Invoice

    from .consulta_dgii import url_consulta
    from .nexconnect.provider import NexConnectProvider

    vivos = comprobantes_vivos_del_cobro(payment)
    invoice = vivos.filter(origin='cobro').order_by('-created_at').first()
    nota = None
    if invoice is None:
        for cancelado in Invoice.objects.filter(payment=payment, origin='cobro', status='cancelled').order_by('-created_at'):
            nota = NexConnectProvider._live_cancellation_note(cancelado)
            if nota is not None:
                invoice = cancelado
                break
    if invoice is None:
        invoice = vivos.exclude(origin='cobro').order_by('-created_at').first()
    if invoice is None:
        return None
    if nota is None:
        nota = NexConnectProvider._live_cancellation_note(invoice)
    return {
        'id': str(invoice.id),
        'ecf_type': invoice.ecf_type,
        'encf_number': invoice.encf_number,
        'status': invoice.status,
        'status_display': invoice.get_status_display(),
        'security_code': invoice.security_code,
        'total': f'{invoice.total.amount:.2f}',
        'url_consulta': url_consulta(invoice),
        'nota_credito': None if nota is None else {
            'id': str(nota.id), 'encf_number': nota.encf_number, 'status': nota.status,
        },
    }
