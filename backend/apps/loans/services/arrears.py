"""Qué es «en mora» para clientes y préstamos (fuente única).

Un préstamo está en mora si su estado es `defaulted`, o si está activo y tiene al
menos una cuota vencida sin saldar (pendiente, parcial o marcada vencida, con
fecha de vencimiento anterior a hoy; la misma regla de cuotas del tablero,
`LoanViewSet.dashboard_statistics`). Un cliente está en mora si tiene un préstamo
en mora. La lista, los conteos y la ficha del cliente usan estas funciones.
"""
from django.db.models import BooleanField, Exists, ExpressionWrapper, OuterRef, Q, Subquery
from django.utils import timezone

OVERDUE_SCHEDULE_STATUSES = ('pending', 'partial', 'overdue')


def overdue_schedules(today=None):
    """Cuotas vencidas sin saldar de préstamos activos."""
    from apps.loans.models import LoanSchedule

    return LoanSchedule.objects.filter(
        loan__status='active',
        status__in=OVERDUE_SCHEDULE_STATUSES,
        due_date__lt=today or timezone.localdate(),
    )


def loans_in_arrears(today=None):
    """Préstamos en mora: `defaulted`, o activos con una cuota vencida sin saldar."""
    from apps.loans.models import Loan

    return Loan.objects.filter(
        Q(status='defaulted') | Q(pk__in=overdue_schedules(today).values('loan'))
    )


def loan_in_arrears_expr(today=None):
    """Para anotar préstamos (`_in_arrears`) sin N+1 (OuterRef al préstamo)."""
    return ExpressionWrapper(
        Q(status='defaulted') | Q(Exists(overdue_schedules(today).filter(loan=OuterRef('pk')))),
        output_field=BooleanField(),
    )


def unpaid_past_due_schedules(today=None):
    """Cuotas con fecha anterior a hoy sin saldar (pendiente, parcial o vencida), de
    cualquier préstamo: la misma regla de cuotas de `overdue_schedules`, sin mirar el
    estado del préstamo (sirve para contar los días de un préstamo ya en mora)."""
    from apps.loans.models import LoanSchedule

    return LoanSchedule.objects.filter(
        status__in=OVERDUE_SCHEDULE_STATUSES,
        due_date__lt=today or timezone.localdate(),
    )


def arrears_since_expr(today=None):
    """Para anotar préstamos (`_arrears_since`): vencimiento de la cuota sin saldar más
    antigua. Los días de mora son hoy − esa fecha, sólo si el préstamo está en mora."""
    return Subquery(
        unpaid_past_due_schedules(today).filter(loan=OuterRef('pk'))
        .order_by('due_date').values('due_date')[:1]
    )


def customer_arrears_since_expr(today=None):
    """Para anotar clientes (`_arrears_since`): vencimiento sin saldar más antiguo entre
    los préstamos en mora del cliente (OuterRef al cliente). Mismo criterio de días que
    `loan_arrears_days`: hoy − esa fecha, sólo si el cliente está en mora."""
    return Subquery(
        unpaid_past_due_schedules(today)
        .filter(loan__in=loans_in_arrears(today).filter(customer=OuterRef(OuterRef('pk'))))
        .order_by('due_date').values('due_date')[:1]
    )


def loan_arrears_days(loan, today=None):
    """Días de mora: desde la cuota vencida sin saldar más antigua; 0 si no está en mora."""
    today = today or timezone.localdate()
    if not loan_is_in_arrears(loan, today):
        return 0
    if hasattr(loan, '_arrears_since'):
        since = loan._arrears_since
    else:
        first = unpaid_past_due_schedules(today).filter(loan=loan).order_by('due_date').first()
        since = first.due_date if first else None
    return (today - since).days if since else 0


def loan_is_in_arrears(loan, today=None):
    """La misma regla para un préstamo ya cargado (sin anotación)."""
    if hasattr(loan, '_in_arrears'):
        return bool(loan._in_arrears)
    if loan.status == 'defaulted':
        return True
    return overdue_schedules(today).filter(loan=loan).exists()


def customer_in_arrears(today=None):
    """Expresión `Exists` para anotar/filtrar clientes (OuterRef al cliente)."""
    return Exists(loans_in_arrears(today).filter(customer=OuterRef('pk')))


def customer_in_arrears_q(today=None):
    """`Q` para `Count(filter=...)`/`filter()`: el cliente tiene un préstamo en mora."""
    return Q(pk__in=loans_in_arrears(today).values('customer'))


def pending_late_fees_expr():
    """Mora pendiente de un préstamo: Σ (mora − pagada − condonada) de sus cuotas (para anotar).

    `Loan.late_fees` no se mantiene: la mora vive en las cuotas (`calculate_late_fees`) y lo
    cobrado, en `late_fee_paid` (los pagos la cobran primero). Ésta es la cifra de «Mora y
    recargos» en la lista y el detalle.
    """
    from decimal import Decimal

    from django.db.models import DecimalField, F, Sum, Value
    from django.db.models.functions import Coalesce, Greatest

    from apps.loans.models import LoanSchedule

    cero = Value(Decimal('0.00'), output_field=DecimalField(max_digits=14, decimal_places=2))
    pendiente = (
        LoanSchedule.objects.filter(loan=OuterRef('pk')).exclude(status='written_off').order_by()
        .values('loan')
        .annotate(t=Sum(Greatest(F('late_fee_amount') - F('late_fee_paid') - F('late_fee_waived'), cero)))
        .values('t')[:1]
    )
    return Coalesce(Subquery(pendiente, output_field=DecimalField(max_digits=14, decimal_places=2)), cero)


def loan_pending_late_fees(loan):
    """La misma cifra para un préstamo suelto (o el valor anotado si viene en la fila)."""
    anotado = getattr(loan, '_late_fees', None)
    if anotado is not None:
        return anotado
    from apps.loans.models import Loan

    return Loan.objects.filter(pk=loan.pk).annotate(m=pending_late_fees_expr()).values_list('m', flat=True).first()
