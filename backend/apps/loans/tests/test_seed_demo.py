"""La siembra del demo cuadra: pagos, cuotas y saldos salen de los servicios reales."""
import io
from decimal import Decimal

import pytest
from django.core.management import call_command

from apps.loans.models import Customer, Loan, LoanPayment
from apps.loans.models_contracts import Contract

CERO = Decimal('0.00')


@pytest.fixture
def media_tmp(settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    return tmp_path


def _sembrar(**kwargs):
    call_command('seed_demo_data', stdout=io.StringIO(), **kwargs)


def assert_cuadra():
    """Las reglas de un demo coherente, préstamo por préstamo."""
    for loan in Loan.objects.all():
        pagos = list(loan.payments.filter(status='completed'))
        cuotas = list(loan.payment_schedules.all())
        etiqueta = f'{loan.loan_number} ({loan.status})'

        # Lo pagado del préstamo es la suma de sus pagos.
        assert loan.total_paid.amount == sum((p.amount.amount for p in pagos), CERO), etiqueta

        # Cada pago se reparte entero en capital + interés + mora.
        for p in pagos:
            partes = p.principal_paid.amount + p.interest_paid.amount + p.late_fee_paid.amount
            assert partes == p.amount.amount, f'{etiqueta} pago {p.payment_number}'

        # Lo aplicado a las cuotas es exactamente lo pagado (sin la mora): ninguna cuota pagada
        # sin un pago que la cubra.
        aplicado = sum((c.paid_amount.amount for c in cuotas), CERO)
        sin_mora = sum((p.amount.amount - p.late_fee_paid.amount for p in pagos), CERO)
        assert aplicado == sin_mora, etiqueta
        for c in cuotas:
            if c.status == 'paid':
                assert c.paid_amount.amount >= c.total_amount.amount, f'{etiqueta} cuota {c.installment_number}'
                assert c.paid_date is not None
                assert any(p.payment_date <= c.paid_date for p in pagos), f'{etiqueta} cuota {c.installment_number}'

        # El saldo es lo que falta del cronograma.
        if cuotas:
            falta = sum((max(c.total_amount.amount - c.paid_amount.amount, CERO) for c in cuotas), CERO)
            assert loan.outstanding_balance.amount == falta, etiqueta

        if loan.status == 'paid':
            assert loan.outstanding_balance.amount == CERO, etiqueta
            assert cuotas and all(c.status == 'paid' for c in cuotas), etiqueta

        # Sin desembolso no hay cuotas ni pagos; con desembolso, cuotas y fecha.
        if loan.status in ('pending', 'approved', 'rejected'):
            assert not cuotas and not pagos, etiqueta
        else:
            assert cuotas and loan.disbursement_date, etiqueta
            assert all(p.payment_date >= loan.disbursement_date for p in pagos), etiqueta

        # Sin contrato no hay préstamo.
        assert Contract.objects.filter(loan=loan).exists(), etiqueta


@pytest.mark.django_db
def test_seed_demo_cuadra(tenant_schema, admin_user, media_tmp):
    _sembrar()

    assert Customer.objects.count() >= 8
    estados = set(Loan.objects.values_list('status', flat=True))
    assert {'pending', 'approved', 'active', 'paid'} <= estados
    assert LoanPayment.objects.filter(status='completed').exists()
    # Hay al menos un préstamo con cuotas vencidas (la mora del demo) y uno al día.
    assert Loan.objects.filter(status='active', payment_schedules__status='overdue').exists()
    assert Loan.objects.filter(status='active').exclude(payment_schedules__status='overdue').exists()

    assert_cuadra()


@pytest.mark.django_db
def test_seed_demo_no_duplica_y_reset_vuelve_a_sembrar(tenant_schema, admin_user, media_tmp):
    _sembrar()
    prestamos = Loan.objects.count()
    _sembrar()
    assert Loan.objects.count() == prestamos

    _sembrar(reset=True, no_input=True)
    assert Loan.objects.count() == prestamos
    assert_cuadra()
