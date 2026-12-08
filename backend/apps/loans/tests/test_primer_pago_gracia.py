"""Primer pago sugerido: un período después del desembolso + gracia (F4b, 5b)."""
from datetime import date

import pytest

from apps.loans.amortization import primer_pago_sugerido

pytestmark = pytest.mark.django_db


@pytest.mark.parametrize('desde,frecuencia,gracia,esperado', [
    (date(2027, 1, 15), 'monthly', 0, date(2027, 2, 15)),
    (date(2027, 1, 31), 'monthly', 0, date(2027, 2, 28)),
    (date(2027, 1, 15), 'quarterly', 0, date(2027, 4, 15)),
    (date(2027, 1, 15), 'daily', 0, date(2027, 1, 16)),
    (date(2027, 1, 15), 'weekly', 0, date(2027, 1, 22)),
    (date(2027, 1, 1), 'biweekly', 5, date(2027, 1, 20)),
    (date(2027, 1, 15), 'monthly', 10, date(2027, 2, 25)),
])
def test_primer_pago_sugerido(desde, frecuencia, gracia, esperado):
    assert primer_pago_sugerido(desde, frecuencia, gracia) == esperado


def _generar(loan_factory, tenant, gracia, **extra):
    from apps.loans.disbursement import generate_payment_schedule

    tenant.default_grace_period_days = gracia
    tenant.save(update_fields=['default_grace_period_days'])
    loan = loan_factory(status='active', disbursement_date=date(2027, 3, 1), term_months=3, **extra)
    generate_payment_schedule(loan)
    return list(loan.payment_schedules.order_by('installment_number').values_list('due_date', flat=True))


def test_desembolso_sin_primer_pago_usa_gracia(loan_factory, tenant_schema):
    fechas = _generar(loan_factory, tenant_schema, 10, first_payment_date=None)
    assert fechas[0] == date(2027, 4, 11)
    assert fechas[1] == date(2027, 5, 11)


def test_desembolso_con_primer_pago_fijado_lo_respeta(loan_factory, tenant_schema):
    fechas = _generar(loan_factory, tenant_schema, 10, first_payment_date=date(2027, 3, 20))
    assert fechas[0] == date(2027, 3, 20)
