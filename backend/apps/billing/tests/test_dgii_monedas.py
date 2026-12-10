"""607 de la DGII: sólo pagos en DOP (por ley); los de otra moneda se cuentan aparte."""

import csv
from datetime import date
from decimal import Decimal
from io import StringIO

import pytest
from moneyed import Money

from apps.billing.reports_dgii import DGIIReport607

pytestmark = pytest.mark.django_db
D = Decimal


@pytest.fixture
def pagos(tenant_schema):
    from apps.loans.models import Customer, Loan, LoanPayment

    cliente = Customer.objects.create(
        first_name="Juana", last_name="Pérez", date_of_birth=date(1990, 1, 1), gender="F",
        email="cliente.dgii@crediflux.test", phone="+18095550000",
        address_line1="Calle 1", city="Santo Domingo", state="DN", postal_code="10101",
        id_type="cedula", id_number="001-0000099-1", employment_status="employed",
    )

    def prestamo(moneda):
        return Loan.objects.create(
            customer=cliente, loan_type="personal",
            principal_amount=Money(D("10000.00"), moneda), interest_rate=D("5.00"),
            interest_type="french", term_months=6, payment_frequency="monthly",
            payment_amount=Money(D("1.00"), moneda), status="active",
            disbursement_date=date(2031, 6, 1), first_payment_date=date(2031, 7, 1),
        )

    def pago(loan, monto):
        moneda = loan.principal_amount.currency.code
        return LoanPayment.objects.create(
            loan=loan, payment_date=date(2031, 7, 5), amount=Money(D(monto), moneda),
            interest_paid=Money(D("0"), moneda), principal_paid=Money(D("0"), moneda),
            late_fee_paid=Money(D("0"), moneda), payment_method="cash", status="completed",
        )

    dop = prestamo("DOP")
    usd = prestamo("USD")
    pago(dop, "500.00")
    pago(usd, "100.00")
    pago(usd, "50.00")
    return dop, usd


def test_607_solo_incluye_pagos_en_dop(pagos):
    report = DGIIReport607(2031, 7)
    filas = report.generate_data()
    assert [f["monto_facturado"] for f in filas] == ["500.00"]
    resumen = report.get_summary()
    assert resumen["total_registros"] == 1
    assert resumen["total_facturado"] == 500.0
    csv_filas = [r for r in csv.reader(StringIO(report.generate_csv())) if r]
    assert len(csv_filas) == 2  # cabecera + el pago en DOP


def test_607_cuenta_los_pagos_en_otra_moneda(pagos):
    assert DGIIReport607(2031, 7).excluidos_otra_moneda() == {
        "cantidad": 2, "montos": {"USD": "150.00"},
    }


def test_endpoint_607_anade_excluidos_otra_moneda(pagos, auth_client):
    data = auth_client.get("/api/billing/dgii-reports/607/?year=2031&month=7").json()
    assert data["excluidos_otra_moneda"] == {"cantidad": 2, "montos": {"USD": "150.00"}}
    assert len(data["detalle"]) == 1


def test_607_solo_en_pesos_no_excluye_nada(tenant_schema, auth_client):
    data = auth_client.get("/api/billing/dgii-reports/607/?year=2031&month=7").json()
    assert data["excluidos_otra_moneda"] == {"cantidad": 0, "montos": {}}
