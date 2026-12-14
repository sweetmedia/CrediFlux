"""Comprobante de desembolso (ticket de 80 mm o carta) con lo que el préstamo registra: monto, cuotas, primera fecha, tasa."""
from decimal import Decimal

from django.db import connection

from apps.core.printing.context import letterhead
from apps.core.printing.render import render_pdf
from apps.loans.printing import (
    FREQUENCY_LABELS,
    INTEREST_TYPE_LABELS,
    LOAN_TYPE_LABELS,
    moneda_prestamo,
)

TEMPLATES = {
    'ticket': 'printing/loans/disbursement_ticket.html',
    'carta': 'printing/loans/disbursement_letter.html',
}


def disbursement_context(loan) -> dict:
    customer = loan.customer
    schedules = list(loan.payment_schedules.order_by('installment_number'))
    first = loan.first_payment_date or (schedules[0].due_date if schedules else None)
    return {
        'lh': letterhead(connection.tenant),
        'doc_type': 'Comprobante de desembolso',
        'doc_number': loan.loan_number,
        'loan': loan,
        'moneda': moneda_prestamo(loan),
        'customer_name': customer.get_full_name(),
        'customer_id_number': customer.id_number or '',
        'type': LOAN_TYPE_LABELS.get(loan.loan_type, loan.loan_type),
        'principal': loan.principal_amount,
        'disbursement_date': loan.disbursement_date,
        'installments': len(schedules),
        'payment_amount': loan.payment_amount,
        'frequency': FREQUENCY_LABELS.get(loan.payment_frequency, ''),
        'first_payment_date': first,
        'monthly_rate': f'{Decimal(str(loan.interest_rate)):.2f}',
        'interest_type': INTEREST_TYPE_LABELS.get(loan.interest_type, ''),
    }


def render_disbursement(loan, formato: str = 'ticket') -> bytes:
    if formato not in TEMPLATES:
        raise ValueError(f'Formato de desembolso no válido: {formato!r}')
    return render_pdf(TEMPLATES[formato], disbursement_context(loan))
