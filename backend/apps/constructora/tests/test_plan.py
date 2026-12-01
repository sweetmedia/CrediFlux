"""Cálculo puro del plan de pago del inicial (sin base de datos)."""
from datetime import date
from decimal import Decimal as D

import pytest

from apps.constructora.plan import PlanError, PlanLine, build_plan, split_evenly, validate_plan


def _plan(**over):
    kwargs = dict(
        price=D("133894.00"),
        initial_pct=D("25"),
        reservation=D("1000"),
        signing=D("2000"),
        extras=[(date(2026, 6, 15), D("5000")), (date(2026, 12, 15), D("5000"))],
        installments=40,
        first_due=date(2025, 9, 30),
        reservation_date=date(2025, 6, 1),
        signing_date=date(2025, 8, 1),
        delivery_date=date(2029, 1, 31),
    )
    kwargs.update(over)
    return build_plan(**kwargs)


def test_caso_canonico():
    lines = _plan()
    cuotas = [line.amount for line in lines if line.kind == "cuota"]
    assert len(cuotas) == 40
    assert cuotas[:39] == [D("511.84")] * 39 and cuotas[39] == D("511.74")
    assert sum(line.amount for line in lines if line.kind != "entrega") == D("33473.50")
    fechas = [line.due_date for line in lines if line.kind == "cuota"]
    assert fechas[0] == date(2025, 9, 30) and fechas[-1] == date(2028, 12, 30)
    assert next(line for line in lines if line.kind == "entrega").amount == D("100420.50")


def test_orden_y_tipos_del_plan():
    lines = _plan()
    kinds = [line.kind for line in lines]
    assert kinds == ["separacion", "firma", "adicional", "adicional"] + ["cuota"] * 40 + ["entrega"]
    assert [line.order for line in lines] == list(range(1, len(lines) + 1))
    assert lines[0].due_date == date(2025, 6, 1) and lines[0].amount == D("1000")
    assert lines[1].due_date == date(2025, 8, 1) and lines[1].amount == D("2000")
    assert lines[-1].due_date == date(2029, 1, 31)


@pytest.mark.parametrize("n", [1, 36, 40])
def test_suma_exacta(n):
    parts = split_evenly(D("20473.50"), n)
    assert len(parts) == n
    assert sum(parts) == D("20473.50")
    assert all(p == p.quantize(D("0.01")) for p in parts)


def test_split_evenly_n_invalido_falla():
    with pytest.raises(PlanError):
        split_evenly(D("100"), 0)


def test_cuotas_dia_31_caen_en_fin_de_mes():
    lines = _plan(
        price=D("1000"), initial_pct=D("30"), reservation=D("0"), signing=D("0"),
        extras=[], installments=4, first_due=date(2026, 1, 31), delivery_date=None,
    )
    assert [line.due_date for line in lines] == [
        date(2026, 1, 31), date(2026, 2, 28), date(2026, 3, 31), date(2026, 4, 30),
    ]


def test_cuotas_dia_31_bisiesto_y_cambio_de_anio():
    lines = _plan(
        price=D("1000"), initial_pct=D("30"), reservation=D("0"), signing=D("0"),
        extras=[], installments=3, first_due=date(2027, 12, 31), delivery_date=None,
    )
    assert [line.due_date for line in lines] == [date(2027, 12, 31), date(2028, 1, 31), date(2028, 2, 29)]


def test_inicial_se_redondea_half_up():
    # 100.10 * 5 / 100 = 5.005 -> 5.01 (half up; half even daría 5.00)
    lines = _plan(
        price=D("100.10"), initial_pct=D("5"), reservation=D("0"), signing=D("0"),
        extras=[], installments=1, delivery_date=None,
    )
    assert sum(line.amount for line in lines) == D("5.01")


def test_separacion_mas_firma_mayor_que_inicial_falla():
    with pytest.raises(PlanError):
        _plan(reservation=D("20000"), signing=D("20000"), extras=[])


