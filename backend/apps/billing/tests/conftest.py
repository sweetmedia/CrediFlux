"""Fixtures del módulo de facturación: reutilizan las de préstamos y añaden cobros y facturas.

Fixtures expuestas:
- `customer_factory`, `loan_factory`, `active_loan` (de `apps.loans.tests.conftest`).
- `cobro`: un `LoanPayment` completado (cuota 1 del cronograma, interés 100.00 y capital 900.00
  sobre un pago de 1000.00 DOP) en un préstamo activo con cronograma y cliente.
- `cobro_factory`: `cobro_factory(loan=None, **overrides)` crea otro `LoanPayment` completado
  (sobre `loan` o un préstamo activo nuevo).
- `ecf_activo`: activa la emisión automática del tenant (desde hace una hora, modo inmediato) y
  restaura la fila al terminar; devuelve el tenant.
- `cobro_con_lineas`: `cobro_con_lineas(capital, interes, mora, condonado=0, loan=None, **overrides)`
  crea un cobro completado CON `PaymentAllocation` (una línea por cuota, repartiendo a partes iguales
  en dos cuotas) y los totales del pago iguales a la suma de las líneas.
- `invoice_factory`: `invoice_factory(**overrides)` crea una `Invoice` (por defecto manual, borrador,
  del cliente de `payment`/`loan` si se pasan; si no, de un cliente nuevo).
"""

from datetime import date, timedelta
from decimal import Decimal
from itertools import count

import pytest
from django.utils import timezone
from moneyed import Money

from apps.loans.tests.conftest import active_loan, customer_factory, loan_factory  # noqa: F401

_seq = count(1)


@pytest.fixture
def cobro_factory(active_loan):
    from apps.loans.models import LoanPayment

    def _create(loan=None, **overrides):
        loan = loan or active_loan
        n = next(_seq)
        data = {
            "payment_number": f"PAY-TEST-{n:06d}",
            "loan": loan,
            "schedule": loan.payment_schedules.order_by("installment_number").first(),
            "payment_date": timezone.localdate(),
            "amount": Money(Decimal("1000.00"), "DOP"),
            "principal_paid": Money(Decimal("900.00"), "DOP"),
            "interest_paid": Money(Decimal("100.00"), "DOP"),
            "late_fee_paid": Money(Decimal("0.00"), "DOP"),
            "payment_method": "cash",
            "status": "completed",
        }
        data.update(overrides)
        return LoanPayment.objects.create(**data)

    return _create


_CAMPOS_ECF = ('ecf_auto_emision', 'ecf_auto_desde', 'ecf_modo_emision', 'ecf_hora_cierre', 'timezone')


@pytest.fixture
def ecf_activo(tenant_schema):
    from django.utils import timezone

    original = {c: getattr(tenant_schema, c) for c in _CAMPOS_ECF}
    tenant_schema.ecf_auto_emision = True
    tenant_schema.ecf_auto_desde = timezone.now() - timedelta(hours=1)
    tenant_schema.ecf_modo_emision = 'inmediato'
    tenant_schema.save(update_fields=list(_CAMPOS_ECF))
    yield tenant_schema
    for campo, valor in original.items():
        setattr(tenant_schema, campo, valor)
    tenant_schema.save(update_fields=list(_CAMPOS_ECF))


@pytest.fixture
def cobro_con_lineas(cobro_factory, active_loan):
    from apps.loans.models import PaymentAllocation

    def _create(capital, interes, mora, condonado='0.00', loan=None, **overrides):
        loan = loan or active_loan
        capital, interes, mora, condonado = (Decimal(str(v)) for v in (capital, interes, mora, condonado))
        moneda = overrides.pop('currency', 'DOP')
        pago = cobro_factory(
            loan=loan,
            amount=Money(capital + interes + mora, moneda),
            principal_paid=Money(capital, moneda),
            interest_paid=Money(interes, moneda),
            late_fee_paid=Money(mora, moneda),
            **overrides,
        )
        cuotas = list(loan.payment_schedules.order_by('installment_number')[:2])
        mitad = lambda v: (v / 2).quantize(Decimal('0.01'))  # noqa: E731
        for i, cuota in enumerate(cuotas):
            ultima = i == len(cuotas) - 1
            parte = (lambda v: v - mitad(v)) if ultima else mitad
            PaymentAllocation.objects.create(
                payment=pago,
                schedule=cuota,
                late_fee_paid=Money(parte(mora), moneda),
                interest_paid=Money(parte(interes), moneda),
                principal_paid=Money(parte(capital), moneda),
                interest_waived=Money(condonado if i == 0 else Decimal('0.00'), moneda),
            )
        return pago

    return _create


@pytest.fixture
def cobro(cobro_factory):
    return cobro_factory()


@pytest.fixture
def invoice_factory(customer_factory):
    from apps.billing.models import Invoice

    def _create(**overrides):
        payment = overrides.get("payment")
        loan = overrides.get("loan") or (payment.loan if payment else None)
        data = {
            "customer": overrides.pop("customer", None) or (loan.customer if loan else customer_factory()),
            "loan": loan,
            "issue_date": date(2026, 2, 1),
        }
        data.update(overrides)
        return Invoice.objects.create(**data)

    return _create
