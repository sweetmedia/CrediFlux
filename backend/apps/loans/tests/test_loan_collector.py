"""F4a · Task 1: cobrador asignado en el préstamo.

`GET /api/loans/collectors/` (collections.view), `POST /api/loans/assign-collector/`
(collections.supervise) y `GET /api/loans/?collector=<id>|none`.
"""

import pytest
from rest_framework.test import APIClient

HOST = "tenant.test.localhost"
COLLECTORS = "/api/loans/collectors/"
ASSIGN = "/api/loans/assign-collector/"


def _client(user):
    client = APIClient(HTTP_HOST=HOST)
    client.force_authenticate(user=user)
    return client


def _asignar(client, loans, collector):
    return client.post(
        ASSIGN,
        {"loan_ids": [str(loan.id) for loan in loans], "collector_id": collector.pk if collector else None},
        format="json",
    )


@pytest.fixture
def supervisor(user_factory):
    return user_factory(role="collection_supervisor")


@pytest.fixture
def cobrador(user_factory):
    return user_factory(role="collector", first_name="Carlos", last_name="Mejía")


def test_asignar_cobrador_a_varios_prestamos(supervisor, cobrador, loan_factory):
    from apps.audit.models import AuditLog
    from apps.loans.models import Loan

    a, b, c = loan_factory(), loan_factory(), loan_factory()

    resp = _asignar(_client(supervisor), [a, b], cobrador)

    assert resp.status_code == 200, resp.content
    assert resp.json() == {"actualizados": 2}
    assert Loan.objects.get(pk=a.pk).collector_id == cobrador.pk
    assert Loan.objects.get(pk=b.pk).collector_id == cobrador.pk
    assert Loan.objects.get(pk=c.pk).collector_id is None
    # Un préstamo que ya tenía ese cobrador no cuenta como cambiado.
    assert _asignar(_client(supervisor), [a, b, c], cobrador).json() == {"actualizados": 1}
    auditados = AuditLog.objects.filter(
        model_name="Loan", action="update", user=supervisor, object_id__in=[str(a.id), str(b.id)]
    )
    assert auditados.count() == 2


def test_quitar_cobrador_con_null(supervisor, cobrador, loan_factory):
    from apps.loans.models import Loan

    loan = loan_factory(collector=cobrador)

    resp = _asignar(_client(supervisor), [loan], None)

    assert resp.status_code == 200, resp.content
    assert resp.json() == {"actualizados": 1}
    assert Loan.objects.get(pk=loan.pk).collector_id is None


@pytest.mark.parametrize("caso", ["inactivo", "otra_financiera", "sin_permiso"])
def test_rechaza_cobrador_inactivo_de_otra_financiera_o_sin_permiso(
    caso, supervisor, cobrador, user_factory, loan_factory, other_tenant, tenant_schema
):
    from django.db import connection

    from apps.loans.models import Loan

    connection.set_tenant(tenant_schema)  # `other_tenant` deja activo el schema public
    if caso == "inactivo":
        malo = user_factory(role="collector", is_active=False)
    elif caso == "otra_financiera":
        malo = user_factory(role="collector", tenant=other_tenant)
        connection.set_tenant(tenant_schema)
    else:
        malo = user_factory(role="cashier")
    previo = loan_factory(collector=cobrador)
    nuevo = loan_factory()

    resp = _asignar(_client(supervisor), [previo, nuevo], malo)

    assert resp.status_code == 400, resp.content
    assert Loan.objects.get(pk=previo.pk).collector_id == cobrador.pk
    assert Loan.objects.get(pk=nuevo.pk).collector_id is None


def test_rechaza_prestamo_inexistente_sin_cambiar_los_demas(supervisor, cobrador, loan_factory):
    import uuid

    from apps.loans.models import Loan

    loan = loan_factory()
    resp = _client(supervisor).post(
        ASSIGN, {"loan_ids": [str(loan.id), str(uuid.uuid4())], "collector_id": cobrador.pk}, format="json"
    )

    assert resp.status_code == 400, resp.content
    assert Loan.objects.get(pk=loan.pk).collector_id is None


def test_asignar_exige_collections_supervise(user_factory, cobrador, loan_factory):
    from apps.loans.models import Loan

    loan = loan_factory()
    cajero = user_factory(role="cashier")

    resp = _asignar(_client(cajero), [loan], cobrador)

    assert resp.status_code == 403, resp.content
    assert Loan.objects.get(pk=loan.pk).collector_id is None


def test_lista_filtra_por_cobrador_y_sin_cobrador(supervisor, cobrador, loan_factory):
    suyo = loan_factory(collector=cobrador)
    libre = loan_factory()
    client = _client(supervisor)

    def ids(query):
        resp = client.get("/api/loans/", query)
        assert resp.status_code == 200, resp.content
        data = resp.json()
        rows = data["results"] if isinstance(data, dict) else data
        return {r["id"]: r for r in rows}

    asignados = ids({"collector": cobrador.pk})
    assert set(asignados) == {str(suyo.id)}
    assert asignados[str(suyo.id)]["collector"] == cobrador.pk
    assert asignados[str(suyo.id)]["collector_name"] == "Carlos Mejía"

    sin = ids({"collector": "none"})
    assert set(sin) == {str(libre.id)}
    assert sin[str(libre.id)]["collector"] is None
    assert sin[str(libre.id)]["collector_name"] is None

    assert client.get("/api/loans/", {"collector": "abc"}).status_code == 400

    detalle = client.get(f"/api/loans/{suyo.id}/").json()
    assert detalle["collector"] == cobrador.pk and detalle["collector_name"] == "Carlos Mejía"


def test_collectors_lista_elegibles_con_conteo(supervisor, cobrador, user_factory, loan_factory):
    otro = user_factory(role="collector", first_name="Ana", last_name="Zapata")
    user_factory(role="cashier")  # sin collections.mobile
    user_factory(role="collector", is_active=False)  # desactivado
    # Sólo cuentan los préstamos en cartera (activos o en mora), no los saldados ni los por desembolsar.
    loan_factory(collector=cobrador, status="active")
    loan_factory(collector=cobrador, status="defaulted")
    loan_factory(collector=cobrador, status="paid")
    loan_factory(collector=cobrador, status="approved")

    resp = _client(supervisor).get(COLLECTORS)

    assert resp.status_code == 200, resp.content
    filas = resp.json()
    por_id = {f["id"]: f for f in filas}
    assert por_id[cobrador.pk] == {"id": cobrador.pk, "nombre": "Carlos Mejía", "prestamos_asignados": 2}
    assert por_id[otro.pk]["prestamos_asignados"] == 0
    nombres = [f["nombre"] for f in filas]
    assert nombres == sorted(nombres)
    from apps.users.models import User

    roles = set(User.objects.filter(pk__in=por_id).values_list("role", flat=True))
    assert roles <= {"collector", "collection_supervisor", "manager", "admin", "loan_officer"}
    assert "cashier" not in roles
    assert all(User.objects.get(pk=pk).is_active for pk in por_id)


def test_collectors_exige_collections_view(user_factory):
    sin_permiso = user_factory(role="viewer")
    # viewer sí tiene collections.view (_TODOS); un rol sin él no entra.
    from apps.users.models import Role

    Role.objects.filter(tenant=sin_permiso.tenant, key="viewer").update(permissions=[])
    assert _client(sin_permiso).get(COLLECTORS).status_code == 403
