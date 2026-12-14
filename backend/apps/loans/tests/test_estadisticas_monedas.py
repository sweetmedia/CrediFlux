"""`dashboard_statistics` y las estadísticas de un cliente dan sus montos por moneda."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money

pytestmark = pytest.mark.django_db
D = Decimal


@pytest.fixture
def cartera(loan_factory, customer_factory):
    from apps.loans.models import LoanPayment, LoanSchedule

    hoy = timezone.localdate()
    cliente = customer_factory()
    dop = loan_factory(customer=cliente, status='active', disbursement_date=hoy - timedelta(days=10))
    usd = loan_factory(customer=cliente, status='active', disbursement_date=hoy - timedelta(days=10),
                       principal_amount=Money(D('1000.00'), 'USD'), payment_amount=Money(D('1.00'), 'USD'))
    LoanSchedule.objects.create(
        loan=usd, installment_number=1, due_date=hoy - timedelta(days=3),
        total_amount=Money(D('200.00'), 'USD'), principal_amount=Money(D('200.00'), 'USD'),
        interest_amount=Money(D('0'), 'USD'), status='overdue',
    )
    for loan, monto in ((dop, '500.00'), (usd, '50.00')):
        LoanPayment.objects.create(
            loan=loan, payment_date=hoy, amount=Money(D(monto), loan.principal_amount.currency.code),
            payment_method='cash', status='completed',
        )
    return cliente, dop, usd


def test_dashboard_statistics_por_moneda(auth_client, cartera):
    _, dop, usd = cartera
    dop.refresh_from_db()
    usd.refresh_from_db()
    saldos = {'DOP': f'{dop.outstanding_balance.amount:.2f}', 'USD': f'{usd.outstanding_balance.amount:.2f}'}
    data = auth_client.get('/api/loans/dashboard_statistics/').json()
    fin = data['financial']
    assert fin['total_disbursed'] == {'DOP': '10000.00', 'USD': '1000.00'}
    assert fin['total_outstanding'] == saldos
    assert fin['total_portfolio_amount'] == saldos
    assert fin['total_overdue_amount'] == {'USD': saldos['USD']}
    assert fin['collections_today'] == {'DOP': '500.00', 'USD': '50.00'}
    # El % de mora se calcula dentro de una moneda (la pedida; por defecto, la de la financiera).
    assert fin['moneda'] == 'DOP'
    assert fin['overdue_percentage'] == 0
    fin_usd = auth_client.get('/api/loans/dashboard_statistics/?moneda=USD').json()['financial']
    assert fin_usd['overdue_percentage'] == 100.0
    mes = data['charts']['monthly_disbursements'][-1]
    assert mes['amount'] == {'DOP': '10000.00', 'USD': '1000.00'}
    assert data['charts']['monthly_collections'][-1]['amount'] == {'DOP': '500.00', 'USD': '50.00'}
    top = data['top_overdue_customers'][0]
    assert top['loan_number'] == usd.loan_number and top['currency'] == 'USD'


def test_estadisticas_de_cliente_por_moneda(auth_client, cartera):
    cliente, dop, usd = cartera
    usd.refresh_from_db()
    data = auth_client.get(f'/api/loans/customers/{cliente.id}/statistics/').json()
    assert data['total_loans'] == 2
    assert data['total_borrowed'] == {'DOP': '10000.00', 'USD': '1000.00'}
    assert data['total_outstanding'] == {'DOP': '10000.00', 'USD': f'{usd.outstanding_balance.amount:.2f}'}


def test_estadisticas_de_cliente_sin_prestamos(auth_client, customer_factory):
    cliente = customer_factory()
    data = auth_client.get(f'/api/loans/customers/{cliente.id}/statistics/').json()
    assert data['total_borrowed'] == {} and data['total_outstanding'] == {}


def test_dashboard_statistics_solo_usd_el_pct_de_mora_va_sobre_us(auth_client, loan_factory, customer_factory):
    # Financiera en RD$ con cartera sólo en US$: el % de mora se mide en US$, no da 0 %.
    from apps.loans.models import LoanSchedule

    hoy = timezone.localdate()
    usd = loan_factory(customer=customer_factory(), status='active', disbursement_date=hoy - timedelta(days=10),
                       principal_amount=Money(D('1000.00'), 'USD'), payment_amount=Money(D('1.00'), 'USD'))
    LoanSchedule.objects.create(
        loan=usd, installment_number=1, due_date=hoy - timedelta(days=3),
        total_amount=Money(D('200.00'), 'USD'), principal_amount=Money(D('200.00'), 'USD'),
        interest_amount=Money(D('0'), 'USD'), status='overdue',
    )
    fin = auth_client.get('/api/loans/dashboard_statistics/').json()['financial']
    assert fin['moneda'] == 'USD'
    assert fin['overdue_percentage'] == 100.0
    # Con `?moneda=` explícito manda lo pedido, aunque no tenga datos.
    assert auth_client.get('/api/loans/dashboard_statistics/?moneda=DOP').json()['financial']['overdue_percentage'] == 0
