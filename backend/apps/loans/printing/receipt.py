"""Recibo de pago: media carta (oficina) y ticket de 80 mm."""
import logging

from django.utils import timezone

from apps.core.printing.context import letterhead
from apps.core.printing.render import render_pdf
from apps.loans.models_impresiones import ImpresionDocumento
from apps.loans.printing import loan_status_label, nota_de_reparto
from apps.loans.printing.impresiones import etiqueta_copia, imprimir_registrado
from apps.loans.services.payment_allocation import politica_actual
from apps.loans.services.payment_summary import balance_de_capital

logger = logging.getLogger(__name__)

PAYMENT_METHOD_LABELS = {
    'cash': 'Efectivo',
    'check': 'Cheque',
    'bank_transfer': 'Transferencia',
    'card': 'Tarjeta',
    'mobile_payment': 'Pago Móvil',
}

VOID_LABELS = {'reversed': 'REVERSADO', 'cancelled': 'ANULADO'}

TEMPLATES = {
    'media-carta': 'printing/loans/receipt_half_letter.html',
    'ticket': 'printing/loans/receipt_ticket.html',
}


def _zero(money) -> bool:
    return not money or money.amount <= 0


def _lines(payment) -> list[dict]:
    """Filas del desglose: por cuota y concepto, o los totales del pago si no hay cronograma."""
    allocations = list(
        payment.allocations.select_related('schedule').order_by('schedule__installment_number', 'created_at')
    )
    if not allocations:
        return [
            {'title': 'Capital pagado', 'desc': 'Reduce el principal del préstamo', 'amount': payment.principal_paid},
            {'title': 'Interés pagado', 'desc': 'Componente financiero aplicado', 'amount': payment.interest_paid},
            {'title': 'Mora pagada', 'desc': 'Cargo por atraso cubierto', 'amount': payment.late_fee_paid},
        ]
    lines = []
    for a in allocations:
        n = a.schedule.installment_number
        if a.kind == 'abono':
            lines.append({
                'title': 'Abono a capital',
                'desc': f'Reduce las últimas cuotas (cuota {n})',
                'amount': a.principal_paid,
            })
            if not _zero(a.interest_waived):
                lines.append({
                    'title': f'Cuota {n} · interés condonado',
                    'desc': 'No se cobra por el abono',
                    'amount': a.interest_waived,
                })
            continue
        if not _zero(a.late_fee_paid):
            lines.append({'title': f'Cuota {n} · mora', 'desc': 'Cargo por atraso cubierto', 'amount': a.late_fee_paid})
        if not _zero(a.interest_paid):
            lines.append({
                'title': f'Cuota {n} · interés',
                'desc': 'Componente financiero aplicado',
                'amount': a.interest_paid,
            })
        if not _zero(a.principal_paid):
            lines.append({
                'title': f'Cuota {n} · capital',
                'desc': 'Reduce el principal del préstamo',
                'amount': a.principal_paid,
            })
    return lines


def fiscal_context(payment) -> dict | None:
    """Bloque fiscal del recibo: `None` si el cobro no tiene comprobante (p. ej. capital puro).

    `aceptado`: e-NCF, código de seguridad y QR de consulta; `anulado`: el comprobante ya no es vigente (cobro
    revertido con nota aceptada o comprobante cancelado); `en_proceso`: aún sin e-NCF aceptado (en cola,
    enviado o rechazado a la espera de reemisión). El QR va incrustado (sin llamadas de red).
    """
    import base64
    import io

    import qrcode

    from apps.billing.services.cobro_ecf import comprobante_fiscal_de

    fiscal = comprobante_fiscal_de(payment)
    if fiscal is None or fiscal['status'] == 'draft':
        return None
    nota = fiscal['nota_credito']
    # Un cobro revertido cuya nota sigue en cola muestra el original como aceptado hasta que la nota se acepta.
    anulado = fiscal['status'] == 'cancelled' or (nota is not None and nota['status'] in ('accepted', 'conditionally_accepted'))
    contexto = {
        'estado': 'en_proceso', 'encf': fiscal['encf_number'], 'codigo_seguridad': fiscal['security_code'],
        'url_consulta': fiscal['url_consulta'], 'qr_data_uri': None,
    }
    if anulado:
        contexto['estado'] = 'anulado'
        contexto['url_consulta'] = None
    elif fiscal['status'] in ('accepted', 'conditionally_accepted'):
        contexto['estado'] = 'aceptado'
        if fiscal['url_consulta']:
            qr = qrcode.QRCode(box_size=6, border=1, error_correction=qrcode.constants.ERROR_CORRECT_M)
            qr.add_data(fiscal['url_consulta'])
            qr.make(fit=True)
            salida = io.BytesIO()
            qr.make_image(fill_color='black', back_color='white').save(salida, format='PNG')
            contexto['qr_data_uri'] = 'data:image/png;base64,' + base64.b64encode(salida.getvalue()).decode()
    return contexto


