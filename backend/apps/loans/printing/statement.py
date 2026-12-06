"""Estado de cuenta del cliente (carta): sus préstamos vigentes con cronograma y totales."""
from decimal import Decimal

from django.db import connection
from django.utils import timezone

from apps.core.printing.context import letterhead
from apps.core.printing.render import render_pdf
from apps.loans.printing import loan_status_label

TEMPLATE = 'printing/loans/statement.html'
ACTIVE_STATUSES = ('active', 'approved', 'disbursed')
ZERO = Decimal('0.00')

LOAN_TYPE_LABELS = {
    'personal': 'Personal',
    'auto': 'Vehículo',
    'mortgage': 'Hipotecario',
    'business': 'Comercial',
    'student': 'Estudiantil',
    'payday': 'Adelanto de sueldo',
}

INTEREST_TYPE_LABELS = {
    'flat': 'interés plano',
    'fixed': 'interés plano',
    'saldo_insoluto': 'saldo insoluto',
    'variable': 'saldo insoluto',
    'french': 'francés (cuota fija)',
    'german': 'alemán (capital fijo)',
    'variable_rd': 'variable (RD)',
}

FREQUENCY_LABELS = {
    'daily': 'diaria',
    'weekly': 'semanal',
    'biweekly': 'quincenal',
    'monthly': 'mensual',
    'quarterly': 'trimestral',
}


def _amount(value) -> Decimal:
    return getattr(value, 'amount', value) or ZERO


def _loan_block(loan, today) -> dict:
    from apps.loans.reports import saldo_de_cuota  # import diferido: reports importa este módulo

    schedules = list(loan.payment_schedules.order_by('installment_number'))
    count = len(schedules)
    rows = []
    cap = inte = mora = pagado = ZERO
    next_due = None
    for s in schedules:
        capital, interes = _amount(s.principal_amount), _amount(s.interest_amount)
        late, paid = _amount(s.late_fee_amount), _amount(s.paid_amount)
        saldo = saldo_de_cuota(s)
        vencida = s.status in ('pending', 'overdue', 'partial') and s.due_date < today
        if next_due is None and s.status in ('pending', 'overdue', 'partial'):
            next_due = s
        cap, inte, mora, pagado = cap + capital, inte + interes, mora + late, pagado + paid
        rows.append({
            'label': f'{s.installment_number}/{count}',
            'due_date': s.due_date,
            'total': s.total_amount,
            'capital': capital,
            'interest': interes,
            'late_fee': late,
            'paid': paid,
            'balance': saldo,
            'late': vencida,
        })
    return {
        'loan': loan,
        'type': LOAN_TYPE_LABELS.get(loan.loan_type, loan.loan_type),
        'interest_type': INTEREST_TYPE_LABELS.get(loan.interest_type, ''),
        'frequency': FREQUENCY_LABELS.get(loan.payment_frequency, ''),
        'status': loan_status_label(loan),
        'rows': rows,
        'tot_capital': cap,
        'tot_interest': inte,
        'tot_late_fee': mora,
        'tot_paid': pagado,
        'next': next_due,
        'next_amount': saldo_de_cuota(next_due) if next_due else None,
    }


def statement_context(customer) -> dict:
    today = timezone.localdate()
    loans = customer.loans.filter(status__in=ACTIVE_STATUSES).order_by('created_at')
    blocks = [_loan_block(loan, today) for loan in loans]
    address = ', '.join(p for p in (customer.address_line1, customer.city) if p)
    return {
        'lh': letterhead(connection.tenant),
        'doc_type': 'Estado de cuenta',
        'doc_number': customer.customer_id,
        'as_of': today,
        'customer': customer,
        'customer_name': customer.get_full_name(),
        'customer_id_number': customer.id_number or '',
        'customer_phone': str(customer.phone or ''),
        'customer_address': address,
        'blocks': blocks,
        'total_portfolio': sum((_amount(b['loan'].principal_amount) for b in blocks), ZERO),
        'total_paid': sum((b['tot_paid'] for b in blocks), ZERO),
        'total_pending': sum((_amount(b['loan'].outstanding_balance) for b in blocks), ZERO),
        'total_late_fee': sum((b['tot_late_fee'] for b in blocks), ZERO),
    }


def render_statement(customer) -> bytes:
    return render_pdf(TEMPLATE, statement_context(customer))
