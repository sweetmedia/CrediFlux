"""Task 11: KPI y conteos de la lista de préstamos, filas sin N+1 y contrato en el detalle.

«En mora» es la regla única de `services/arrears.py` (préstamo `defaulted`, o activo con
una cuota pendiente/parcial/vencida con fecha anterior a hoy). Los días de mora salen de
la cuota vencida sin saldar más antigua (la misma definición de cuotas).
Las cifras de cartera son las del tablero (`dashboard_statistics`): cartera activa =
saldo de los préstamos `active`; desembolsado = principal de los préstamos con
desembolso (`active`/`paid`/`defaulted`).
"""

from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money

STATS_URL = "/api/loans/stats/"
LIST_URL = "/api/loans/"


def _cuota(loan, n, due, status="pending", total="1000"):
    from apps.loans.models import LoanSchedule

    return LoanSchedule.objects.create(
        loan=loan, installment_number=n, due_date=due,
        total_amount=Money(Decimal(total), "DOP"), principal_amount=Money(Decimal("800"), "DOP"),
        interest_amount=Money(Decimal("200"), "DOP"), status=status,
    )


@pytest.fixture
def cartera(customer_factory, loan_factory, active_loan, admin_user, user_factory):
    """Un préstamo en mora (active_loan: todo vencido desde feb-2026), uno al día
    desembolsado este mes, uno en mora reciente (10 días), uno pendiente, uno aprobado,
    uno saldado y uno rechazado."""
    hoy = timezone.localdate()
    otro_oficial = user_factory(role="loan_officer", first_name="Ramón", last_name="Peña")
    Loan = active_loan.__class__
    Loan.objects.filter(pk=active_loan.pk).update(loan_officer=admin_user)

    al_dia = loan_factory(
        customer=customer_factory(first_name="Elena", last_name="Martínez", id_number="001-4567890-3"),
        status="active", disbursement_date=hoy.replace(day=1),
        principal_amount=Money(Decimal("20000.00"), "DOP"), loan_officer=otro_oficial,
    )
    _cuota(al_dia, 1, hoy - timedelta(days=5), status="paid")
    _cuota(al_dia, 2, hoy + timedelta(days=10))
    _cuota(al_dia, 3, hoy + timedelta(days=40))

    reciente = loan_factory(status="active", principal_amount=Money(Decimal("3000.00"), "DOP"))
    _cuota(reciente, 1, hoy - timedelta(days=10), status="partial")
    _cuota(reciente, 2, hoy + timedelta(days=20))

    # Un pendiente con desembolso previsto este mes no cuenta como desembolsado.
    pendiente = loan_factory(
        status="pending", principal_amount=Money(Decimal("5000.00"), "DOP"),
        disbursement_date=hoy.replace(day=1), first_payment_date=None,
    )
    aprobado = loan_factory(status="approved", disbursement_date=None, first_payment_date=None)
    saldado = loan_factory(status="paid")
    Loan.objects.filter(pk=saldado.pk).update(outstanding_balance=Money(Decimal("0"), "DOP"))
    rechazado = loan_factory(status="rejected", disbursement_date=None, first_payment_date=None)
    return {
        "moroso": active_loan, "al_dia": al_dia, "reciente": reciente, "pendiente": pendiente,
        "aprobado": aprobado, "saldado": saldado, "rechazado": rechazado,
        "oficial": admin_user, "otro_oficial": otro_oficial,
    }


@pytest.mark.django_db
def test_stats_cuenta_en_la_bd(auth_client, cartera):
    resp = auth_client.get(STATS_URL)
    assert resp.status_code == 200, resp.content
    data = resp.json()
    num = lambda k: Decimal(str(data[k]))  # noqa: E731

    assert data["total_count"] == 7
    assert data["active_count"] == 3
    activos = [cartera[k] for k in ("moroso", "al_dia", "reciente")]
    for loan in activos:
        loan.refresh_from_db()
    assert num("active_balance") == sum(l.outstanding_balance.amount for l in activos)
    assert data["pending_count"] == 1
    assert num("pending_amount") == Decimal("5000.00")
    assert data["approved_count"] == 1
    assert data["paid_count"] == 1
    assert data["rejected_count"] == 1
    # En mora: los dos activos con cuota vencida; +30 días sólo el de febrero.
    assert data["overdue_count"] == 2
    assert data["overdue_30_count"] == 1
    assert num("overdue_30_amount") == cartera["moroso"].outstanding_balance.amount
    # Sólo el desembolsado este mes que ya está activo.
    assert data["disbursed_month_count"] == 1
    assert num("disbursed_month_amount") == Decimal("20000.00")
    # Pendiente más antiguo (fecha de solicitud).
    assert data["pending_oldest_date"] == cartera["pendiente"].application_date.isoformat()
    # Oficiales con préstamos (para el filtro), contados en la BD.
    oficiales = {o["id"]: o for o in data["officers"]}
    assert oficiales[cartera["otro_oficial"].pk]["name"] == "Ramón Peña"
    assert oficiales[cartera["otro_oficial"].pk]["count"] == 1


