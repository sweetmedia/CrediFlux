"""Helpers de totales por moneda: `{"DOP": "100.00", "USD": "50.00"}` sin convertir entre monedas."""

from decimal import Decimal

import pytest
from django.db.models import Sum
from moneyed import Money
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIRequestFactory

from apps.core.montos import (
    agregados_por_moneda,
    moneda_con_datos,
    moneda_de_request,
    monedas_con_datos,
    sumar_por_moneda,
)

pytestmark = pytest.mark.django_db
D = Decimal


@pytest.fixture
def loan_factory(tenant_schema):
    from datetime import date
    from itertools import count

    from apps.loans.models import Customer, Loan

    n = count(1)

    def _create(principal_amount):
        i = next(n)
        cliente = Customer.objects.create(
            first_name='Juana', last_name=f'Pérez {i}', date_of_birth=date(1990, 1, 1), gender='F',
            email=f'montos{i}@crediflux.test', phone='+18095550000', address_line1='Calle 1',
            city='Santo Domingo', state='DN', postal_code='10101', id_type='cedula',
            id_number=f'002-{i:07d}-1', employment_status='employed',
        )
        return Loan.objects.create(
            customer=cliente, loan_type='personal', principal_amount=principal_amount,
            outstanding_balance=principal_amount, interest_rate=D('5.00'), interest_type='french',
            term_months=6, payment_frequency='monthly', payment_amount=Money(D('1.00'), principal_amount.currency),
            status='approved', disbursement_date=date(2026, 1, 1), first_payment_date=date(2026, 2, 1),
        )

    return _create


@pytest.fixture
def prestamos(loan_factory):
    from apps.loans.models import Loan

    loan_factory(Money(D('100.00'), 'DOP'))
    loan_factory(Money(D('50.00'), 'USD'))
    return Loan.objects.all()


def test_suma_por_moneda_con_defecto_dop(prestamos):
    r = sumar_por_moneda(prestamos, 'principal_amount_currency', Sum('principal_amount'), defecto='DOP')
    assert r == {'DOP': '100.00', 'USD': '50.00'}
    assert list(r) == ['DOP', 'USD']


def test_suma_por_moneda_defecto_usd_va_primero(prestamos):
    r = sumar_por_moneda(prestamos, 'principal_amount_currency', Sum('principal_amount'), defecto='USD')
    assert list(r) == ['USD', 'DOP']


def test_suma_acumula_varias_filas_de_una_moneda(prestamos, loan_factory):
    loan_factory(principal_amount=Money(D('20.50'), 'DOP'))
    r = sumar_por_moneda(prestamos, 'principal_amount_currency', Sum('principal_amount'), defecto='DOP')
    assert r == {'DOP': '120.50', 'USD': '50.00'}


def test_suma_sin_filas_es_vacia(prestamos):
    r = sumar_por_moneda(prestamos.none(), 'principal_amount_currency', Sum('principal_amount'), defecto='DOP')
    assert r == {}


def test_suma_descarta_monedas_en_cero_o_nulas(prestamos, loan_factory):
    loan_factory(principal_amount=Money(D('0.00'), 'EUR'))
    r = sumar_por_moneda(prestamos, 'principal_amount_currency', Sum('principal_amount'), defecto='DOP')
    assert 'EUR' not in r


def test_la_moneda_por_defecto_sin_datos_no_aparece(prestamos):
    r = sumar_por_moneda(
        prestamos.filter(principal_amount_currency='USD'),
        'principal_amount_currency',
        Sum('principal_amount'),
        defecto='DOP',
    )
    assert r == {'USD': '50.00'}


def test_agregados_por_moneda_varios_sum_a_la_vez(prestamos):
    r = agregados_por_moneda(
        prestamos,
        'principal_amount_currency',
        defecto='DOP',
        capital=Sum('principal_amount'),
        saldo=Sum('outstanding_balance'),
    )
    assert list(r) == ['DOP', 'USD']
    assert r['DOP']['capital'] == D('100.00')
    assert r['USD']['capital'] == D('50.00')
    assert r['USD']['saldo'] == D('50.00')


def test_monedas_con_datos_incluye_la_por_defecto_primero(prestamos):
    assert monedas_con_datos(prestamos, 'principal_amount_currency', defecto='DOP') == ['DOP', 'USD']
    assert monedas_con_datos(prestamos, 'principal_amount_currency', defecto='USD') == ['USD', 'DOP']
    solo_usd = prestamos.filter(principal_amount_currency='USD')
    assert monedas_con_datos(solo_usd, 'principal_amount_currency', defecto='DOP') == ['DOP', 'USD']
    assert monedas_con_datos(prestamos.none(), 'principal_amount_currency', defecto='DOP') == ['DOP']


def _request(query=''):
    from rest_framework.request import Request

    return Request(APIRequestFactory().get('/x/' + query))


def test_moneda_de_request_por_defecto_y_valida():
    assert moneda_de_request(_request(), defecto='DOP') == 'DOP'
    assert moneda_de_request(_request('?moneda=USD'), defecto='DOP') == 'USD'


@pytest.mark.parametrize('valor', ['usd', 'US', 'DOLAR', '12A', ''])
def test_moneda_de_request_rechaza_codigos_invalidos(valor):
    if valor == '':
        assert moneda_de_request(_request('?moneda='), defecto='DOP') == 'DOP'
        return
    with pytest.raises(ValidationError):
        moneda_de_request(_request(f'?moneda={valor}'), defecto='DOP')


def test_moneda_con_datos_prefiere_la_por_defecto_si_tiene_datos():
    assert moneda_con_datos({'DOP', 'USD'}, defecto='DOP') == 'DOP'
    # Sin datos en la por defecto, la primera moneda (por código) que los tenga.
    assert moneda_con_datos({'USD', 'EUR'}, defecto='DOP') == 'EUR'
    # Sin ninguna moneda con datos, la por defecto.
    assert moneda_con_datos(set(), defecto='DOP') == 'DOP'
    assert moneda_con_datos({'USD': '5.00'}, defecto='DOP') == 'USD'
