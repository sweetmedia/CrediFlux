"""Listas de préstamos, pagos y clientes: un total por moneda (sin mezclar RD$ con US$)."""

from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money

from apps.loans.models import Loan, LoanPayment

pytestmark = pytest.mark.django_db
D = Decimal


def _prestamo(loan_factory, customer, moneda, monto, **extra):
    loan = loan_factory(
        customer=customer, status='active',
        principal_amount=Money(D(monto), moneda), payment_amount=Money(D('1.00'), moneda),
        **extra,
    )
    Loan.objects.filter(pk=loan.pk).update(
        outstanding_balance=Money(D(monto), moneda), total_paid=Money(D('0'), moneda),
    )
    loan.refresh_from_db()
    return loan


@pytest.fixture
def dos_monedas(customer_factory, loan_factory):
    cliente = customer_factory()
    hoy = timezone.localdate()
    dop = _prestamo(loan_factory, cliente, 'DOP', '10000.00', disbursement_date=hoy)
    usd = _prestamo(loan_factory, cliente, 'USD', '500.00', disbursement_date=hoy)
    return {'cliente': cliente, 'dop': dop, 'usd': usd}


def _pagar(auth_client, loan, monto, **extra):
    resp = auth_client.post(
        '/api/loans/payments/',
        {'loan': str(loan.id), 'amount': monto, 'payment_method': 'cash', **extra},
        format='json',
    )
    assert resp.status_code == 201, resp.content
    return LoanPayment.objects.get(pk=resp.json()['id'])


def test_stats_de_prestamos_separa_por_moneda(auth_client, dos_monedas):
    data = auth_client.get('/api/loans/stats/').json()
    assert data['active_balance'] == {'DOP': '10000.00', 'USD': '500.00'}
    assert data['disbursed_month_amount'] == {'DOP': '10000.00', 'USD': '500.00'}
    assert data['pending_amount'] == {}
    assert data['overdue_30_amount'] == {}
    assert data['active_count'] == 2


def test_stats_de_prestamos_solo_usd_no_pinta_dop(auth_client, customer_factory, loan_factory):
    _prestamo(loan_factory, customer_factory(), 'USD', '700.00')
    data = auth_client.get('/api/loans/stats/').json()
    assert data['active_balance'] == {'USD': '700.00'}


def test_statistics_de_prestamos_separa_por_moneda(auth_client, dos_monedas):
    Loan.objects.filter(pk=dos_monedas['usd'].pk).update(total_paid=Money(D('50.00'), 'USD'))
    data = auth_client.get('/api/loans/statistics/').json()
    assert data['total_disbursed'] == {'DOP': '10000.00', 'USD': '500.00'}
    assert data['total_outstanding'] == {'DOP': '10000.00', 'USD': '500.00'}
    assert data['total_collected'] == {'USD': '50.00'}


def test_stats_de_pagos_separa_por_moneda(auth_client, dos_monedas):
    _pagar(auth_client, dos_monedas['dop'], '200.00')
    _pagar(auth_client, dos_monedas['dop'], '100.00', payment_method='bank_transfer')
    _pagar(auth_client, dos_monedas['usd'], '50.00')
    data = auth_client.get('/api/loans/payments/stats/').json()
    assert data['today']['amount'] == {'DOP': '300.00', 'USD': '50.00'}
    assert data['today']['count'] == 3
    assert data['month']['amount'] == {'DOP': '300.00', 'USD': '50.00'}
    assert data['month']['late_fee_amount'] == {}
    assert data['reversed_month']['amount'] == {}
    # El % de cada método es sobre el total de RD$; el de US$ queda fuera de la cuenta.
    por_metodo = {(m['method']): m for m in data['methods']}
    assert por_metodo['cash']['amount'] == {'DOP': '200.00', 'USD': '50.00'}
    assert por_metodo['cash']['pct'] == '66.67'
    assert por_metodo['bank_transfer']['amount'] == {'DOP': '100.00'}
    assert por_metodo['bank_transfer']['pct'] == '33.33'


def test_stats_de_pagos_mes_vacio_da_objetos_vacios(auth_client, dos_monedas):
    data = auth_client.get('/api/loans/payments/stats/', {'month': '2020-01'}).json()
    assert data['month']['amount'] == {}
    assert data['methods'] == []


def test_balance_de_cliente_por_moneda(auth_client, dos_monedas):
    filas = {f['id']: f for f in auth_client.get('/api/loans/customers/').json()['results']}
    fila = filas[str(dos_monedas['cliente'].id)]
    assert fila['total_balance'] == {'DOP': '10000.00', 'USD': '500.00'}


def test_cliente_sin_prestamos_activos_balance_vacio(auth_client, customer_factory):
    cliente = customer_factory()
    filas = {f['id']: f for f in auth_client.get('/api/loans/customers/').json()['results']}
    assert filas[str(cliente.id)]['total_balance'] == {}


def test_orden_por_balance_usa_solo_la_moneda_por_defecto(auth_client, customer_factory, loan_factory):
    # El cliente con US$ 9,000 NO debe ir por encima del de RD$ 5,000.
    chico = customer_factory()
    grande_usd = customer_factory()
    _prestamo(loan_factory, chico, 'DOP', '5000.00')
    _prestamo(loan_factory, grande_usd, 'USD', '9000.00')
    ids = [f['id'] for f in auth_client.get('/api/loans/customers/', {'ordering': '-_total_balance'}).json()['results']]
    assert ids.index(str(chico.id)) < ids.index(str(grande_usd.id))


def test_stats_de_pagos_solo_usd_el_pct_va_sobre_us(auth_client, customer_factory, loan_factory):
    # Financiera en RD$ sin cobros en RD$ este mes: el % del método se mide en US$, no da 0 %.
    usd = _prestamo(loan_factory, customer_factory(), 'USD', '500.00', disbursement_date=timezone.localdate())
    _pagar(auth_client, usd, '30.00')
    _pagar(auth_client, usd, '10.00', payment_method='bank_transfer')
    data = auth_client.get('/api/loans/payments/stats/').json()
    por_metodo = {m['method']: m for m in data['methods']}
    assert por_metodo['cash']['pct'] == '75.00'
    assert por_metodo['bank_transfer']['pct'] == '25.00'
    assert data['methods'][0]['method'] == 'cash'
