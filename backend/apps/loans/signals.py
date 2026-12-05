"""
Signals and reconciliation helpers for loan module
"""
from decimal import Decimal

from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver
from django.utils import timezone
from moneyed import Money

from .models import Loan, LoanPayment


def _money_total(payments_or_schedules, attr, currency):
    total = Decimal('0.00')
    for item in payments_or_schedules:
        money_value = getattr(item, attr, None)
        if money_value:
            total += money_value.amount
    return Money(total, currency)


def _zero(currency):
    return Money(Decimal('0.00'), currency)


def _decimal(valor):
    if valor is None:
        return Decimal('0.00')
    return Decimal(getattr(valor, 'amount', valor)).quantize(Decimal('0.01'))


def recalculate_schedules_from_payments(loan):
    """
    Reconstruye el estado de cada cuota sumando las líneas (`PaymentAllocation`) de
    los pagos `completed`; aquí no se reparte nada (el reparto se decide al registrar
    el pago, `services.payment_allocation`).

    - `paid_amount` = Σ (interés + capital); `late_fee_paid` = Σ mora;
      `interest_waived` = Σ interés condonado; `late_fee_waived` = Σ condonaciones de mora no
      anuladas (`LateFeeWaiver`).
    - `paid` cuando capital, interés (pagado + condonado) y mora (pagada + condonada) están
      cubiertos; `partial`
      con algo pagado; `overdue` si venció sin quedar pagada. Una cuota castigada
      (`written_off`) conserva su estado.

    Revertir un pago es sólo excluir sus líneas: sus cuotas vuelven a quedar abiertas
    y los pagos posteriores conservan su reparto.
    """
    from django.db.models import Max, Min, Sum

    from .models import PaymentAllocation
    from .services.payment_allocation import mora_condonada_por_cuota

    schedules = list(loan.payment_schedules.all().order_by('installment_number'))
    if not schedules:
        return

    sumas = {
        fila['schedule_id']: fila
        for fila in PaymentAllocation.objects.filter(
            schedule__loan=loan, payment__status='completed'
        )
        .order_by()
        .values('schedule_id')
        .annotate(
            mora=Sum('late_fee_paid'),
            interes=Sum('interest_paid'),
            capital=Sum('principal_paid'),
            condonado=Sum('interest_waived'),
            primera=Min('payment__payment_date'),
            ultima=Max('payment__payment_date'),
        )
    }

    condonada = mora_condonada_por_cuota(loan)
    today = timezone.localdate()
    for schedule in schedules:
        fila = sumas.get(schedule.id, {})
        currency = schedule.total_amount.currency
        mora = _decimal(fila.get('mora'))
        interes = _decimal(fila.get('interes'))
        capital = _decimal(fila.get('capital'))
        condonado = _decimal(fila.get('condonado'))
        mora_condonada = condonada.get(schedule.id, Decimal('0.00'))

        schedule.late_fee_paid = Money(mora, currency)
        schedule.late_fee_waived = Money(mora_condonada, currency)
        schedule.paid_amount = Money(interes + capital, currency)
        schedule.interest_waived = Money(condonado, currency)
        schedule.actual_payment_date = fila.get('primera')

        # La mora también cuenta: una cuota con mora pendiente no está pagada aunque su
        # capital e interés lo estén (con la mora al final del orden de conceptos). La mora
        # condonada cuenta como cubierta.
        cubierta = (
            capital >= schedule.principal_amount.amount
            and interes + condonado >= schedule.interest_amount.amount
            and mora + mora_condonada >= _decimal(schedule.late_fee_amount)
        )
        vencida = schedule.due_date < today
        schedule.paid_date = fila.get('ultima') if cubierta else None
        if schedule.status != 'written_off':
            if cubierta:
                schedule.status = 'paid'
            elif vencida:
                schedule.status = 'overdue'
            elif mora + interes + capital > 0:
                schedule.status = 'partial'
            else:
                schedule.status = 'pending'

        if cubierta:
            schedule.days_overdue = (
                max((schedule.actual_payment_date - schedule.due_date).days, 0)
                if schedule.actual_payment_date else 0
            )
        elif vencida:
            schedule.days_overdue = (today - schedule.due_date).days
        else:
            schedule.days_overdue = 0

        schedule.save(update_fields=[
            'paid_amount',
            'late_fee_paid',
            'late_fee_waived',
            'interest_waived',
            'status',
            'paid_date',
            'actual_payment_date',
            'days_overdue',
            'updated_at',
        ])


