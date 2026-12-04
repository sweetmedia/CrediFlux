"""Qué es «en mora» para clientes y préstamos.

Misma regla que el tablero (`LoanViewSet.dashboard_statistics`): un préstamo activo
con al menos una cuota vencida sin saldar (pendiente, parcial o marcada vencida, con
fecha de vencimiento anterior a hoy).
"""
from django.db.models import Exists, OuterRef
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


def customer_in_arrears(today=None):
    """Expresión `Exists` para anotar/filtrar clientes (OuterRef al cliente)."""
    return Exists(overdue_schedules(today).filter(loan__customer=OuterRef('pk')))


def customer_in_arrears_q(today=None):
    """`Q` para `Count(filter=...)`/`filter()`: el cliente tiene una cuota vencida."""
    from django.db.models import Q

    return Q(pk__in=overdue_schedules(today).values('loan__customer'))
