"""Conciliación de e-CF por cobro: cobros completados que deberían tener comprobante y no lo tienen."""
from django.db.models import Exists, OuterRef, Q

from apps.tenants.timezones import tenant_zone

# Facturas a mano que aún no salieron: no cubren el cobro en la conciliación.
SIN_EMITIR = ('draft', 'generated')


def comprobantes_vivos_del_cobro(pago):
    """Comprobantes que cuentan como el del cobro: cualquier factura enlazada al pago (`payment`).

    Se excluyen las anuladas, las notas de crédito (E34, que acreditan otro comprobante) y los rechazados que
    no son de origen `cobro` (un comprobante hecho a mano y rechazado no cubre el cobro; el de origen `cobro`
    rechazado sí cuenta: aparece en «con problemas»).
    """
    from apps.billing.models import Invoice

    return (
        Invoice.objects.filter(payment=pago)
        .exclude(status='cancelled')
        .exclude(ecf_type='34')
        .exclude(Q(status='rejected') & ~Q(origin='cobro'))
    )


def cobros_sin_comprobante(tenant):
    """Cobros completados con interés o mora y sin comprobante vivo enlazado (de cualquier origen).

    Solo cuenta desde la activación de la emisión (`tenant.ecf_auto_desde`): el cobro debe ser de esa fecha (en
    la zona del tenant) en adelante Y haberse tocado (`updated_at`, que se mueve al completarse o confirmarse)
    después de la activación. `updated_at` es `auto_now`, así que solo no basta: cualquier `save()` posterior de
    un cobro viejo lo adelanta; `payment_date` lo acota. Vacío si la emisión no está activa. Incluye los cobros
    en otra moneda: no se emiten solos y salen de la lista cuando se les enlaza una factura hecha a mano.

    Aquí (y solo aquí) una factura hecha a mano cubre el cobro una vez emitida: un borrador o un XML sin enviar
    todavía no es un comprobante, y el cobro sigue en la lista hasta que salga.
    """
    from apps.loans.models import LoanPayment

    if not tenant.ecf_auto_emision or tenant.ecf_auto_desde is None:
        return LoanPayment.objects.none()
    desde = tenant.ecf_auto_desde
    return (
        LoanPayment.objects
        .filter(status='completed', updated_at__gte=desde,
                payment_date__gte=desde.astimezone(tenant_zone(tenant)).date())
        .filter(Q(interest_paid__gt=0) | Q(late_fee_paid__gt=0))
        .exclude(Exists(
            comprobantes_vivos_del_cobro(OuterRef('pk'))
            .exclude(~Q(origin='cobro') & Q(status__in=SIN_EMITIR))
        ))
        .prefetch_related('allocations')
        .order_by('payment_date', 'payment_number')
    )
