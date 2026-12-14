"""`days_in_arrears` en la lista de clientes: mismo criterio que `loan_arrears_days`
(hoy − vencimiento sin saldar más viejo de sus préstamos en mora; 0 si está al día)."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money

LIST_URL = "/api/loans/customers/"


def _cuota(prestamo, numero, dias_atras, status="pending"):
    from apps.loans.models import LoanSchedule

    return LoanSchedule.objects.create(
        loan=prestamo, installment_number=numero,
        due_date=timezone.localdate() - timedelta(days=dias_atras),
        total_amount=Money(Decimal("1000"), "DOP"), principal_amount=Money(Decimal("800"), "DOP"),
        interest_amount=Money(Decimal("200"), "DOP"), status=status,
    )


def _dias(auth_client):
    resp = auth_client.get(LIST_URL)
    assert resp.status_code == 200, resp.content
    return {f["id"]: f["days_in_arrears"] for f in resp.json()["results"]}


@pytest.mark.django_db
def test_cliente_al_dia_tiene_cero(auth_client, customer_factory, loan_factory):
    cliente = customer_factory()
    prestamo = loan_factory(customer=cliente, status="active")
    _cuota(prestamo, 1, -10)  # vence en el futuro
    assert _dias(auth_client)[str(cliente.id)] == 0


@pytest.mark.django_db
def test_cliente_en_mora_cuenta_desde_la_cuota_mas_vieja(auth_client, customer_factory, loan_factory):
    cliente = customer_factory()
    prestamo = loan_factory(customer=cliente, status="active")
    _cuota(prestamo, 1, 26)
    _cuota(prestamo, 2, 5)
    assert _dias(auth_client)[str(cliente.id)] == 26


@pytest.mark.django_db
def test_dos_prestamos_toma_el_mas_atrasado(auth_client, customer_factory, loan_factory):
    cliente = customer_factory()
    _cuota(loan_factory(customer=cliente, status="active"), 1, 10)
    _cuota(loan_factory(customer=cliente, status="active"), 1, 40)
    assert _dias(auth_client)[str(cliente.id)] == 40


@pytest.mark.django_db
def test_prestamo_pagado_no_cuenta(auth_client, customer_factory, loan_factory):
    cliente = customer_factory()
    prestamo = loan_factory(customer=cliente, status="active")
    _cuota(prestamo, 1, 60, status="paid")
    assert _dias(auth_client)[str(cliente.id)] == 0


@pytest.mark.django_db
def test_lista_sin_consultas_por_fila(auth_client, customer_factory, loan_factory, django_assert_max_num_queries):
    from django.db import connection
    from django.test.utils import CaptureQueriesContext

    def crear():
        cliente = customer_factory()
        _cuota(loan_factory(customer=cliente, status="active"), 1, 15)

    crear()
    with CaptureQueriesContext(connection) as uno:
        assert auth_client.get(LIST_URL).status_code == 200
    for _ in range(4):
        crear()
    with django_assert_max_num_queries(len(uno.captured_queries)):
        assert auth_client.get(LIST_URL).status_code == 200
