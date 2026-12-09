"""La escritura nunca cae a DOP por omisión: lo que cuelga de un préstamo va en SU moneda
y el ingreso del cliente en la moneda por defecto de la financiera."""

from decimal import Decimal
from io import StringIO

import pytest
from django.core.management import call_command
from moneyed import Money

from apps.loans.models import Customer, LoanPayment, PaymentAllocation
from apps.loans.models_collections import CollectionContact


@pytest.fixture
def prestamo_usd(loan_factory):
    from apps.loans.views import LoanViewSet

    loan = loan_factory(
        principal_amount=Money(Decimal("1000.00"), "USD"),
        payment_amount=Money(Decimal("1.00"), "USD"),
        status="active",
    )
    LoanViewSet()._generate_payment_schedule(loan)
    loan.refresh_from_db()
    return loan


def _pagar(client, loan, **extra):
    body = {"loan": str(loan.id), "amount": "100.00", "payment_method": "cash", **extra}
    return client.post("/api/loans/payments/", body, format="json")


@pytest.mark.django_db
def test_pago_toma_la_moneda_del_prestamo(auth_client, prestamo_usd, admin_user):
    from apps.cashbox.models import CashMovement, CashRegister, CashSession

    CashSession.objects.create(
        register=CashRegister.objects.create(name="Caja", code="CAJA-PAGO-USD"), cashier=admin_user,
        opening_balance=Money(Decimal("0.00"), "USD"), status="open",
    )
    resp = _pagar(auth_client, prestamo_usd)
    assert resp.status_code == 201, resp.content
    pago = LoanPayment.objects.get(pk=resp.json()["id"])
    assert pago.amount.currency.code == "USD"
    for campo in ("principal_paid", "interest_paid", "late_fee_paid"):
        assert getattr(pago, campo).currency.code == "USD", campo
    lineas = list(PaymentAllocation.objects.filter(payment=pago))
    assert lineas
    for ln in lineas:
        for campo in ("principal_paid", "interest_paid", "late_fee_paid", "interest_waived"):
            assert getattr(ln, campo).currency.code == "USD", campo
    movimientos = list(CashMovement.objects.filter(loan_payment=pago))
    assert movimientos
    assert {m.amount.currency.code for m in movimientos} == {"USD"}


@pytest.mark.django_db
def test_pago_con_moneda_explicita_igual_a_la_del_prestamo_se_acepta(auth_client, prestamo_usd):
    resp = _pagar(auth_client, prestamo_usd, amount_currency="USD")
    assert resp.status_code == 201, resp.content


@pytest.mark.django_db
def test_pago_con_moneda_distinta_se_rechaza(auth_client, prestamo_usd):
    resp = _pagar(auth_client, prestamo_usd, amount_currency="DOP")
    assert resp.status_code == 400, resp.content
    assert "US$" in str(resp.json()["amount"])
    assert not LoanPayment.objects.filter(loan=prestamo_usd).exists()


@pytest.mark.django_db
def test_promesa_toma_la_moneda_del_prestamo(auth_client, prestamo_usd):
    resp = auth_client.post(
        "/api/loans/collection-contacts/",
        {
            "loan": str(prestamo_usd.id), "customer": str(prestamo_usd.customer_id),
            "contact_date": "2026-03-01T10:00:00Z", "contact_type": "phone_call",
            "outcome": "promise_to_pay", "promise_date": "2026-03-10", "promise_amount": "250.00", "notes": "Promete pagar",
        },
        format="json",
    )
    assert resp.status_code == 201, resp.content
    contacto = CollectionContact.objects.get(loan=prestamo_usd)
    assert contacto.promise_amount.currency.code == "USD"
    assert contacto.promise_amount.amount == Decimal("250.00")


@pytest.mark.django_db
def test_ingreso_del_cliente_en_moneda_por_defecto(auth_client, tenant_schema, customer_factory):
    antes = tenant_schema.default_currency
    tenant_schema.default_currency = "USD"
    tenant_schema.save()
    try:
        cliente = customer_factory()
        body = {
            "first_name": "Ana", "last_name": "Nueva", "date_of_birth": "1990-01-01", "gender": "F",
            "email": "ana.nueva@crediflux.test", "phone": "+18095550123",
            "address_line1": "Calle 1", "city": "Santo Domingo", "state": "DN", "postal_code": "10101",
            "id_type": "cedula", "id_number": "00112345678", "employment_status": "employed",
            "monthly_income": 1500,
        }
        resp = auth_client.post("/api/loans/customers/", body, format="json")
        assert resp.status_code == 201, resp.content
        nuevo = Customer.objects.get(pk=resp.json()["id"])
        assert nuevo.monthly_income.currency.code == "USD"
        assert nuevo.monthly_income.amount == Decimal("1500.00")

        # Un PATCH no cambia la moneda de un ingreso ya guardado.
        cliente.monthly_income = Money(Decimal("900.00"), "DOP")
        cliente.save()
        resp = auth_client.patch(f"/api/loans/customers/{cliente.id}/", {"monthly_income": 950}, format="json")
        assert resp.status_code == 200, resp.content
        cliente.refresh_from_db()
        assert cliente.monthly_income.currency.code == "DOP"
        assert cliente.monthly_income.amount == Decimal("950.00")
    finally:
        tenant_schema.default_currency = antes
        tenant_schema.save()