@pytest.mark.django_db
def test_stats_respeta_busqueda_tipo_y_oficial(auth_client, cartera):
    assert auth_client.get(STATS_URL, {"search": "Martínez"}).json()["total_count"] == 1
    assert auth_client.get(STATS_URL, {"loan_type": "business"}).json()["total_count"] == 0
    data = auth_client.get(STATS_URL, {"loan_officer": cartera["otro_oficial"].pk}).json()
    assert data["total_count"] == 1 and data["active_count"] == 1


@pytest.mark.django_db
def test_stats_sin_prestamos_da_ceros(auth_client, tenant_schema):
    data = auth_client.get(STATS_URL).json()
    assert data["active_count"] == 0
    assert Decimal(str(data["active_balance"])) == 0
    assert data["pending_oldest_date"] is None
    assert data["officers"] == []


def test_stats_exige_loans_view(api_client, user_factory, tenant_schema):
    from tests.authz_helpers import cambiar_rol

    cambiar_rol(tenant_schema, "viewer", quitar=("loans.view",))
    api_client.force_authenticate(user=user_factory(role="viewer"))
    resp = api_client.get(STATS_URL)
    assert resp.status_code == 403
    assert resp.json()["required_permission"] == "loans.view"


@pytest.mark.django_db
def test_lista_filtra_en_mora_con_la_regla_unica(auth_client, cartera):
    resp = auth_client.get(LIST_URL, {"in_arrears": "true"})
    assert resp.status_code == 200, resp.content
    ids = {f["id"] for f in resp.json()["results"]}
    assert ids == {str(cartera["moroso"].id), str(cartera["reciente"].id)}


@pytest.mark.django_db
def test_lista_dias_de_mora_y_columnas(auth_client, cartera):
    hoy = timezone.localdate()
    filas = {f["id"]: f for f in auth_client.get(LIST_URL).json()["results"]}

    moroso = filas[str(cartera["moroso"].id)]
    assert moroso["in_arrears"] is True
    assert moroso["days_overdue"] == (hoy - date(2026, 2, 1)).days

    reciente = filas[str(cartera["reciente"].id)]
    assert reciente["days_overdue"] == 10  # la cuota parcial vencida cuenta

    al_dia = filas[str(cartera["al_dia"].id)]
    assert al_dia["in_arrears"] is False
    assert al_dia["days_overdue"] == 0
    assert al_dia["paid_installments"] == 1
    assert al_dia["total_installments"] == 3
    assert al_dia["next_payment_date"] == (hoy + timedelta(days=10)).isoformat()
    assert al_dia["customer"] == str(cartera["al_dia"].customer_id)
    assert al_dia["customer_id_number"] == "001-4567890-3"
    assert al_dia["loan_officer_name"] == "Ramón Peña"

    # Sin desembolso: la fecha viaja como null (la pantalla muestra «—»).
    aprobado = filas[str(cartera["aprobado"].id)]
    assert aprobado["disbursement_date"] is None
    assert aprobado["next_payment_date"] is None


@pytest.mark.django_db
def test_lista_filtra_por_oficial(auth_client, cartera):
    resp = auth_client.get(LIST_URL, {"loan_officer": cartera["otro_oficial"].pk})
    assert [f["id"] for f in resp.json()["results"]] == [str(cartera["al_dia"].id)]


@pytest.mark.django_db
@pytest.mark.parametrize("campo", [
    "loan_number", "customer__first_name", "loan_type", "principal_amount", "_paid_installments",
    "interest_rate", "outstanding_balance", "_next_payment_date", "status",
])
def test_lista_ordena_en_el_servidor(auth_client, cartera, campo):
    from apps.loans.views import LoanViewSet

    assert campo in LoanViewSet.ordering_fields
    asc = auth_client.get(LIST_URL, {"ordering": campo})
    desc = auth_client.get(LIST_URL, {"ordering": f"-{campo}"})
    assert asc.status_code == 200 and desc.status_code == 200


