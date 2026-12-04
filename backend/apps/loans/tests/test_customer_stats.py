"""Task 9: conteos de la lista de clientes y columnas por fila sin N+1.

«En mora» = cliente con un préstamo activo que tiene una cuota vencida sin pagar
(pendiente, parcial o vencida con fecha anterior a hoy): la misma regla del
tablero (`dashboard_statistics`).
"""

from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money

STATS_URL = "/api/loans/customers/stats/"
LIST_URL = "/api/loans/customers/"


@pytest.fixture
def escenario(customer_factory, loan_factory, active_loan, admin_user):
    """Cuatro clientes: uno en mora (préstamo activo con cuotas vencidas), uno al día
    (préstamo activo sin cuotas vencidas), uno inactivo y uno en lista negra.
    Sólo el de mora es «nuevo del mes»; los demás se registraron hace meses."""
    from apps.loans.models import Customer, LoanPayment, LoanSchedule

    moroso = active_loan.customer  # cronograma desde feb-2026: todo vencido

    al_dia = customer_factory(first_name="Al", last_name="Día")
    prestamo = loan_factory(customer=al_dia, status="active")
    LoanSchedule.objects.create(
        loan=prestamo, installment_number=1, due_date=timezone.localdate() + timedelta(days=10),
        total_amount=Money(Decimal("1000"), "DOP"), principal_amount=Money(Decimal("800"), "DOP"),
        interest_amount=Money(Decimal("200"), "DOP"), status="pending",
    )
    LoanPayment.objects.create(
        loan=prestamo, amount=Money(Decimal("300.00"), "DOP"), payment_method="cash",
        status="completed", payment_date=date(2026, 3, 5), created_by=admin_user,
    )
    LoanPayment.objects.create(  # anulado: no cuenta como último pago
        loan=prestamo, amount=Money(Decimal("100.00"), "DOP"), payment_method="cash",
        status="cancelled", payment_date=date(2026, 4, 9), created_by=admin_user,
    )

    inactivo = customer_factory(status="inactive")
    negra = customer_factory(status="blacklisted")

    viejo = timezone.now() - timedelta(days=200)
    Customer.objects.filter(pk__in=[al_dia.pk, inactivo.pk, negra.pk]).update(created_at=viejo)
    Customer.objects.filter(pk=moroso.pk).update(created_at=timezone.now())
    return {"moroso": moroso, "al_dia": al_dia, "prestamo_al_dia": prestamo, "inactivo": inactivo, "negra": negra}


@pytest.mark.django_db
def test_stats_cuenta_en_la_bd(auth_client, escenario):
    resp = auth_client.get(STATS_URL)
    assert resp.status_code == 200, resp.content
    assert resp.json() == {
        "total": 4,
        "active": 2,
        "inactive": 1,
        "blacklisted": 1,
        "in_arrears": 1,
        "new_this_month": 1,
    }


@pytest.mark.django_db
def test_stats_respeta_la_busqueda(auth_client, escenario):
    resp = auth_client.get(STATS_URL, {"search": "Día"})
    assert resp.status_code == 200
    assert resp.json()["total"] == 1


def test_stats_exige_customers_view(api_client, user_factory, tenant_schema):
    from tests.authz_helpers import cambiar_rol

    cambiar_rol(tenant_schema, 'viewer', quitar=('customers.view',))
    api_client.force_authenticate(user=user_factory(role='viewer'))
    resp = api_client.get(STATS_URL)
    assert resp.status_code == 403
    assert resp.json()['required_permission'] == 'customers.view'


@pytest.mark.django_db
def test_lista_trae_prestamos_balance_ultimo_pago_y_mora(auth_client, escenario):
    resp = auth_client.get(LIST_URL)
    assert resp.status_code == 200, resp.content
    filas = {f["id"]: f for f in resp.json()["results"]}

    al_dia = filas[str(escenario["al_dia"].id)]
    assert al_dia["total_loans"] == 1
    assert al_dia["active_loans"] == 1
    escenario["prestamo_al_dia"].refresh_from_db()
    saldo = escenario["prestamo_al_dia"].outstanding_balance.amount
    assert saldo > 0
    assert Decimal(str(al_dia["total_balance"])) == saldo
    assert al_dia["last_payment_date"] == "2026-03-05"
    assert al_dia["in_arrears"] is False

    moroso = filas[str(escenario["moroso"].id)]
    assert moroso["in_arrears"] is True
    assert moroso["last_payment_date"] is None

    assert moroso["monthly_income"] is None  # el reporte de cobranza lo lee de la lista

    inactivo = filas[str(escenario["inactivo"].id)]
    assert inactivo["total_loans"] == 0
    assert Decimal(str(inactivo["total_balance"])) == Decimal("0")


@pytest.mark.django_db
def test_lista_filtra_en_mora(auth_client, escenario):
    resp = auth_client.get(LIST_URL, {"in_arrears": "true"})
    assert resp.status_code == 200
    assert [f["id"] for f in resp.json()["results"]] == [str(escenario["moroso"].id)]


@pytest.mark.django_db
def test_lista_sin_n_mas_1(auth_client, escenario, customer_factory, loan_factory, django_assert_max_num_queries):
    for _ in range(6):
        loan_factory(customer=customer_factory(), status="active")
    # Las consultas no crecen con las filas (sesión/permisos + conteo + página).
    with django_assert_max_num_queries(12):
        resp = auth_client.get(LIST_URL)
    assert resp.status_code == 200
    assert resp.json()["count"] == 10


