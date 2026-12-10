"""Conciliación de e-CF por cobro: cobros completados que deberían tener comprobante y no lo tienen."""
from django.db.models import Exists, OuterRef, Q


def cobros_sin_comprobante(tenant):
    """Cobros completados con interés o mora y sin comprobante vivo de origen `cobro`.

    Solo cuenta desde la activación de la emisión (`tenant.ecf_auto_desde`). No hay una marca de «completado
    el»: se usa `updated_at`, que se mueve al completarse o confirmarse el cobro; es una aproximación, aceptable
    porque la lista es una red de seguridad y se corrige a mano. Vacío si la emisión no está activa. Incluye los
    cobros en otra moneda (no se emiten solos: se listan para emitirlos a mano).
    """
    from apps.billing.models import Invoice
    from apps.loans.models import LoanPayment

    if not tenant.ecf_auto_emision or tenant.ecf_auto_desde is None:
        return LoanPayment.objects.none()
    vivo = Invoice.objects.filter(payment=OuterRef('pk'), origin='cobro').exclude(status='cancelled')
    return (
        LoanPayment.objects
        .filter(status='completed', updated_at__gte=tenant.ecf_auto_desde)
        .filter(Q(interest_paid__gt=0) | Q(late_fee_paid__gt=0))
        .exclude(Exists(vivo))
        .prefetch_related('allocations')
        .order_by('payment_date', 'payment_number')
    )
