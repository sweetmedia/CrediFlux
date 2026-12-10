"""Estado de cuenta del cliente: los 4 totales del resumen van por moneda, una línea por moneda."""

from decimal import Decimal

import pytest
from moneyed import Money
from reportlab import rl_config

pytestmark = pytest.mark.django_db
D = Decimal


@pytest.fixture(autouse=True)
def pdf_en_claro(monkeypatch):
    monkeypatch.setattr(rl_config, 'pageCompression', 0)


def _texto(customer):
    from apps.loans.reports import CustomerStatementReport

    return CustomerStatementReport(customer).generate().decode('latin-1')


def test_cliente_con_dop_y_usd_tiene_una_linea_por_moneda(loan_factory, customer_factory):
    from apps.loans.reports import CustomerStatementReport

    cliente = customer_factory()
    loan_factory(customer=cliente, status='active')  # RD$ 10,000
    loan_factory(customer=cliente, status='active', principal_amount=Money(D('1000.00'), 'USD'),
                 payment_amount=Money(D('1.00'), 'USD'))

    lineas = CustomerStatementReport(cliente)._lineas_resumen(cliente.loans.filter(status='active'))
    assert lineas == [
        ('Total cartera activa:', 'RD$ 10,000.00'),
        ('', 'US$ 1,000.00'),
        ('Total pagado:', 'RD$ 0.00'),
        ('', 'US$ 0.00'),
        ('Total pendiente:', 'RD$ 10,000.00'),
        ('', 'US$ 1,000.00'),
        ('Total mora:', 'RD$ 0.00'),
        ('', 'US$ 0.00'),
    ]
    texto = _texto(cliente)
    assert '(US$ 0.00)' in texto
    assert '11,000.00' not in texto


def test_cliente_solo_en_pesos_se_ve_igual(loan_factory, customer_factory):
    from apps.loans.reports import CustomerStatementReport

    cliente = customer_factory()
    loan_factory(customer=cliente, status='active')
    lineas = CustomerStatementReport(cliente)._lineas_resumen(cliente.loans.filter(status='active'))
    assert lineas == [
        ('Total cartera activa:', 'RD$ 10,000.00'),
        ('Total pagado:', 'RD$ 0.00'),
        ('Total pendiente:', 'RD$ 10,000.00'),
        ('Total mora:', 'RD$ 0.00'),
    ]
    assert 'US$' not in _texto(cliente)


def test_cliente_solo_en_usd_no_muestra_rd(loan_factory, customer_factory):
    from apps.loans.reports import CustomerStatementReport

    cliente = customer_factory()
    loan_factory(customer=cliente, status='active', principal_amount=Money(D('1000.00'), 'USD'),
                 payment_amount=Money(D('1.00'), 'USD'))
    lineas = CustomerStatementReport(cliente)._lineas_resumen(cliente.loans.filter(status='active'))
    assert [v for _, v in lineas] == ['US$ 1,000.00', 'US$ 0.00', 'US$ 1,000.00', 'US$ 0.00']
    assert 'RD$' not in _texto(cliente)


def test_cliente_sin_prestamos_activos_muestra_cero_en_la_por_defecto(customer_factory):
    from apps.loans.reports import CustomerStatementReport

    cliente = customer_factory()
    lineas = CustomerStatementReport(cliente)._lineas_resumen(cliente.loans.none())
    assert [v for _, v in lineas] == ['RD$ 0.00'] * 4
