"""Tabla de amortización de un préstamo (carta, o ticket de 80 mm con fecha y cuota): se entrega al desembolsar."""
from decimal import Decimal

from django.db import connection
from django.utils import timezone

from apps.core.printing.context import letterhead
from apps.core.printing.render import render_pdf
from apps.loans.printing import (
    FREQUENCY_LABELS,
    INTEREST_TYPE_LABELS,
    LOAN_TYPE_LABELS,
    moneda_prestamo,
)
from apps.tenants.currency import simbolo_moneda

TEMPLATES = {
    'carta': 'printing/loans/amortization.html',
    'ticket': 'printing/loans/amortization_ticket.html',
}
ZERO = Decimal('0.00')


def _amount(value) -> Decimal:
    return getattr(value, 'amount', value) or ZERO


def amortization_context(loan) -> dict:
    customer = loan.customer
    schedules = list(loan.payment_schedules.order_by('installment_number'))
    rows = []
    capital_acum = cap = inte = total = ZERO
    for s in schedules:
        capital, interes, cuota = _amount(s.principal_amount), _amount(s.interest_amount), _amount(s.total_amount)
        capital_acum += capital
        cap, inte, total = cap + capital, inte + interes, total + cuota
        rows.append({
            'number': s.installment_number,
            'due_date': s.due_date,
            'capital': capital,
            'interest': interes,
            'total': cuota,
            # Saldo de capital tras la cuota: monto del préstamo menos el capital acumulado del cronograma.
            'balance': max(_amount(loan.principal_amount) - capital_acum, ZERO),
            'paid_date': s.paid_date if s.status == 'paid' else None,
        })
    guarantor = loan.guarantors.order_by('created_at').first()
    signers = [
        {'role': 'Recibí conforme · cliente', 'name': customer.get_full_name()},
        {'role': 'Por la financiera', 'name': letterhead(connection.tenant)['name']},
    ]
    return {
        'lh': letterhead(connection.tenant),
        'doc_type': 'Tabla de pagos',
        'doc_number': loan.loan_number,
        'as_of': timezone.localdate(),
        'loan': loan,
        'moneda': moneda_prestamo(loan),
        'simbolo': simbolo_moneda(moneda_prestamo(loan)),
        'customer_name': customer.get_full_name(),
        'customer_id_number': customer.id_number or '',
        'guarantor_name': f'{guarantor.first_name} {guarantor.last_name}'.strip() if guarantor else '',
        'guarantor_id_number': guarantor.id_number if guarantor else '',
        'type': LOAN_TYPE_LABELS.get(loan.loan_type, loan.loan_type),
        'interest_type': INTEREST_TYPE_LABELS.get(loan.interest_type, ''),
        'frequency': FREQUENCY_LABELS.get(loan.payment_frequency, ''),
        'monthly_rate': f'{Decimal(str(loan.interest_rate)):.2f}',
        'count': len(schedules),
        'rows': rows,
        'tot_capital': cap,
        'tot_interest': inte,
        'tot_total': total,
        'signers': signers,
    }


def render_amortization(loan, formato: str = 'carta') -> bytes:
    if formato not in TEMPLATES:
        raise ValueError(f'Formato de amortización no válido: {formato!r}')
    return render_pdf(TEMPLATES[formato], amortization_context(loan))