def test_cero_cuotas_con_resto_falla():
    with pytest.raises(PlanError):
        _plan(installments=0)


def test_cero_cuotas_sin_resto_es_valido():
    lines = _plan(reservation=D("1000"), signing=D("2000"),
                  extras=[(date(2026, 6, 15), D("30473.50"))], installments=0)
    assert [line.kind for line in lines] == ["separacion", "firma", "adicional", "entrega"]
    validate_plan(lines, D("33473.50"))


def test_cuotas_con_inicial_ya_cubierto_falla():
    with pytest.raises(PlanError):
        _plan(extras=[(date(2026, 6, 15), D("30473.50"))], installments=3)


def test_sin_fecha_de_entrega_omite_entrega():
    lines = _plan(delivery_date=None)
    assert all(line.kind != "entrega" for line in lines)


@pytest.mark.parametrize("over", [
    {"price": D("0")}, {"price": D("-5")}, {"initial_pct": D("0")}, {"initial_pct": D("-1")},
    {"initial_pct": D("150")}, {"price": D("100.001")}, {"reservation": D("10.005")},
    {"signing": D("1.234")}, {"extras": [(date(2026, 6, 15), D("5.001"))]},
    {"reservation": D("-1")}, {"signing": D("-1")}, {"extras": [(date(2026, 6, 15), D("-1"))]},
])
def test_entradas_invalidas_fallan(over):
    with pytest.raises(PlanError):
        _plan(**over)


def test_validate_acepta_plan_construido():
    validate_plan(_plan(), D("33473.50"))


def test_validate_rechaza_suma_distinta():
    with pytest.raises(PlanError):
        validate_plan(_plan(), D("33473.51"))


def test_validate_rechaza_monto_no_positivo():
    lines = _plan()
    lines[0] = PlanLine("separacion", 1, lines[0].due_date, D("0"))
    # El inicial coincide con la suma (32473.50): sólo el monto en cero puede fallar.
    with pytest.raises(PlanError, match="mayores que cero"):
        validate_plan(lines, D("32473.50"))


def test_validate_rechaza_monto_con_fracciones_de_centavo():
    lines = _plan()
    lines[0] = PlanLine("separacion", 1, lines[0].due_date, D("1000.001"))
    with pytest.raises(PlanError, match="centavo"):
        validate_plan(lines, D("33473.501"))


def test_validate_rechaza_order_repetido():
    lines = _plan()
    lines[1] = PlanLine(lines[1].kind, 1, lines[1].due_date, lines[1].amount)
    with pytest.raises(PlanError, match="repetidas"):
        validate_plan(lines, D("33473.50"))


@pytest.mark.parametrize("price,pct,n", [("0.04", "25", 3), ("0.16", "25", 7)])
def test_inicial_que_no_alcanza_para_las_cuotas_falla(price, pct, n):
    with pytest.raises(PlanError, match=f"no alcanza para {n} cuotas"):
        _plan(price=D(price), initial_pct=D(pct), reservation=D("0"), signing=D("0"),
              extras=[], installments=n)


def test_inicial_100_por_ciento_omite_entrega():
    lines = _plan(initial_pct=D("100"), reservation=D("0"), signing=D("0"), extras=[])
    assert all(line.kind != "entrega" for line in lines)
    assert sum(line.amount for line in lines) == D("133894.00")


def test_validate_rechaza_cuotas_fuera_de_orden():
    lines = _plan()
    i, j = 4, 5  # primeras dos cuotas, se intercambian las fechas
    a, b = lines[i], lines[j]
    lines[i] = PlanLine(a.kind, a.order, b.due_date, a.amount)
    lines[j] = PlanLine(b.kind, b.order, a.due_date, b.amount)
    with pytest.raises(PlanError):
        validate_plan(lines, D("33473.50"))


def test_validate_no_cuenta_la_entrega():
    lines = _plan()
    quitada = [line for line in lines if line.kind != "entrega"]
    validate_plan(quitada, D("33473.50"))