@pytest.mark.django_db
def test_lista_ordena_por_balance(auth_client, cartera):
    filas = auth_client.get(LIST_URL, {"ordering": "-outstanding_balance", "status": "active"}).json()["results"]
    assert [f["id"] for f in filas] == [
        str(cartera["al_dia"].id), str(cartera["moroso"].id), str(cartera["reciente"].id),
    ]


@pytest.mark.django_db
def test_lista_sin_n_mas_1(auth_client, cartera, loan_factory, django_assert_max_num_queries):
    from apps.loans.models_contracts import Contract

    for _ in range(6):
        loan = loan_factory(status="active")
        _cuota(loan, 1, timezone.localdate() - timedelta(days=3))
        Contract.objects.create(loan=loan, content="x", status="pending_signature")
    with django_assert_max_num_queries(14):
        resp = auth_client.get(LIST_URL)
    assert resp.status_code == 200
    assert resp.json()["count"] == 13


@pytest.mark.django_db
def test_detalle_trae_contrato_y_mora(auth_client, cartera):
    from apps.loans.models_contracts import Contract

    loan = cartera["moroso"]
    viejo = Contract.objects.create(loan=loan, content="x", status="cancelled", is_archived=True)
    contrato = Contract.objects.create(
        loan=loan, content="x", status="pending_signature", customer_signed_at=timezone.now(),
    )
    data = auth_client.get(f"{LIST_URL}{loan.id}/").json()
    assert data["in_arrears"] is True
    assert data["days_overdue"] == (timezone.localdate() - date(2026, 2, 1)).days
    assert data["contract"]["id"] == str(contrato.id)
    assert data["contract"]["contract_number"] == contrato.contract_number
    assert data["contract"]["status"] == "pending_signature"
    assert data["contract"]["customer_signed_at"] is not None
    assert data["contract"]["officer_signed_at"] is None
    assert data["contract_id"] == str(contrato.id)
    assert viejo.id != contrato.id

    sin = auth_client.get(f"{LIST_URL}{cartera['rechazado'].id}/").json()
    assert sin["contract"] is None
    assert sin["days_overdue"] == 0


@pytest.mark.django_db
def test_stats_ignora_status_y_ordering(auth_client, cartera):
    """Las pestañas cuentan por estado: el `status` de la pestaña activa ni el orden
    de la tabla cambian los KPI."""
    base = auth_client.get(STATS_URL).json()
    for params in ({"status": "pending"}, {"ordering": "-outstanding_balance"}, {"status": "paid", "ordering": "status"}):
        resp = auth_client.get(STATS_URL, params)
        assert resp.status_code == 200, resp.content
        assert resp.json() == base, params


@pytest.mark.django_db
def test_stats_filtro_invalido_da_400(auth_client, cartera):
    assert auth_client.get(STATS_URL, {"loan_officer": "no-es-un-id"}).status_code == 400


@pytest.mark.django_db
def test_desembolsado_del_mes_no_cuenta_fechas_futuras(auth_client, cartera, loan_factory):
    hoy = timezone.localdate()
    loan_factory(
        status="active", disbursement_date=hoy + timedelta(days=1),
        principal_amount=Money(Decimal("9999.00"), "DOP"),
    )
    data = auth_client.get(STATS_URL).json()
    assert data["disbursed_month_count"] == 1
    assert Decimal(str(data["disbursed_month_amount"])) == Decimal("20000.00")


@pytest.mark.django_db
def test_is_overdue_del_detalle_es_la_regla_unica(auth_client, cartera):
    # `reciente` tiene una cuota parcial vencida: en mora por la regla única
    # (el `Loan.is_overdue` del modelo sólo miraba cuotas `pending`).
    reciente = auth_client.get(f"{LIST_URL}{cartera['reciente'].id}/").json()
    assert reciente["in_arrears"] is True and reciente["is_overdue"] is True
    fila = next(f for f in auth_client.get(LIST_URL, {"page_size": 50}).json()["results"] if f["id"] == str(cartera["reciente"].id))
    assert fila["is_overdue"] is True
    al_dia = auth_client.get(f"{LIST_URL}{cartera['al_dia'].id}/").json()
    assert al_dia["is_overdue"] is False


@pytest.mark.django_db
def test_estado_ordena_agrupando_la_mora(auth_client, cartera):
    resp = auth_client.get(LIST_URL, {"ordering": "status,_in_arrears", "page_size": 50})
    assert resp.status_code == 200, resp.content
    activos = [f["in_arrears"] for f in resp.json()["results"] if f["status"] == "active"]
    assert activos == sorted(activos)