def _fiscal_sin_fallar(payment) -> dict | None:
    """`fiscal_context` sin bloquear el recibo: si algo fiscal falla, sale sin bloque fiscal y se registra."""
    try:
        return fiscal_context(payment)
    except Exception:
        logger.exception('No se pudo armar el bloque del comprobante fiscal del recibo %s', payment.pk)
        return None


def receipt_context(payment, copia_n: int = 0, de_soporte: bool = False) -> dict:
    from django.db import connection

    loan = payment.loan
    customer = loan.customer
    schedule = payment.schedule
    _antes, nuevo_balance = balance_de_capital(payment)
    atendio = ''
    if payment.created_by_id:
        atendio = payment.created_by.get_full_name() or payment.created_by.get_username()
    return {
        'lh': letterhead(connection.tenant),
        'doc_type': 'Recibo',
        'doc_number': payment.payment_number,
        'payment': payment,
        'moneda': payment.amount.currency.code,
        'customer_name': customer.get_full_name(),
        'customer_id_number': customer.id_number or '',
        'customer_phone': customer.phone or '',
        'loan': loan,
        'method': PAYMENT_METHOD_LABELS.get(payment.payment_method, payment.payment_method or 'N/A'),
        'reference': payment.reference_number or 'N/A',
        'installment': (
            f'{schedule.installment_number} de {loan.payment_schedules.count()}' if schedule else 'Aplicación general'
        ),
        'loan_status': loan_status_label(loan),
        'lines': _lines(payment),
        'new_balance': nuevo_balance,
        'balance_paid_off': nuevo_balance <= 0,
        'total_paid': loan.total_paid,
        'total_interest_paid': loan.total_interest_paid,
        'allocation_note': nota_de_reparto(politica_actual()),
        'served_by': atendio,
        'void_label': VOID_LABELS.get(payment.status, ''),
        'void_date': timezone.localtime(payment.reversed_at) if payment.reversed_at else None,
        'copia_n': copia_n,
        'copia_label': etiqueta_copia(copia_n),
        'de_soporte': de_soporte,
        'fiscal': _fiscal_sin_fallar(payment),
    }


def render_receipt(payment, formato: str = 'media-carta', copia_n: int = 0, de_soporte: bool = False) -> bytes:
    """`copia_n` >= 1: reimpresión (marca «COPIA N»); 0, el original. Sin registrar la impresión."""
    if formato not in TEMPLATES:
        raise ValueError(f'Formato de recibo no válido: {formato!r}')
    context = receipt_context(payment, copia_n, de_soporte)
    if formato == 'ticket':
        context['doc_type'] = 'Recibo de pago'  # el ticket no tiene el ancho del membrete de media carta
    return render_pdf(TEMPLATES[formato], context)


def print_receipt(payment, formato: str, usuario) -> bytes:
    """El recibo que sale a pantalla o a descarga: registra la impresión y marca las copias."""
    return imprimir_registrado(
        ImpresionDocumento.Tipo.RECIBO, payment.pk, formato, usuario,
        lambda copia_n: render_receipt(
            payment, formato, copia_n, de_soporte=bool(getattr(usuario, 'is_superuser', False))
        ),
    )
