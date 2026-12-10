"""Fixtures del módulo de facturación: reutilizan las de préstamos y añaden cobros y facturas.

Fixtures expuestas:
- `customer_factory`, `loan_factory`, `active_loan` (de `apps.loans.tests.conftest`).
- `cobro`: un `LoanPayment` completado (cuota 1 del cronograma, interés 100.00 y capital 900.00
  sobre un pago de 1000.00 DOP) en un préstamo activo con cronograma y cliente.
- `cobro_factory`: `cobro_factory(loan=None, **overrides)` crea otro `LoanPayment` completado
  (sobre `loan` o un préstamo activo nuevo).
- `invoice_factory`: `invoice_factory(**overrides)` crea una `Invoice` (por defecto manual, borrador,
  del cliente de `payment`/`loan` si se pasan; si no, de un cliente nuevo).
"""

from datetime import date
from decimal import Decimal
from itertools import count

import pytest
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
            "payment_date": date(2026, 2, 1),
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