@pytest.mark.django_db
def test_revisar_monedas_lista_y_corrige(prestamo_usd):
    pago = LoanPayment.objects.create(
        loan=prestamo_usd, amount=Money(Decimal("100.00"), "DOP"), payment_method="cash",
        principal_paid=Money(Decimal("80.00"), "DOP"), interest_paid=Money(Decimal("20.00"), "DOP"),
        late_fee_paid=Money(Decimal("0.00"), "DOP"), status="completed",
    )
    linea = PaymentAllocation.objects.create(
        payment=pago, schedule=prestamo_usd.payment_schedules.first(), kind="cuota",
        principal_paid=Money(Decimal("80.00"), "DOP"), interest_paid=Money(Decimal("20.00"), "DOP"),
        late_fee_paid=Money(Decimal("0.00"), "DOP"), interest_waived=Money(Decimal("0.00"), "DOP"),
    )

    salida = StringIO()
    call_command("revisar_monedas", stdout=salida)
    assert pago.payment_number in salida.getvalue()
    pago.refresh_from_db()
    assert pago.amount.currency.code == "DOP"

    call_command("revisar_monedas", "--corregir", stdout=StringIO())
    pago.refresh_from_db()
    linea.refresh_from_db()
    for campo in ("amount", "principal_paid", "interest_paid", "late_fee_paid"):
        assert getattr(pago, campo).currency.code == "USD", campo
    for campo in ("principal_paid", "interest_paid", "late_fee_paid", "interest_waived"):
        assert getattr(linea, campo).currency.code == "USD", campo
    assert pago.amount.amount == Decimal("100.00")

    salida = StringIO()
    call_command("revisar_monedas", stdout=salida)
    assert pago.payment_number not in salida.getvalue()


@pytest.mark.django_db
def test_revisar_monedas_cuotas_condonaciones_promesas_y_caja(prestamo_usd, user_factory):
    from django.utils import timezone

    from apps.cashbox.models import CashMovement, CashRegister, CashSession
    from apps.loans.models import LateFeeWaiver, LoanSchedule

    cuota = prestamo_usd.payment_schedules.first()
    LoanSchedule.objects.filter(pk=cuota.pk).update(total_amount_currency="DOP")
    condonacion = LateFeeWaiver.objects.create(
        loan=prestamo_usd, schedule=cuota, amount=Money(Decimal("5.00"), "USD"), reason="Prueba",
    )
    LateFeeWaiver.objects.filter(pk=condonacion.pk).update(amount_currency="DOP")
    promesa = CollectionContact.objects.create(
        loan=prestamo_usd, customer=prestamo_usd.customer, contact_date=timezone.now(),
        contact_type="phone_call", outcome="promise_to_pay", promise_amount=Money(Decimal("250.00"), "DOP"),
    )
    sesion = CashSession.objects.create(
        register=CashRegister.objects.create(name="Caja", code="CAJA-RM-01"),
        cashier=user_factory(role="cashier"), opening_balance=Money(Decimal("0.00"), "DOP"),
    )
    movimiento = CashMovement.objects.create(
        session=sesion, movement_type="inflow", category="loan_payment", reference="REF-RM-1",
        amount=Money(Decimal("100.00"), "DOP"), description="Pago", loan=prestamo_usd,
    )
    manual = CashMovement.objects.create(
        session=sesion, movement_type="inflow", category="other_income", reference="REF-RM-2",
        amount=Money(Decimal("30.00"), "DOP"), description="Manual sin préstamo",
    )

    salida = StringIO()
    call_command("revisar_monedas", stdout=salida)
    texto = salida.getvalue()
    assert f"cuota {cuota.installment_number}" in texto
    assert f"condonación de mora {condonacion.pk}" in texto
    assert f"promesa de pago {promesa.pk}" in texto
    assert "movimiento de caja REF-RM-1" in texto
    assert "REF-RM-2" not in texto

    call_command("revisar_monedas", "--corregir", stdout=StringIO())
    for obj, campo in ((cuota, "total_amount"), (condonacion, "amount"), (promesa, "promise_amount"),
                       (movimiento, "amount")):
        obj.refresh_from_db()
        assert getattr(obj, campo).currency.code == "USD", obj
    assert movimiento.amount.amount == Decimal("100.00")
    manual.refresh_from_db()
    assert manual.amount.currency.code == "DOP"

    salida = StringIO()
    call_command("revisar_monedas", stdout=salida)
    assert salida.getvalue().startswith("0 objetos")


@pytest.mark.django_db
def test_revisar_monedas_schema_desconocido_es_error(tenant_schema):
    from django.core.management.base import CommandError

    with pytest.raises(CommandError, match="no-existe"):
        call_command("revisar_monedas", "--schema", "no-existe", stdout=StringIO())


@pytest.mark.django_db
def test_editar_garantia_conserva_su_moneda(auth_client, tenant_schema, loan_factory):
    from apps.loans.models import Collateral

    assert tenant_schema.default_currency == "DOP"
    loan = loan_factory(status="pending")
    garantia = Collateral.objects.create(
        loan=loan, collateral_type="other", description="Vehículo",
        estimated_value=Money(Decimal("5000.00"), "USD"), appraisal_value=Money(Decimal("4800.00"), "USD"),
    )
    resp = auth_client.patch(
        f"/api/loans/collaterals/{garantia.id}/",
        {"estimated_value": "5200.00", "appraisal_value": "4900.00"}, format="json",
    )
    assert resp.status_code == 200, resp.content
    garantia.refresh_from_db()
    assert garantia.estimated_value == Money(Decimal("5200.00"), "USD")
    assert garantia.appraisal_value == Money(Decimal("4900.00"), "USD")