@pytest.mark.django_db
def test_pagos_se_filtran_por_cliente(auth_client, escenario, active_loan, admin_user):
    from apps.loans.models import LoanPayment

    LoanPayment.objects.create(  # pago de otro cliente: no sale
        loan=active_loan, amount=Money(Decimal("50.00"), "DOP"), payment_method="cash",
        status="completed", created_by=admin_user,
    )
    resp = auth_client.get("/api/loans/payments/", {"loan__customer": str(escenario["al_dia"].id)})
    assert resp.status_code == 200, resp.content
    assert {p["loan"] for p in resp.json()["results"]} == {str(escenario["prestamo_al_dia"].id)}
    assert len(resp.json()["results"]) == 2


@pytest.mark.django_db
def test_prestamos_del_cliente_traen_oficial(auth_client, escenario):
    resp = auth_client.get(f"/api/loans/customers/{escenario['al_dia'].id}/loans/")
    assert resp.status_code == 200
    assert "loan_officer_name" in resp.json()[0]


# ---- Fix 1: una sola regla de «en mora» (services/arrears.py) en lista, conteos y ficha ----

def _cuota_vencida(loan, status):
    from apps.loans.models import LoanSchedule

    return LoanSchedule.objects.create(
        loan=loan, installment_number=1, due_date=timezone.localdate() - timedelta(days=5),
        total_amount=Money(Decimal("1000"), "DOP"), principal_amount=Money(Decimal("800"), "DOP"),
        interest_amount=Money(Decimal("200"), "DOP"), status=status,
    )


@pytest.fixture
def morosos(customer_factory, loan_factory):
    """Uno con la cuota marcada `overdue` (como la deja el cálculo de mora), uno con el
    préstamo `defaulted` sin cuotas, y uno al día (cuota vencida ya pagada)."""
    vencida = customer_factory(first_name="Cuota", last_name="Vencida")
    _cuota_vencida(loan_factory(customer=vencida, status="active"), "overdue")
    defaulted = customer_factory(first_name="Préstamo", last_name="Defaulted")
    loan_factory(customer=defaulted, status="defaulted")
    al_dia = customer_factory(first_name="Pagó", last_name="Todo")
    _cuota_vencida(loan_factory(customer=al_dia, status="active"), "paid")
    return {"vencida": vencida, "defaulted": defaulted, "al_dia": al_dia}


@pytest.mark.django_db
@pytest.mark.parametrize("caso, esperado", [("vencida", True), ("defaulted", True), ("al_dia", False)])
def test_mora_igual_en_lista_ficha_y_prestamos(auth_client, morosos, caso, esperado):
    cliente = morosos[caso]
    filas = {f["id"]: f for f in auth_client.get(LIST_URL).json()["results"]}
    assert filas[str(cliente.id)]["in_arrears"] is esperado

    ficha = auth_client.get(f"/api/loans/customers/{cliente.id}/").json()
    assert ficha["in_arrears"] is esperado

    prestamos = auth_client.get(f"/api/loans/customers/{cliente.id}/loans/").json()
    assert [p["in_arrears"] for p in prestamos] == [esperado]


@pytest.mark.django_db
def test_conteo_y_filtro_de_mora_incluyen_overdue_y_defaulted(auth_client, morosos):
    assert auth_client.get(STATS_URL).json()["in_arrears"] == 2
    ids = {f["id"] for f in auth_client.get(LIST_URL, {"in_arrears": "true"}).json()["results"]}
    assert ids == {str(morosos["vencida"].id), str(morosos["defaulted"].id)}


@pytest.mark.django_db
def test_lista_de_prestamos_trae_in_arrears(auth_client, morosos):
    resp = auth_client.get("/api/loans/")
    assert resp.status_code == 200
    por_estado = {p["customer_name"]: p["in_arrears"] for p in resp.json()["results"]}
    assert por_estado[morosos["defaulted"].get_full_name()] is True
    assert por_estado[morosos["al_dia"].get_full_name()] is False


# ---- Fix 2: la cabecera ordena todo el directorio en el servidor ----

@pytest.mark.django_db
@pytest.mark.parametrize(
    "ordering",
    ["_total_balance", "-_total_balance", "_last_payment_date", "-_active_loans", "customer_id", "-status", "first_name"],
)
def test_lista_ordena_por_columnas_anotadas(auth_client, escenario, ordering):
    from apps.loans.views import CustomerViewSet

    assert ordering.lstrip("-") in CustomerViewSet.ordering_fields
    resp = auth_client.get(LIST_URL, {"ordering": ordering})
    assert resp.status_code == 200, resp.content
    assert resp.json()["count"] == 4


@pytest.mark.django_db
def test_ordenar_por_balance_ordena_en_la_bd(auth_client, escenario, customer_factory, loan_factory):
    grande = customer_factory(first_name="Grande")
    loan_factory(customer=grande, status="active", principal_amount=Money(Decimal("90000"), "DOP"))
    from apps.loans.models import Customer

    # El más antiguo: con el orden por defecto (-created_at) saldría último.
    Customer.objects.filter(pk=grande.pk).update(created_at=timezone.now() - timedelta(days=900))
    filas = auth_client.get(LIST_URL, {"ordering": "-_total_balance"}).json()["results"]
    assert filas[0]["id"] == str(grande.id)
    saldos = [Decimal(str(f["total_balance"])) for f in filas]
    assert saldos == sorted(saldos, reverse=True)
    asc = auth_client.get(LIST_URL, {"ordering": "_total_balance"}).json()["results"]
    assert asc[-1]["id"] == str(grande.id)
