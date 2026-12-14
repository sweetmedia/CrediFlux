"""Task 5: totales y fechas del préstamo salen del mismo cálculo que la calculadora."""
from datetime import date
from decimal import Decimal

from moneyed import Money

from apps.loans.amortization import schedule_due_dates
from apps.loans.disbursement import generate_payment_schedule


def test_totales_coinciden_con_calculadora(loan_factory):
    loan = loan_factory(
        principal_amount=Money(Decimal("50000"), "DOP"), interest_rate=Decimal("5"),
        term_months=12, interest_type="french",
    )
    totals = loan.projected_totals()
    assert totals["payment"] == Decimal("5641.27")
    assert totals["total_amount"] == Decimal("67695.26")
    assert totals["total_interest"] == Decimal("17695.26")
    assert loan.total_amount.amount == Decimal("67695.26")


def test_totales_flat(loan_factory):
    loan = loan_factory(
        principal_amount=Money(Decimal("800000"), "DOP"), interest_rate=Decimal("15"),
        term_months=36, interest_type="flat",
    )
    assert loan.projected_totals()["total_interest"] == Decimal("800000") * Decimal("0.15") * 36


def test_total_usa_el_cronograma_si_existe(loan_factory):
    loan = loan_factory(interest_type="french", term_months=6)
    generate_payment_schedule(loan)
    suma = sum(s.total_amount.amount for s in loan.payment_schedules.all())
    assert loan.projected_totals()["total_amount"] == suma
    assert loan.total_amount.amount == suma


def test_fechas_mensuales_no_arrastran():
    assert schedule_due_dates(date(2027, 1, 31), "monthly", 4) == [
        date(2027, 1, 31), date(2027, 2, 28), date(2027, 3, 31), date(2027, 4, 30),
    ]


def test_fechas_otras_frecuencias():
    from datetime import timedelta
    first = date(2027, 1, 1)
    assert schedule_due_dates(first, "weekly", 3) == [first + timedelta(weeks=i) for i in range(3)]
    assert schedule_due_dates(first, "biweekly", 3) == [first + timedelta(weeks=2 * i) for i in range(3)]
    assert schedule_due_dates(first, "daily", 3) == [first + timedelta(days=i) for i in range(3)]


def test_cronograma_usa_fechas_ancladas(loan_factory):
    loan = loan_factory(interest_type="french", term_months=4, first_payment_date=date(2027, 1, 31),
                        disbursement_date=date(2026, 12, 31))
    generate_payment_schedule(loan)
    fechas = [s.due_date for s in loan.payment_schedules.order_by("installment_number")]
    assert fechas == [date(2027, 1, 31), date(2027, 2, 28), date(2027, 3, 31), date(2027, 4, 30)]
    loan.refresh_from_db()
    assert loan.maturity_date == date(2027, 4, 30)
