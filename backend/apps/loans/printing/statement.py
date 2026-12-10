"""Estado de cuenta del cliente (carta): sus préstamos vigentes con cronograma y totales."""
from decimal import Decimal

from django.db import connection
from django.utils import timezone

from apps.core.printing.context import letterhead
from apps.core.printing.render import render_pdf
from apps.loans.printing import (
    FREQUENCY_LABELS,
    INTEREST_TYPE_LABELS,
    LOAN_TYPE_LABELS,
    loan_status_label,
    moneda_prestamo,
    saldo_de_cuota,
)
from apps.loans.services.payment_allocation import open_installments
from apps.tenants.currency import simbolo_moneda

TEMPLATE = 'printing/loans/statement.html'
ACTIVE_STATUSES = ('active', 'approved', 'disbursed')
DEFAULTED_STATUSES = ('defaulted',)
ZERO = Decimal('0.00')


def _amount(value) -> Decimal:
    return getattr(value, 'amount', value) or ZERO


def _loan_block(loan, today) -> dict:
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
    moneda = moneda_prestamo(loan)
    return {
        'loan': loan,
        'moneda': moneda,
        'simbolo': simbolo_moneda(moneda),
        'type': LOAN_TYPE_LABELS.get(loan.loan_type, loan.loan_type),
        'interest_type': INTEREST_TYPE_LABELS.get(loan.interest_type, ''),
        'frequency': FREQUENCY_LABELS.get(loan.payment_frequency, ''),
        'status': loan_status_label(loan),
        'rows': rows,
        'tot_capital': cap,
        'tot_interest': inte,
        'tot_late_fee': mora,
        'pending_late_fee': sum((c.mora for c in open_installments(loan, today)), ZERO),
        'tot_paid': pagado,
        'next': next_due,
        'next_amount': saldo_de_cuota(next_due) if next_due else None,
    }


def totals_by_currency(blocks, default_currency) -> list[dict]:
    """Resumen del estado de cuenta: una fila por moneda (la por defecto primero), sin sumar monedas
    distintas. Sin préstamos, ceros en la moneda por defecto."""
    totals = {}
    for b in blocks:
        t = totals.setdefault(b['moneda'], dict(moneda=b['moneda'], portfolio=ZERO, paid=ZERO, pending=ZERO, late_fee=ZERO))
        t['portfolio'] += _amount(b['loan'].principal_amount)
        t['paid'] += b['tot_paid']
        t['pending'] += _amount(b['loan'].outstanding_balance)
        t['late_fee'] += b['pending_late_fee']
    if not totals:
        totals[default_currency] = dict(moneda=default_currency, portfolio=ZERO, paid=ZERO, pending=ZERO, late_fee=ZERO)
    return sorted(totals.values(), key=lambda t: (t['moneda'] != default_currency, t['moneda']))


def statement_context(customer, incluir_incumplidos: bool = False) -> dict:
    """`incluir_incumplidos`: suma los préstamos en incumplimiento (`defaulted`); quien pide el estado lo elige."""
    today = timezone.localdate()
    estados = ACTIVE_STATUSES + DEFAULTED_STATUSES if incluir_incumplidos else ACTIVE_STATUSES
    loans = customer.loans.filter(status__in=estados).order_by('created_at')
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
        'incluir_incumplidos': incluir_incumplidos,
        'blocks': blocks,
        'totals': totals_by_currency(blocks, connection.tenant.default_currency),
    }


def render_statement(customer, incluir_incumplidos: bool = False) -> bytes:
    return render_pdf(TEMPLATE, statement_context(customer, incluir_incumplidos))
