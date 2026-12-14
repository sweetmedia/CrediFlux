"""Asistente de IA: los totales van por moneda («RD$ … · US$ …»), nunca una suma única."""
from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money

from apps.ai import tools
from apps.ai.tools import con_usuario

pytestmark = pytest.mark.django_db
D = Decimal


def _cliente(n, ingreso=None):
    from apps.loans.models import Customer

    return Customer.objects.create(
        first_name='Luis', last_name=f'Gómez {n}', date_of_birth=date(1985, 3, 3), gender='M',
        email=f'luis{n}@crediflux.test', phone='+18095551299', address_line1='Calle 9',
        city='Santo Domingo', state='DN', postal_code='10101', id_type='cedula',
        id_number=f'001-77700{n:02d}-1', employment_status='employed', monthly_income=ingreso,
    )


def _prestamo(cliente, monto, moneda, status='active'):
    from apps.loans.models import Loan

    return Loan.objects.create(
        customer=cliente, loan_type='personal', principal_amount=Money(D(monto), moneda),
        interest_rate=D('5.00'), interest_type='french', term_months=6,
        payment_frequency='monthly', payment_amount=Money(D('1.00'), moneda), status=status,
        disbursement_date=date(2026, 1, 1), first_payment_date=date(2026, 2, 1),
    )


def _cuota(loan, n, vence, total, status='pending'):
    from apps.loans.models import LoanSchedule

    moneda = loan.principal_amount.currency.code
    return LoanSchedule.objects.create(
        loan=loan, installment_number=n, due_date=vence, total_amount=Money(D(total), moneda),
        principal_amount=Money(D(total), moneda), interest_amount=Money(D('0'), moneda), status=status,
    )


def _pago(loan, monto, fecha):
    from apps.loans.models import LoanPayment

    moneda = loan.principal_amount.currency.code
    return LoanPayment.objects.create(
        loan=loan, payment_date=fecha, amount=Money(D(monto), moneda),
        payment_method='cash', status='completed',
    )


def _llamar(user, herramienta, *args):
    with con_usuario(user):
        return herramienta(*args)


@pytest.fixture
def viewer(user_factory):
    return user_factory(role='viewer')


@pytest.fixture
def cartera_mixta(tenant_schema):
    """Un cliente con un préstamo en RD$ y otro en US$, cuotas y pagos de hoy en ambas."""
    hoy = timezone.localdate()
    cliente = _cliente(1, Money(D('50000.00'), 'DOP'))
    dop = _prestamo(cliente, '10000.00', 'DOP')
    usd = _prestamo(cliente, '1200.00', 'USD')
    _cuota(dop, 1, hoy - timedelta(days=5), '2000.00', 'overdue')
    _cuota(dop, 2, hoy + timedelta(days=2), '5000.00')
    _cuota(usd, 1, hoy - timedelta(days=5), '300.00', 'overdue')
    _cuota(usd, 2, hoy + timedelta(days=2), '250.00')
    _pago(dop, '700.00', hoy)
    _pago(usd, '40.00', hoy)
    return cliente, dop, usd


def test_dashboard_resumen_separa_las_monedas(viewer, cartera_mixta):
    salida = _llamar(viewer, tools.dashboard_resumen)
    assert 'Cartera total: RD$ 10,000.00 · US$ 1,200.00' in salida
    assert 'Monto vencido: RD$ 2,000.00 · US$ 300.00' in salida
    assert 'Cobros realizados: RD$ 700.00 · US$ 40.00 (2 pagos)' in salida
    assert '11,200' not in salida


def test_dashboard_resumen_solo_en_pesos_se_ve_igual(viewer, tenant_schema):
    cliente = _cliente(2)
    _prestamo(cliente, '10000.00', 'DOP')
    salida = _llamar(viewer, tools.dashboard_resumen)
    assert 'Cartera total: RD$ 10,000.00' in salida
    assert 'Monto vencido: RD$ 0.00' in salida
    assert 'Cobros realizados: RD$ 0.00 (0 pagos)' in salida
    assert '·' not in salida and 'US$' not in salida


def test_resumen_cliente_suma_por_moneda(viewer, cartera_mixta):
    cliente, _, _ = cartera_mixta
    salida = _llamar(viewer, tools.resumen_cliente, cliente.customer_id)
    assert 'Total desembolsado: RD$ 10,000.00 · US$ 1,200.00' in salida
    assert 'Total pagado: RD$ 700.00 · US$ 40.00' in salida


def test_proyeccion_cobros_por_moneda(viewer, cartera_mixta):
    salida = _llamar(viewer, tools.proyeccion_cobros, 7)
    dia = (timezone.localdate() + timedelta(days=2)).strftime('%a %d/%m')
    assert f'{dia}: 2 cuotas = RD$ 5,000.00 · US$ 250.00' in salida
    assert 'Total esperado: RD$ 5,000.00 · US$ 250.00 (2 cuotas)' in salida


def test_analizar_riesgo_razon_solo_con_la_moneda_del_ingreso(viewer, cartera_mixta):
    cliente, _, _ = cartera_mixta
    salida = _llamar(viewer, tools.analizar_riesgo_cliente, cliente.customer_id)
    # Obligaciones: la cuota pendiente del préstamo en RD$ (5,000) sobre 50,000 de ingreso.
    assert 'Ratio deuda/ingreso: 10.0% parcial (sin obligaciones en otra moneda)' in salida
    assert 'Obligaciones mensuales: RD$ 5,000.00' in salida
    assert 'Obligaciones en otras monedas (fuera de la razón): US$ 250.00' in salida
    assert 'Aprobación recomendada' not in salida
    assert 'revisión manual' in salida


