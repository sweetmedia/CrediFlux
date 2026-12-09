"""Asistente de IA: cada monto de un objeto sale en la moneda de ese objeto."""
from datetime import date
from decimal import Decimal

import pytest
from moneyed import Money

from apps.ai import agents, tools
from apps.ai.tools import con_usuario

pytestmark = pytest.mark.django_db


@pytest.fixture
def cartera_usd(tenant_schema):
    """Cliente con ingreso en US$, un préstamo activo en US$ y una cuota vencida en US$."""
    from apps.loans.models import Customer, Loan, LoanSchedule

    cliente = Customer.objects.create(
        first_name='Ana', last_name='Pérez', date_of_birth=date(1985, 3, 3), gender='F',
        email='ana@crediflux.test', phone='+18095551235', address_line1='Calle 3',
        city='Santo Domingo', state='DN', postal_code='10101', id_type='cedula',
        id_number='001-7654322-0', employment_status='employed',
        monthly_income=Money(Decimal('3000.00'), 'USD'),
    )
    prestamo = Loan.objects.create(
        customer=cliente, loan_type='personal', principal_amount=Money(Decimal('1200.00'), 'USD'),
        interest_rate=Decimal('5.00'), interest_type='french', term_months=6,
        payment_frequency='monthly', payment_amount=Money(Decimal('1.00'), 'USD'), status='active',
        disbursement_date=date(2026, 1, 1), first_payment_date=date(2026, 2, 1),
    )
    LoanSchedule.objects.create(
        loan=prestamo, installment_number=1, due_date=date(2026, 2, 1),
        total_amount=Money(Decimal('250.00'), 'USD'), principal_amount=Money(Decimal('200.00'), 'USD'),
        interest_amount=Money(Decimal('50.00'), 'USD'), status='overdue',
    )
    return cliente, prestamo


def _llamar(user, herramienta, *args):
    with con_usuario(user):
        return herramienta(*args)


def test_resumen_cliente_lista_el_prestamo_y_el_ingreso_en_su_moneda(user_factory, cartera_usd):
    cliente, prestamo = cartera_usd
    salida = _llamar(user_factory(role='viewer'), tools.resumen_cliente, cliente.customer_id)
    assert f'Préstamo {prestamo.loan_number}: US$ 1,200.00' in salida
    assert 'Ingreso mensual: US$ 3,000.00' in salida


def test_analizar_riesgo_muestra_ingreso_y_obligaciones_con_su_simbolo(user_factory, cartera_usd):
    cliente, _ = cartera_usd
    salida = _llamar(user_factory(role='viewer'), tools.analizar_riesgo_cliente, cliente.customer_id)
    assert 'Ingreso mensual: US$ 3,000.00' in salida
    assert 'RD$' not in salida


def test_clientes_en_mora_pone_la_cuota_en_la_moneda_de_su_prestamo(user_factory, cartera_usd):
    salida = _llamar(user_factory(role='viewer'), tools.clientes_en_mora)
    assert 'US$ 250.00' in salida and 'RD$' not in salida


def test_calcular_prestamo_usa_la_moneda_por_defecto_de_la_financiera(tenant_schema):
    antes = tenant_schema.default_currency
    tenant_schema.default_currency = 'USD'
    tenant_schema.save()
    try:
        salida = tools.calcular_prestamo(1000, 2, 10, 'flat')
    finally:
        tenant_schema.default_currency = antes
        tenant_schema.save()
    assert 'Monto: US$ 1,000.00' in salida
    assert 'RD$' not in salida


def test_calcular_prestamo_en_pesos_sigue_en_rd(tenant_schema):
    assert 'Monto: RD$ 1,000.00' in tools.calcular_prestamo(1000, 2, 10, 'flat')


def test_los_prompts_no_fijan_rd():
    for agente in (agents.CrediFluxAssistant, agents.CrediFluxLiteAgent):
        assert 'RD$' not in agente.system_prompt
        assert 'símbolo de su moneda' in agente.system_prompt
