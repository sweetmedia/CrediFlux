"""Ordenar por una columna con valores repetidos no repite ni salta filas entre páginas."""
import pytest

from apps.core.ordering import StableOrderingFilter


def test_clientes_y_prestamos_usan_el_orden_estable():
    from apps.loans.views import CustomerViewSet, LoanViewSet

    assert StableOrderingFilter in CustomerViewSet.filter_backends
    assert StableOrderingFilter in LoanViewSet.filter_backends


@pytest.mark.django_db
@pytest.mark.parametrize("param, tiebreak", [("status", "pk"), ("-status", "-pk"), (None, "-pk")])
def test_el_orden_termina_en_pk_con_la_misma_direccion(rf, tenant_schema, param, tiebreak):
    from rest_framework.request import Request
    from apps.loans.models import Customer
    from apps.loans.views import CustomerViewSet

    view = CustomerViewSet()
    request = Request(rf.get("/api/loans/customers/", {"ordering": param} if param else {}))
    qs = StableOrderingFilter().filter_queryset(request, Customer.objects.all(), view)
    assert qs.query.order_by[-1] == tiebreak


@pytest.mark.django_db
def test_paginas_ordenadas_por_estado_sin_repetidos(auth_client, customer_factory):
    ids = {str(customer_factory(status="active").id) for _ in range(7)}
    vistos = []
    for page in (1, 2, 3, 4):
        resp = auth_client.get("/api/loans/customers/", {"ordering": "status", "page_size": 2, "page": page})
        assert resp.status_code == 200, resp.content
        vistos += [row["id"] for row in resp.json()["results"]]
    assert len(vistos) == len(set(vistos)) == 7
    assert set(vistos) == ids


@pytest.mark.django_db
def test_prestamos_paginados_por_tipo_sin_repetidos(auth_client, loan_factory):
    ids = {str(loan_factory().id) for _ in range(5)}
    vistos = []
    for page in (1, 2, 3):
        resp = auth_client.get("/api/loans/", {"ordering": "loan_type", "page_size": 2, "page": page})
        assert resp.status_code == 200, resp.content
        vistos += [row["id"] for row in resp.json()["results"]]
    assert len(vistos) == len(set(vistos)) == 5
    assert set(vistos) == ids