def test_analizar_riesgo_sin_ingreso_usa_la_moneda_por_defecto(viewer, tenant_schema):
    cliente = _cliente(3)
    hoy = timezone.localdate()
    _cuota(_prestamo(cliente, '1200.00', 'USD'), 1, hoy + timedelta(days=3), '250.00')
    salida = _llamar(viewer, tools.analizar_riesgo_cliente, cliente.customer_id)
    assert 'Ingreso mensual: RD$ 0.00' in salida
    assert 'Obligaciones mensuales: RD$ 0.00' in salida
    assert 'Obligaciones en otras monedas (fuera de la razón): US$ 250.00' in salida


def test_analizar_riesgo_de_una_sola_moneda_no_lista_otras(viewer, tenant_schema):
    cliente = _cliente(4, Money(D('50000.00'), 'DOP'))
    _cuota(_prestamo(cliente, '10000.00', 'DOP'), 1, timezone.localdate() + timedelta(days=3), '5000.00')
    salida = _llamar(viewer, tools.analizar_riesgo_cliente, cliente.customer_id)
    assert 'Obligaciones mensuales: RD$ 5,000.00' in salida
    assert 'otras monedas' not in salida
    assert 'parcial' not in salida and 'revisión manual' not in salida


def _cliente_confiable(n, prestamos):
    """Cliente con 3 años en el empleo, una cuota pagada y una pendiente por préstamo."""
    cliente = _cliente(n, Money(D('50000.00'), 'DOP'))
    cliente.employment_start_date = timezone.localdate() - timedelta(days=3 * 365)
    cliente.save(update_fields=['employment_start_date'])
    hoy = timezone.localdate()
    for monto, moneda, cuota in prestamos:
        loan = _prestamo(cliente, monto, moneda)
        _cuota(loan, 1, hoy - timedelta(days=20), cuota, 'paid')
        _cuota(loan, 2, hoy + timedelta(days=10), cuota)
    return cliente


def test_analizar_riesgo_solo_deudas_en_otra_moneda_no_recomienda_aprobar(viewer, tenant_schema):
    # Ingreso en RD$ y todas las deudas en US$: antes la razón daba 0 % y salía «Aprobación recomendada».
    cliente = _cliente_confiable(5, [('1200.00', 'USD', '900.00')])
    salida = _llamar(viewer, tools.analizar_riesgo_cliente, cliente.customer_id)
    assert 'Aprobación recomendada' not in salida
    assert 'Ratio deuda/ingreso: 0.0% parcial (sin obligaciones en otra moneda)' in salida
    assert 'Obligaciones en otras monedas (fuera de la razón): US$ 900.00' in salida
    assert 'revisión manual' in salida
    # Sin el factor de deuda, el puntaje se reparte entre pagos (2/3) y empleo (1/3): 100.
    assert 'Puntaje total: 100/100' in salida


def test_analizar_riesgo_mixto_es_parcial_y_reparte_el_peso(viewer, tenant_schema):
    cliente = _cliente_confiable(6, [('10000.00', 'DOP', '25000.00'), ('1200.00', 'USD', '300.00')])
    salida = _llamar(viewer, tools.analizar_riesgo_cliente, cliente.customer_id)
    # 25,000 / 50,000 = 50 % (parcial); el puntaje ya no usa esa razón: 100, no 87.
    assert 'Ratio deuda/ingreso: 50.0% parcial (sin obligaciones en otra moneda)' in salida
    assert 'Puntaje total: 100/100' in salida
    assert 'Aprobación recomendada' not in salida
    assert 'US$ 300.00' in salida


def test_analizar_riesgo_sin_ingreso_con_deuda_en_otra_moneda_no_es_parcial(viewer, tenant_schema):
    # Sin ingreso la razón no se conoce (no es parcial): el factor de deuda sigue en 0 como antes.
    cliente = _cliente_confiable(8, [('1200.00', 'USD', '900.00')])
    cliente.monthly_income = None
    cliente.save(update_fields=['monthly_income'])
    salida = _llamar(viewer, tools.analizar_riesgo_cliente, cliente.customer_id)
    # 100 × 0.5 + 100 × 0.25 + 0 × 0.25 = 75.
    assert 'Puntaje total: 75/100 → Riesgo: 🟡 MODERADO' in salida
    assert 'preliminar' not in salida and 'parcial' not in salida
    assert 'Ratio deuda/ingreso: 100.0% (score: 0/100)' in salida
    assert 'Obligaciones en otras monedas (fuera de la razón): US$ 900.00' in salida
    assert 'revisión manual' in salida and 'US$ 900.00) requieren revisión manual' in salida


def test_analizar_riesgo_solo_en_pesos_sigue_igual(viewer, tenant_schema):
    cliente = _cliente_confiable(7, [('10000.00', 'DOP', '25000.00')])
    salida = _llamar(viewer, tools.analizar_riesgo_cliente, cliente.customer_id)
    # 100 × 0.5 + 100 × 0.25 + 50 × 0.25 = 87.5 → 88, riesgo bajo.
    assert 'Puntaje total: 88/100 → Riesgo: 🟢 BAJO' in salida
    assert 'Ratio deuda/ingreso: 50.0% (score: 50/100)' in salida
    assert 'Cliente confiable. Aprobación recomendada.' in salida
