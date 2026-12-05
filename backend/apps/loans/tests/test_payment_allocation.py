"""F3b-1 · Task 1: reparto puro de un pago entre las cuotas abiertas.

El reparto por defecto es el del prototipo `payments-new.html`: cuota por cuota
(mora → interés → capital, de la más vieja a la más nueva) sobre las vencidas y la
siguiente; el sobrante es abono a capital desde la última cuota hacia atrás, y una
cuota futura cuyo capital queda cubierto se da por pagada con su interés condonado.
"""

from datetime import date, timedelta
from decimal import Decimal

import pytest
from moneyed import Money

from apps.loans.services.payment_allocation import (
    CuotaAbierta,
    MontoExcedido,
    PoliticaReparto,
    allocate,
    atajos,
    minimo_saldar_cuotas,
    open_installments,
)

D = Decimal
HOY = date(2026, 12, 4)


def _cuota(numero, mora, interes, capital, vencida):
    return CuotaAbierta(
        schedule_id=f"s{numero}",
        numero=numero,
        vence=HOY + timedelta(days=30 * (numero - 4)),
        mora=D(mora),
        interes=D(interes),
        capital=D(capital),
        vencida=vencida,
    )


def proto():
    """LN-2025-0089: 45,000 flat 3 %, 12 × (3,750 + 1,350); 1–2 pagadas, 3–4 vencidas con mora 500."""
    cuotas = [_cuota(3, 500, 1350, 3750, True), _cuota(4, 500, 1350, 3750, True)]
    cuotas += [_cuota(n, 0, 1350, 3750, False) for n in range(5, 13)]
    return cuotas


def _partes(linea):
    return (linea.mora, linea.interes, linea.capital)


def test_atajos_del_prototipo():
    assert atajos(proto()) == {
        "al_dia": D("11200.00"),
        "cuota_mas_vieja": D("5600.00"),
        "saldar": D("42550.00"),
    }


def test_cuota_mas_vieja_completa_solo_la_3():
    reparto = allocate(proto(), D("5600"))
    assert len(reparto.lineas) == 1
    linea = reparto.lineas[0]
    assert linea.numero == 3 and linea.tipo == "cuota"
    assert _partes(linea) == (D("500"), D("1350"), D("3750"))
    assert linea.completa is True
    assert linea.falta == D("0")
    assert reparto.total == D("5600.00")


def test_parcial_respeta_mora_interes_capital():
    reparto = allocate(proto(), D("1000"))
    assert len(reparto.lineas) == 1
    linea = reparto.lineas[0]
    assert linea.numero == 3
    assert _partes(linea) == (D("500"), D("500"), D("0"))
    assert linea.completa is False
    assert linea.falta == D("4600.00")


def test_al_dia_y_adelanto():
    reparto = allocate(proto(), D("12000"))
    assert [(ln.numero, ln.tipo, ln.completa) for ln in reparto.lineas] == [
        (3, "cuota", True),
        (4, "cuota", True),
        (5, "cuota", False),
    ]
    assert _partes(reparto.lineas[2]) == (D("0"), D("800"), D("0"))


def test_excedente_es_abono_desde_la_ultima():
    reparto = allocate(proto(), D("20000"))
    assert [(ln.numero, ln.tipo, ln.completa) for ln in reparto.lineas[:3]] == [
        (3, "cuota", True),
        (4, "cuota", True),
        (5, "cuota", True),
    ]
    assert sum(ln.mora + ln.interes + ln.capital for ln in reparto.lineas[:3]) == D("16300")
    assert len(reparto.lineas) == 4
    abono = reparto.lineas[3]
    assert (abono.numero, abono.tipo) == (12, "abono")
    assert _partes(abono) == (D("0"), D("0"), D("3700"))
    assert abono.interes_condonado == D("0")
    assert abono.completa is False


def test_saldar_condona_interes_futuro():
    reparto = allocate(proto(), D("42550"))
    abonos = [ln for ln in reparto.lineas if ln.tipo == "abono"]
    assert [ln.numero for ln in abonos] == [12, 11, 10, 9, 8, 7, 6]
    for linea in abonos:
        assert linea.capital == D("3750")
        assert linea.interes == D("0")
        assert linea.interes_condonado == D("1350")
        assert linea.completa is True
        assert linea.falta == D("0")
    assert sum(ln.capital + ln.interes + ln.mora for ln in reparto.lineas) == D("42550")
    assert reparto.total == D("42550.00")


def test_monto_mayor_que_saldar():
    with pytest.raises(MontoExcedido) as exc:
        allocate(proto(), D("42550.01"))
    assert exc.value.saldar == D("42550.00")


