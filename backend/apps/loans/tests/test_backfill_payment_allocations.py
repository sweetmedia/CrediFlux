"""F3b-1 · Task 4: respaldo de pagos viejos (sin líneas) con su reparto."""
from datetime import timedelta
from decimal import Decimal
from io import StringIO

import pytest
from dateutil.relativedelta import relativedelta
from django.core.management import call_command
from django.utils import timezone
from moneyed import Money

D = Decimal


@pytest.fixture
def prestamo(loan_factory):
    from apps.loans.views import LoanViewSet

    hoy = timezone.localdate()
    primera = hoy - relativedelta(months=3) - timedelta(days=10)
    loan = loan_factory(
        principal_amount=Money(D('45000.00'), 'DOP'),
        interest_rate=D('3.00'),
        interest_type='flat',
        term_months=12,
        disbursement_date=primera - relativedelta(months=1),
        first_payment_date=primera,
    )
    loan.status = 'active'
    loan.save()
    LoanViewSet()._generate_payment_schedule(loan)
    loan.refresh_from_db()
    return loan


def _viejo(loan, monto, dias_atras):
    """Pago creado por el ORM: sin líneas, como los anteriores al reparto."""
    from apps.loans.models import LoanPayment

    return LoanPayment.objects.create(
        loan=loan,
        amount=Money(D(monto), 'DOP'),
        payment_method='cash',
        payment_date=timezone.localdate() - timedelta(days=dias_atras),
        status='completed',
    )


def _correr(tenant, *extra):
    out = StringIO()
    call_command('backfill_payment_allocations', f'--schema={tenant.schema_name}', *extra, stdout=out)
    return out.getvalue()


def test_respaldo_crea_lineas_y_es_idempotente(tenant_schema, prestamo):
    from apps.loans.models import PaymentAllocation

    a = _viejo(prestamo, '5100.00', 20)
    b = _viejo(prestamo, '5100.00', 5)
    assert PaymentAllocation.objects.filter(payment__loan=prestamo).count() == 0

    salida = _correr(tenant_schema)
    assert '2 pagos, 1 préstamos' in salida

    a.refresh_from_db()
    b.refresh_from_db()
    assert [x.schedule.installment_number for x in a.allocations.all()] == [1]
    assert [x.schedule.installment_number for x in b.allocations.all()] == [2]
    assert a.principal_paid == Money(D('3750.00'), 'DOP')
    assert b.interest_paid == Money(D('1350.00'), 'DOP')
    prestamo.refresh_from_db()
    for n in (1, 2):
        cuota = prestamo.payment_schedules.get(installment_number=n)
        assert cuota.status == 'paid'
        assert cuota.paid_amount == Money(D('5100.00'), 'DOP')
    assert prestamo.outstanding_balance == Money(D('5100.00') * 10, 'DOP')

    total = PaymentAllocation.objects.count()
    salida = _correr(tenant_schema)
    assert '0 pagos, 0 préstamos' in salida
    assert PaymentAllocation.objects.count() == total


def test_dry_run_no_escribe(tenant_schema, prestamo):
    from apps.loans.models import PaymentAllocation

    pago = _viejo(prestamo, '5100.00', 5)
    salida = _correr(tenant_schema, '--dry-run')

    assert '1 pagos, 1 préstamos' in salida
    assert PaymentAllocation.objects.filter(payment=pago).count() == 0
    pago.refresh_from_db()
    assert pago.principal_paid == Money(D('0.00'), 'DOP')
    assert prestamo.payment_schedules.get(installment_number=1).paid_amount == Money(D('0.00'), 'DOP')


def test_pago_que_excede_va_a_abono_sin_fallar(tenant_schema, prestamo):
    # Saldar a su fecha = 12 cuotas; el pago viejo pidió más.
    pago = _viejo(prestamo, '99999.00', 1)
    salida = _correr(tenant_schema)

    assert '1 pagos, 1 préstamos, 1 con diferencia' in salida
    pago.refresh_from_db()
    assert pago.allocations.count() > 0
    assert pago.principal_paid == Money(D('45000.00'), 'DOP')
    prestamo.refresh_from_db()
    assert prestamo.status == 'paid'
    assert prestamo.outstanding_balance == Money(D('0.00'), 'DOP')
