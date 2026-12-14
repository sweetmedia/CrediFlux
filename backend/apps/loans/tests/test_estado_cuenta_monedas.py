"""Estado de cuenta del cliente (WeasyPrint): cada préstamo en su moneda y el resumen con una línea por moneda."""

from decimal import Decimal

import pytest
from moneyed import Money

from apps.core.tests.printing_utils import pdf_text

pytestmark = pytest.mark.django_db
D = Decimal
USD = {'principal_amount': Money(D('1000.00'), 'USD'), 'payment_amount': Money(D('1.00'), 'USD')}


def _contexto(customer):
    from apps.loans.printing.statement import statement_context

    return statement_context(customer)


def _texto(customer):
    from apps.loans.printing.statement import render_statement

    return pdf_text(render_statement(customer))


def _resumen(totals):
    return [(t['moneda'], t['portfolio'], t['paid'], t['pending'], t['late_fee']) for t in totals]


def test_cliente_con_dop_y_usd_tiene_una_linea_por_moneda(loan_factory, customer_factory):
    cliente = customer_factory()
    loan_factory(customer=cliente, status='active')  # RD$ 10,000
    loan_factory(customer=cliente, status='active', **USD)

    assert _resumen(_contexto(cliente)['totals']) == [
        ('DOP', D('10000.00'), D('0.00'), D('10000.00'), D('0.00')),
        ('USD', D('1000.00'), D('0.00'), D('1000.00'), D('0.00')),
    ]
    texto = _texto(cliente)
    assert 'RD$ 10,000.00' in texto and 'US$ 1,000.00' in texto
    assert '11,000.00' not in texto


def test_la_moneda_por_defecto_va_primero_aunque_el_codigo_sea_mayor(loan_factory, customer_factory, tenant_schema):
    from apps.tenants.models import Tenant

    cliente = customer_factory()
    loan_factory(customer=cliente, status='active', **USD)
    loan_factory(customer=cliente, status='active')
    antes = tenant_schema.default_currency
    Tenant.objects.filter(pk=tenant_schema.pk).update(default_currency='USD')
    try:
        tenant_schema.refresh_from_db()
        assert [t['moneda'] for t in _contexto(cliente)['totals']] == ['USD', 'DOP']
    finally:
        Tenant.objects.filter(pk=tenant_schema.pk).update(default_currency=antes)
        tenant_schema.refresh_from_db()


def test_cliente_solo_en_pesos_se_ve_igual(loan_factory, customer_factory):
    cliente = customer_factory()
    loan_factory(customer=cliente, status='active')
    assert [t['moneda'] for t in _contexto(cliente)['totals']] == ['DOP']
    assert 'US$' not in _texto(cliente)


def test_cliente_solo_en_usd_no_muestra_rd(loan_factory, customer_factory):
    cliente = customer_factory()
    loan_factory(customer=cliente, status='active', **USD)
    assert [t['moneda'] for t in _contexto(cliente)['totals']] == ['USD']
    texto = _texto(cliente)
    assert 'US$ 1,000.00' in texto
    assert 'RD$' not in texto


def test_cliente_sin_prestamos_activos_muestra_cero_en_la_por_defecto(customer_factory):
    cliente = customer_factory()
    assert _resumen(_contexto(cliente)['totals']) == [('DOP', D('0.00'), D('0.00'), D('0.00'), D('0.00'))]
    assert 'RD$ 0.00' in _texto(cliente)


def test_cada_prestamo_con_el_simbolo_de_su_moneda(loan_factory, customer_factory):
    cliente = customer_factory()
    from apps.loans.views import LoanViewSet

    usd = loan_factory(customer=cliente, status='active', **USD)
    dop = loan_factory(customer=cliente, status='active')
    for loan in (usd, dop):
        LoanViewSet()._generate_payment_schedule(loan)
    texto = _texto(cliente)
    assert usd.loan_number in texto and dop.loan_number in texto
    bloques = {b['loan'].pk: b for b in _contexto(cliente)['blocks']}
    assert bloques[usd.pk]['simbolo'] == 'US$' and bloques[dop.pk]['simbolo'] == 'RD$'
    assert 'Totales (US$)' in texto and 'Totales (RD$)' in texto