def reconcile_loan_state(loan):
    """
    Keep loan aggregates aligned with completed payments + schedule balances.

    `outstanding_balance` = lo que queda del cronograma: Σ (total − pagado −
    interés condonado) de las cuotas no castigadas; sin cronograma, el capital
    pendiente.
    """
    currency = loan.principal_amount.currency
    completed_payments = list(loan.payments.filter(status='completed'))
    schedules = list(loan.payment_schedules.all())

    loan.total_paid = _money_total(completed_payments, 'amount', currency)
    loan.total_interest_paid = _money_total(completed_payments, 'interest_paid', currency)

    if schedules:
        outstanding_total = sum(
            (
                max(
                    schedule.total_amount.amount
                    - schedule.paid_amount.amount
                    - schedule.interest_waived.amount,
                    Decimal('0.00'),
                )
                for schedule in schedules
                if schedule.status != 'written_off'
            ),
            Decimal('0.00'),
        )
        loan.outstanding_balance = Money(outstanding_total, currency)
    else:
        principal_remaining = loan.principal_amount.amount - sum(payment.principal_paid.amount for payment in completed_payments)
        loan.outstanding_balance = Money(max(principal_remaining, Decimal('0.00')), currency)

    if loan.status not in ['pending', 'approved', 'rejected', 'written_off']:
        unpaid_exists = any(schedule.status in ['pending', 'partial', 'overdue'] for schedule in schedules)
        # Con mora pendiente (neta de lo condonado) el préstamo no se salda aunque capital e
        # interés estén cubiertos.
        mora_pendiente = any(
            _decimal(schedule.late_fee_amount)
            > _decimal(schedule.late_fee_paid) + _decimal(schedule.late_fee_waived)
            for schedule in schedules
            if schedule.status != 'written_off'
        )
        saldado = (
            not unpaid_exists
            and not mora_pendiente
            and loan.outstanding_balance.amount <= Decimal('0.00')
        )
        loan.status = 'paid' if saldado else 'active'

    loan.save(update_fields=['total_paid', 'total_interest_paid', 'outstanding_balance', 'status', 'updated_at'])


def reconcile_loan_from_payments(loan):
    recalculate_schedules_from_payments(loan)
    reconcile_loan_state(loan)


@receiver(post_save, sender=LoanPayment)
def update_loan_on_payment(sender, instance, created, **kwargs):
    """Update loan balances and schedules when a completed payment is created."""
    # El alta por la API (`LoanPaymentCreateSerializer`) concilia ella misma después
    # de guardar las líneas del reparto.
    if created and instance.status == 'completed' and not getattr(instance, '_conciliar_despues', False):
        reconcile_loan_from_payments(instance.loan)


@receiver(post_delete, sender=LoanPayment)
def revert_loan_on_payment_delete(sender, instance, **kwargs):
    """Recalculate loan state when a completed payment is deleted."""
    if instance.status == 'completed':
        reconcile_loan_from_payments(instance.loan)


@receiver(post_save, sender=Loan)
def update_loan_status(sender, instance, created, **kwargs):
    """Update overdue schedules for active loans."""
    if not created and instance.status == 'active':
        overdue_schedules = instance.payment_schedules.filter(
            due_date__lt=timezone.localdate(),
            status__in=['pending', 'partial']
        )

        for schedule in overdue_schedules:
            schedule.status = 'overdue'
            schedule.days_overdue = (timezone.localdate() - schedule.due_date).days
            schedule.save(update_fields=['status', 'days_overdue', 'updated_at'])
