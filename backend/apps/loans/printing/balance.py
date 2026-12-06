"""Balance de cuotas de un préstamo: carta (cronograma completo) y ticket de 80 mm (consulta)."""
from decimal import Decimal

from django.db import connection
from django.utils import timezone

from apps.core.printing.context import letterhead
from apps.core.printing.render import render_pdf
from apps.loans.printing import FREQUENCY_LABELS, INTEREST_TYPE_LABELS, LOAN_TYPE_LABELS, loan_status_label
from apps.loans.services.payment_allocation import atajos, open_installments, politica_actual

TEMPLATES = {
    'carta': 'printing/loans/balance.html',
    'ticket': 'printing/loans/balance_ticket.html',
}
ZERO = Decimal('0.00')
PENDING = ('pending', 'overdue', 'partial')
TICKET_NEXT = 3

PERIOD_UNITS = {
    'daily': 'Días',
    'weekly': 'Semanas',
    'biweekly': 'Quincenas',
    'monthly': 'Meses',
    'quarterly': 'Trimestres',
}


def _amount(value) -> Decimal:
    return getattr(value, 'amount', value) or ZERO


def _rate_per_period(loan) -> Decimal:
    """Tasa por período en % (la del préstamo es mensual; la variable RD se aplica directa)."""
    from apps.loans.amortization import normalize_method, period_rate

    if normalize_method(loan.interest_type) == 'variable_rd':
        return Decimal(str(loan.interest_rate))
    return period_rate(loan.interest_rate, loan.payment_frequency) * 100


def balance_context(loan) -> dict:
    from apps.loans.reports import saldo_de_cuota  # import diferido: reports importa este módulo

    today = timezone.localdate()
    customer = loan.customer
    schedules = list(loan.payment_schedules.order_by('installment_number'))
    count = len(schedules)
    rows = []
    cap = inte = mora = saldo_total = vencido = ZERO
    pagadas = 0
    for s in schedules:
        capital, interes, late = _amount(s.principal_amount), _amount(s.interest_amount), _amount(s.late_fee_amount)
        saldo = saldo_de_cuota(s)
        vencida = s.status in PENDING and s.due_date < today
        if s.status == 'paid':
            pagadas += 1
        if vencida:
            vencido += saldo
        cap, inte, mora, saldo_total = cap + capital, inte + interes, mora + late, saldo_total + saldo
        rows.append({
            'label': f'{s.installment_number}/{count}',
            'due_date': s.due_date,
            'total': s.total_amount,
            'capital': capital,
            'interest': interes,
            'late_fee': late,
            'balance': saldo,
            'late': vencida,
            'pending': s.status in PENDING,
        })
    abiertas = open_installments(loan, today)
    unit = PERIOD_UNITS.get(loan.payment_frequency, 'Períodos')
    return {
        'lh': letterhead(connection.tenant),
        'doc_type': 'Balance de cuotas',
        'doc_number': loan.loan_number,
        'as_of': today,
        'loan': loan,
        'customer': customer,
        'customer_name': customer.get_full_name(),
        'customer_id_number': customer.id_number or '',
        'customer_phone': str(customer.phone or ''),
        'customer_address': ', '.join(p for p in (customer.address_line1, customer.city) if p),
        'type': LOAN_TYPE_LABELS.get(loan.loan_type, loan.loan_type),
        'interest_type': INTEREST_TYPE_LABELS.get(loan.interest_type, ''),
        'frequency': FREQUENCY_LABELS.get(loan.payment_frequency, ''),
        'status': loan_status_label(loan),
        'monthly_rate': f'{Decimal(str(loan.interest_rate)):.2f}',
        'rate_per_period': f'{_rate_per_period(loan):.2f}',
        'term_text': f'{loan.term_months} {unit}',
        'rows': rows,
        'next_rows': [r for r in rows if r['pending']][:TICKET_NEXT],
        'installments_paid': pagadas,
        'installments_total': count,
        'tot_capital': cap,
        'tot_interest': inte,
        'tot_late_fee': mora,
        'tot_balance': saldo_total,
        'overdue_balance': vencido,
        'pending_late_fee': sum((c.mora for c in abiertas), ZERO),
        'payoff': atajos(abiertas, politica_actual())['saldar'],
        'paid_amount': _amount(loan.total_paid),
    }


def render_balance(loan, formato: str = 'carta') -> bytes:
    if formato not in TEMPLATES:
        raise ValueError(f'Formato de balance no válido: {formato!r}')
    context = balance_context(loan)
    if formato == 'ticket':
        context['doc_type'] = 'Consulta de balance'
    return render_pdf(TEMPLATES[formato], context)