def test_sin_vencidas_cubre_la_siguiente_y_abona():
    cuotas = [_cuota(n, 0, 500, 1000, False) for n in (1, 2, 3)]
    reparto = allocate(cuotas, D("2000"))
    assert [(ln.numero, ln.tipo) for ln in reparto.lineas] == [(1, "cuota"), (3, "abono")]
    assert _partes(reparto.lineas[0]) == (D("0"), D("500"), D("1000"))
    assert reparto.lineas[0].completa is True
    assert reparto.lineas[1].capital == D("500")
    assert reparto.lineas[1].interes_condonado == D("0")
    assert reparto.lineas[1].completa is False


def test_orden_interes_primero():
    politica = PoliticaReparto(orden=("interest", "late_fee", "principal"))
    reparto = allocate(proto(), D("1000"), politica)
    assert len(reparto.lineas) == 1
    assert reparto.lineas[0].numero == 3
    assert _partes(reparto.lineas[0]) == (D("0"), D("1000"), D("0"))


def test_por_concepto_cobra_toda_la_mora_primero():
    politica = PoliticaReparto(modo="por_concepto")
    reparto = allocate(proto(), D("3000"), politica)
    assert [ln.numero for ln in reparto.lineas] == [3, 4]
    assert _partes(reparto.lineas[0]) == (D("500"), D("1350"), D("0"))
    assert _partes(reparto.lineas[1]) == (D("500"), D("650"), D("0"))


def test_adelantar_cuotas_no_condona():
    politica = PoliticaReparto(sobrante="adelantar_cuotas")
    reparto = allocate(proto(), D("20000"), politica)
    assert [(ln.numero, ln.tipo, ln.completa) for ln in reparto.lineas] == [
        (3, "cuota", True),
        (4, "cuota", True),
        (5, "cuota", True),
        (6, "cuota", False),
    ]
    assert _partes(reparto.lineas[3]) == (D("0"), D("1350"), D("2350"))
    assert all(ln.interes_condonado == D("0") for ln in reparto.lineas)
    assert atajos(proto(), politica)["saldar"] == D("42550") + 7 * D("1350")


def test_mora_pagada_en_parte():
    """La cuota tenía 500 de mora y ya se pagaron 300: sólo se cobra la que falta."""
    cuotas = [_cuota(3, 200, 1350, 3750, True), _cuota(4, 0, 1350, 3750, False)]
    reparto = allocate(cuotas, D("200"))
    assert len(reparto.lineas) == 1
    assert _partes(reparto.lineas[0]) == (D("200"), D("0"), D("0"))


def test_politica_de_tenant_sin_campos_usa_los_valores_por_defecto():
    class SinCampos:
        pass

    assert PoliticaReparto.de_tenant(SinCampos()) == PoliticaReparto()
    assert PoliticaReparto.de_tenant(None) == PoliticaReparto()


def test_politica_de_tenant_lee_sus_campos():
    class Tenant:
        payment_concept_order = "interest, principal ,late_fee"
        payment_allocation_mode = "por_concepto"
        payment_excess_mode = "adelantar_cuotas"

    assert PoliticaReparto.de_tenant(Tenant()) == PoliticaReparto(
        orden=("interest", "principal", "late_fee"),
        modo="por_concepto",
        sobrante="adelantar_cuotas",
    )


def test_politica_de_tenant_con_valores_invalidos_cae_a_los_de_defecto():
    class Tenant:
        payment_concept_order = "interest,interest,principal"
        payment_allocation_mode = "otro"
        payment_excess_mode = ""

    assert PoliticaReparto.de_tenant(Tenant()) == PoliticaReparto()


def test_open_installments_lee_las_lineas(active_loan, admin_user):
    from apps.loans.models import LoanPayment, PaymentAllocation

    schedules = list(active_loan.payment_schedules.order_by("installment_number"))
    primera = schedules[0]
    interes = primera.interest_amount.amount
    capital = primera.principal_amount.amount
    hoy = primera.due_date + timedelta(days=1)

    pago = LoanPayment.objects.create(
        loan=active_loan,
        amount=Money(interes + D("100"), "DOP"),
        payment_method="cash",
        status="completed",
        created_by=admin_user,
    )
    PaymentAllocation.objects.create(
        payment=pago,
        schedule=primera,
        kind="cuota",
        interest_paid=Money(interes, "DOP"),
        principal_paid=Money(D("100"), "DOP"),
    )

    cuotas = open_installments(active_loan, hoy)
    assert [c.numero for c in cuotas] == [s.installment_number for s in schedules]
    c1 = cuotas[0]
    assert c1.schedule_id == primera.id
    assert c1.vencida is True and cuotas[1].vencida is False
    assert c1.interes == D("0.00")
    assert c1.capital == capital - D("100")
    assert c1.mora == primera.late_fee_amount.amount

    LoanPayment.objects.filter(pk=pago.pk).update(status="reversed")
    c1 = open_installments(active_loan, hoy)[0]
    assert c1.interes == interes
    assert c1.capital == capital


def test_abono_condona_el_interes_de_una_cuota_sin_capital():
    """Una cuota restante con el capital ya cubierto y sólo interés se salda al llegarle el abono."""
    cuotas = [_cuota(3, 0, 1350, 3750, True), _cuota(4, 0, 1350, 3750, False)]
    cuotas += [_cuota(5, 0, 1350, 3750, False), _cuota(6, 0, 1350, 0, False)]
    saldar = atajos(cuotas)["saldar"]
    assert saldar == D("5100") * 2 + D("3750")

    reparto = allocate(cuotas, saldar)

    assert [(ln.numero, ln.tipo, ln.completa) for ln in reparto.lineas] == [
        (3, "cuota", True),
        (4, "cuota", True),
        (6, "abono", True),
        (5, "abono", True),
    ]
    seis = reparto.lineas[2]
    assert _partes(seis) == (D("0"), D("0"), D("0"))
    assert seis.interes_condonado == D("1350")
    assert seis.falta == D("0")
    assert reparto.lineas[3].interes_condonado == D("1350")


def test_cuota_sin_capital_antes_de_un_abono_parcial_no_se_condona():
    cuotas = [_cuota(4, 0, 1350, 3750, False), _cuota(5, 0, 1350, 0, False)]
    cuotas += [_cuota(6, 0, 1350, 3750, False)]

    reparto = allocate(cuotas, D("5100") + D("100"))

    assert [(ln.numero, ln.tipo, ln.completa) for ln in reparto.lineas] == [
        (4, "cuota", True),
        (6, "abono", False),
    ]
    assert all(ln.interes_condonado == D("0") for ln in reparto.lineas)


def test_sin_sobrante_no_se_condona_una_cuota_sin_capital():
    cuotas = [_cuota(4, 0, 1350, 3750, False), _cuota(5, 0, 1350, 0, False)]

    reparto = allocate(cuotas, D("5100"))

    assert [(ln.numero, ln.tipo) for ln in reparto.lineas] == [(4, "cuota")]


def test_open_installments_omite_las_cuotas_castigadas(active_loan):
    schedules = list(active_loan.payment_schedules.order_by("installment_number"))
    active_loan.payment_schedules.filter(pk=schedules[0].pk).update(status="written_off")

    cuotas = open_installments(active_loan, schedules[0].due_date + timedelta(days=1))

    assert [c.numero for c in cuotas] == [s.installment_number for s in schedules[1:]]


# ---------------------------------------------------------------------------
# Saldo anticipado con mínimo de cuotas (cláusula SEXTO del pagaré)
# ---------------------------------------------------------------------------

SEIS = PoliticaReparto(minimo_saldar=6)


def _al_dia(desde=3, hasta=12):
    """Cuotas `desde`..`hasta` de 3,750 + 1,350, ninguna vencida (1–2 ya pagadas)."""
    return [_cuota(n, 0, 1350, 3750, False) for n in range(desde, hasta + 1)]


def test_politica_por_defecto_no_tiene_minimo():
    assert PoliticaReparto().minimo_saldar == 0


def test_saldar_con_minimo_cobra_completas_las_primeras_seis():
    # Cubre la 3 (siguiente) y protege 4–8: total de 3–8 + capital de 9–12.
    assert atajos(_al_dia(), SEIS)["saldar"] == 6 * D("5100") + 4 * D("3750")
    assert minimo_saldar_cuotas(_al_dia(), SEIS) == 5


def test_saldar_sin_minimo_es_el_de_hoy():
    assert atajos(_al_dia(), PoliticaReparto(minimo_saldar=0))["saldar"] == D("5100") + 9 * D("3750")
    assert minimo_saldar_cuotas(_al_dia(), PoliticaReparto()) == 0


def test_quedan_menos_cuotas_que_el_minimo_se_cobran_todas():
    cuotas = _al_dia(9, 12)
    assert atajos(cuotas, SEIS)["saldar"] == 4 * D("5100")
    assert minimo_saldar_cuotas(cuotas, SEIS) == 3


def test_vencidas_y_siguiente_cuentan_dentro_del_minimo():
    # proto(): cubre 3, 4 (vencidas) y 5; protege 6, 7 y 8.
    assert atajos(proto(), SEIS)["saldar"] == D("42550") + 3 * D("1350")
    assert minimo_saldar_cuotas(proto(), SEIS) == 3


def test_pagar_saldar_con_minimo_no_condona_las_protegidas():
    saldar = atajos(proto(), SEIS)["saldar"]
    reparto = allocate(proto(), saldar, SEIS)

    assert all(ln.completa and ln.falta == D("0") for ln in reparto.lineas)
    por_numero = {ln.numero: ln for ln in reparto.lineas}
    assert sorted(por_numero) == list(range(3, 13))
    for n in (6, 7, 8):
        assert por_numero[n].tipo == "cuota"
        assert _partes(por_numero[n]) == (D("0"), D("1350"), D("3750"))
        assert por_numero[n].interes_condonado == D("0")
    for n in (9, 10, 11, 12):
        assert por_numero[n].tipo == "abono"
        assert por_numero[n].capital == D("3750")
        assert por_numero[n].interes_condonado == D("1350")
    assert sum(ln.total for ln in reparto.lineas) == saldar


def test_abonar_todo_el_capital_no_esquiva_la_clausula():
    # 42,550 = lo que hoy salda el préstamo; con el mínimo no alcanza.
    reparto = allocate(proto(), D("42550"), SEIS)
    por_numero = {ln.numero: ln for ln in reparto.lineas}

    for n in (6, 7, 8):
        assert por_numero[n].interes_condonado == D("0")
    # Abono hacia atrás: 12–9 se saldan; luego las protegidas de la más vieja a la
    # más nueva: 6 y 7 completas y la 8 sólo interés.
    assert _partes(por_numero[6]) == (D("0"), D("1350"), D("3750"))
    assert _partes(por_numero[7]) == (D("0"), D("1350"), D("3750"))
    assert _partes(por_numero[8]) == (D("0"), D("1050"), D("0"))
    assert por_numero[8].completa is False
    assert por_numero[8].falta == D("4050")
    assert sum(ln.interes_condonado for ln in reparto.lineas) == 4 * D("1350")


def _cuota_300_1000(numero, vencida=False):
    return _cuota(numero, 0, 300, 1000, vencida)


def test_sobrante_va_a_la_protegida_mas_vieja_en_el_orden_de_conceptos():
    # N = 6, quedan 10, 11 y 12: se paga la 10 (cubrir) y 500 de más.
    cuotas = [_cuota_300_1000(n) for n in (10, 11, 12)]
    reparto = allocate(cuotas, D("1300") + D("500"), SEIS)
    por_numero = {ln.numero: ln for ln in reparto.lineas}

    assert sorted(por_numero) == [10, 11]
    assert por_numero[10].completa is True
    assert por_numero[11].tipo == "cuota"
    assert _partes(por_numero[11]) == (D("0"), D("300"), D("200"))
    assert por_numero[11].interes_condonado == D("0")
    assert por_numero[11].completa is False
    assert por_numero[11].falta == D("800")


def test_con_cola_sin_proteger_el_sobrante_sigue_siendo_abono_desde_la_ultima():
    # N = 6, quedan 10 cuotas (3–12): cubre la 3, protege 4–8 y la cola es 9–12.
    cuotas = [_cuota_300_1000(n) for n in range(3, 13)]
    reparto = allocate(cuotas, D("1300") + D("1500"), SEIS)
    por_numero = {ln.numero: ln for ln in reparto.lineas}

    assert sorted(por_numero) == [3, 11, 12]
    assert por_numero[12].tipo == "abono"
    assert _partes(por_numero[12]) == (D("0"), D("0"), D("1000"))
    assert por_numero[12].interes_condonado == D("300")
    assert por_numero[11].tipo == "abono"
    assert _partes(por_numero[11]) == (D("0"), D("0"), D("500"))
    assert por_numero[11].interes_condonado == D("0")


def test_saldar_con_pocas_cuotas_cierra_el_prestamo():
    cuotas = [_cuota_300_1000(n) for n in (10, 11, 12)]
    saldar = atajos(cuotas, SEIS)["saldar"]
    assert saldar == 3 * D("1300")
    reparto = allocate(cuotas, saldar, SEIS)
    assert all(ln.completa and ln.falta == D("0") for ln in reparto.lineas)
    assert sum(ln.interes_condonado for ln in reparto.lineas) == D("0")


def test_minimo_con_adelantar_cuotas_no_cambia_nada():
    politica = PoliticaReparto(sobrante="adelantar_cuotas", minimo_saldar=6)
    sin = PoliticaReparto(sobrante="adelantar_cuotas")
    assert atajos(proto(), politica) == atajos(proto(), sin)
    assert allocate(proto(), D("20000"), politica) == allocate(proto(), D("20000"), sin)
    assert minimo_saldar_cuotas(proto(), politica) == 0


def test_politica_de_tenant_lee_el_minimo():
    class Tenant:
        early_payoff_min_installments = 6

    assert PoliticaReparto.de_tenant(Tenant()).minimo_saldar == 6


@pytest.mark.parametrize("valor", [None, -1, "6", 6.5, 61, True])
def test_politica_de_tenant_con_minimo_invalido_es_cero(valor):
    class Tenant:
        early_payoff_min_installments = valor

    assert PoliticaReparto.de_tenant(Tenant()).minimo_saldar == 0
