"""Variables de plantillas de contrato y montos en letras."""

from datetime import date
from decimal import Decimal

import pytest
from django.core.management import call_command

from apps.loans.utils_contracts import (
    amount_to_words_es,
    number_to_words_es,
    replace_contract_variables,
)


@pytest.mark.parametrize(
    "number, expected",
    [
        (0, "CERO"),
        (1, "UNO"),
        (15, "QUINCE"),
        (21, "VEINTIUNO"),
        (24, "VEINTICUATRO"),
        (100, "CIEN"),
        (101, "CIENTO UNO"),
        (500, "QUINIENTOS"),
        (1000, "MIL"),
        (1001, "MIL UNO"),
        (21000, "VEINTIÚN MIL"),
        (82800, "OCHENTA Y DOS MIL OCHOCIENTOS"),
        (1000000, "UN MILLÓN"),
        (2500000, "DOS MILLONES QUINIENTOS MIL"),
    ],
)
def test_number_to_words_es(number, expected):
    assert number_to_words_es(number) == expected


def test_amount_to_words_es():
    assert amount_to_words_es(Decimal("82800.00")) == "OCHENTA Y DOS MIL OCHOCIENTOS PESOS CON 00/100"
    assert amount_to_words_es(Decimal("3450.5")) == "TRES MIL CUATROCIENTOS CINCUENTA PESOS CON 50/100"
    assert amount_to_words_es(Decimal("1")) == "UN PESO CON 00/100"


@pytest.fixture
def loan(tenant_schema):
    from apps.loans.models import Customer, Loan, LoanSchedule
    from apps.loans.models_guarantors import Guarantor

    customer = Customer.objects.create(
        first_name="Juan", last_name="Pérez Arocha", date_of_birth=date(1990, 1, 1),
        email="juan@crediflux.test", phone="+18095550101",
        address_line1="Calle 4 #26", city="Santiago", state="Santiago",
        postal_code="51000", id_type="cedula", id_number="035-0038658-7",
    )
    loan = Loan.objects.create(
        customer=customer, loan_type="personal", principal_amount=Decimal("60000"),
        interest_rate=Decimal("4.69"), term_months=12, payment_frequency="biweekly",
        payment_amount=Decimal("3450"), first_payment_date=date(2026, 5, 1),
        maturity_date=date(2027, 4, 1),
    )
    for n in range(1, 25):
        LoanSchedule.objects.create(
            loan=loan, installment_number=n, due_date=date(2026, 5, 1) if n == 1 else date(2027, 4, 15),
            total_amount=Decimal("3450"), principal_amount=Decimal("2500"), interest_amount=Decimal("950"),
        )
    Guarantor.objects.create(
        loan=loan, first_name="Pedro", last_name="Pérez Arocha", id_type="cedula",
        id_number="031-0000000-1", phone="+18095550102", address="Calle 8, Gurabo",
        relationship="sibling",
    )
    return loan


def test_variables_de_pagare(loan, tenant):
    tenant.late_fee_percentage = Decimal("2.50")
    tenant.late_fee_frequency = "daily"
    tenant.tax_id = "031-1111111-1"
    content = (
        "{{total_con_interes_letras}} ({{total_con_interes}})|{{cantidad_cuotas_letras}} ({{cantidad_cuotas}})"
        "|{{frecuencia_pago_plural}}|{{monto_cuota_letras}}|{{mora_porcentaje}} {{mora_frecuencia}}"
        "|{{payment_frequency}}|{{guarantor_name}}|{{final_payment_date}}|{{company_tax_id}}"
    )
    rendered = replace_contract_variables(content, loan, tenant).split("|")
    assert rendered[0] == "OCHENTA Y DOS MIL OCHOCIENTOS PESOS DOMINICANOS CON 00/100 (RD$ 82,800.00)"
    assert rendered[1] == "VEINTICUATRO (24)"
    assert rendered[2] == "quincenales"
    assert rendered[3] == "TRES MIL CUATROCIENTOS CINCUENTA PESOS DOMINICANOS CON 00/100"
    assert rendered[4] == "2.50% por cada día de retraso"
    assert rendered[5] == "Quincenal"
    assert rendered[6] == "Pedro Pérez Arocha"
    # La última cuota del calendario manda sobre maturity_date
    assert rendered[7] == "15 de abril de 2027"
    assert rendered[8] == "031-1111111-1"


def test_seed_pagare_notarial_es_idempotente(tenant_schema, tenant):
    from apps.loans.models_contracts import ContractTemplate

    call_command("seed_contract_templates", schema=tenant.schema_name)
    call_command("seed_contract_templates", schema=tenant.schema_name)
    templates = ContractTemplate.objects.filter(name="Pagaré notarial con co-deudor")
    assert templates.count() == 1
    template = templates.get()
    assert template.includes_signatures is True
    assert "{{guarantor_name}}" in template.content
    assert "{{total_con_interes_letras}}" in template.content


# --- Cláusula de mora: dice la política de la financiera -------------------------------------

def _politica(tenant, **campos):
    from djmoney.money import Money

    base = {"late_fee_type": "percentage", "late_fee_percentage": Decimal("2.50"),
            "late_fee_fixed_amount": Money(0, "DOP"), "late_fee_frequency": "daily",
            "grace_period_days": 0}
    base.update(campos)
    for campo, valor in base.items():
        setattr(tenant, campo, valor)
    return tenant


def _clausula(loan, tenant):
    return replace_contract_variables("{{mora_clausula}}", loan, tenant)


@pytest.mark.parametrize(
    "percentage, expected",
    [
        (Decimal("2.50"), "DOS PUNTO CINCO POR CIENTO (2.5 %)"),
        (Decimal("5.00"), "CINCO POR CIENTO (5 %)"),
        (Decimal("1.00"), "UN POR CIENTO (1 %)"),
        (Decimal("2.25"), "DOS PUNTO VEINTICINCO POR CIENTO (2.25 %)"),
        (Decimal("0.05"), "CERO PUNTO CERO CINCO POR CIENTO (0.05 %)"),
        (Decimal("21.00"), "VEINTIÚN POR CIENTO (21 %)"),
    ],
)
def test_porcentaje_en_letras(percentage, expected):
    from apps.loans.utils_contracts import percentage_to_words_es

    assert percentage_to_words_es(percentage) == expected


def test_clausula_porcentaje_diario_como_el_modelo_de_juan(loan, tenant):
    _politica(tenant)
    assert _clausula(loan, tenant) == (
        "una suma adicional equivalente al DOS PUNTO CINCO POR CIENTO (2.5 %) del saldo "
        "pendiente de dicha cuota por cada día de retraso, a título de interés indemnizatorio o mora, así como"
    )


def test_clausula_porcentaje_mensual(loan, tenant):
    _politica(tenant, late_fee_percentage=Decimal("5.00"), late_fee_frequency="monthly")
    assert "al CINCO POR CIENTO (5 %) del saldo pendiente de dicha cuota por cada mes de retraso" in _clausula(loan, tenant)


def test_clausula_monto_fijo_unico(loan, tenant):
    from djmoney.money import Money

    _politica(tenant, late_fee_type="fixed", late_fee_fixed_amount=Money(500, "DOP"),
              late_fee_frequency="one_time")
    assert _clausula(loan, tenant) == (
        "una suma adicional de QUINIENTOS PESOS DOMINICANOS CON 00/100 (RD$ 500.00) por única vez "
        "al vencer la cuota, a título de interés indemnizatorio o mora, así como"
    )


def test_clausula_con_dias_de_gracia(loan, tenant):
    _politica(tenant, grace_period_days=3)
    texto = _clausula(loan, tenant)
    assert "por cada día de retraso, después de TRES (3) días de gracia, a título de" in texto
    _politica(tenant, grace_period_days=1)
    assert "después de UN (1) día de gracia" in _clausula(loan, tenant)


def test_clausula_monto_fijo_con_gracia_unica_vez_no_se_contradice(loan, tenant):
    from djmoney.money import Money

    _politica(tenant, late_fee_type="fixed", late_fee_fixed_amount=Money(500, "DOP"),
              late_fee_frequency="one_time", grace_period_days=3)
    texto = _clausula(loan, tenant)
    assert "por única vez cuando la cuota tenga más de TRES (3) días de retraso, a título de" in texto
    assert "al vencer la cuota" not in texto and "de gracia" not in texto
    _politica(tenant, late_fee_type="fixed", late_fee_fixed_amount=Money(500, "DOP"),
              late_fee_frequency="one_time", grace_period_days=1)
    assert "más de UN (1) día de retraso" in _clausula(loan, tenant)


def test_clausula_monto_fijo_cero_dice_el_monto_de_constance(loan, tenant):
    from constance.test import override_config
    from djmoney.money import Money

    _politica(tenant, late_fee_type="fixed", late_fee_fixed_amount=Money(0, "DOP"),
              late_fee_frequency="one_time")
    with override_config(LATE_PAYMENT_FEE=750):
        texto = _clausula(loan, tenant)
        etiqueta = replace_contract_variables("{{mora_porcentaje}}", loan, tenant)
    assert "SETECIENTOS CINCUENTA PESOS DOMINICANOS CON 00/100 (RD$ 750.00)" in texto
    assert etiqueta == "RD$ 750.00"


def test_clausula_sin_mora_conserva_costas(loan, tenant):
    _politica(tenant, late_fee_type="none")
    texto = _clausula(loan, tenant)
    assert texto == ", sin recargo alguno por concepto de interés indemnizatorio o mora,"


@pytest.mark.parametrize("plantilla, esperado", [
    ("contrato_prestamo.txt",
     "a pagar, sin recargo alguno por concepto de interés indemnizatorio o mora, todas las costas y gastos (incluyendo honorarios de abogados)"),
    ("pagare_notarial_codeudor.txt",
     "se obligan a pagar, sin recargo alguno por concepto de interés indemnizatorio o mora, todas las costas y gastos (incluyendo honorarios de abogados)"),
])
def test_plantillas_sin_mora_leen_bien(loan, tenant, plantilla, esperado):
    from apps.loans.services.contracts import TEMPLATES_DIR

    _politica(tenant, late_fee_type="none")
    fuente = (TEMPLATES_DIR / plantilla).read_text(encoding="utf-8")
    texto = replace_contract_variables(fuente, loan, tenant)
    assert esperado in texto
    assert "únicamente" not in texto and " ," not in texto


def test_mora_porcentaje_sigue_para_plantillas_propias(loan, tenant):
    from djmoney.money import Money

    _politica(tenant)
    assert replace_contract_variables("{{mora_porcentaje}}", loan, tenant) == "2.50%"
    _politica(tenant, late_fee_type="fixed", late_fee_fixed_amount=Money(500, "DOP"))
    assert replace_contract_variables("{{mora_porcentaje}}", loan, tenant) == "RD$ 500.00"
    _politica(tenant, late_fee_type="none")
    assert replace_contract_variables("{{mora_porcentaje}}", loan, tenant) == "0%"


@pytest.mark.parametrize("plantilla", ["contrato_prestamo.txt", "pagare_notarial_codeudor.txt"])
@pytest.mark.parametrize(
    "politica",
    [
        {},
        {"late_fee_type": "fixed", "late_fee_frequency": "one_time", "grace_period_days": 2},
        {"late_fee_type": "none"},
    ],
)
def test_plantillas_de_fabrica_usan_la_clausula(loan, tenant, plantilla, politica):
    import re
    from apps.loans.services.contracts import TEMPLATES_DIR

    if politica.get("late_fee_type") == "fixed":
        from djmoney.money import Money
        politica = {**politica, "late_fee_fixed_amount": Money(500, "DOP")}
    _politica(tenant, **politica)
    fuente = (TEMPLATES_DIR / plantilla).read_text(encoding="utf-8")
    assert "{{mora_clausula}}" in fuente
    assert "{{mora_porcentaje}}" not in fuente and "{{mora_frecuencia}}" not in fuente
    texto = replace_contract_variables(fuente, loan, tenant)
    assert not re.findall(r"\{\{.*?\}\}", texto)
    assert "costas y gastos" in texto


# --- Migración de datos: pone la cláusula en las copias sin editar -------------------------

def test_migracion_actualiza_solo_copias_de_fabrica(tenant_schema):
    import importlib
    from django.apps import apps as django_apps
    from apps.loans.models_contracts import ContractTemplate

    migracion = importlib.import_module("apps.loans.migrations.0033_clausula_mora_plantillas")
    ContractTemplate.objects.all().delete()
    intacta = ContractTemplate.objects.create(
        name="Contrato de préstamo (modelo CrediFlux)", content=migracion.ANTERIOR["contrato_prestamo.txt"])
    pagare = ContractTemplate.objects.create(
        name="Pagaré notarial con co-deudor", content=migracion.ANTERIOR["pagare_notarial_codeudor.txt"])
    editada = ContractTemplate.objects.create(
        name="Contrato editado", content=migracion.ANTERIOR["contrato_prestamo.txt"] + "\nCláusula propia.")

    migracion.poner_clausula_de_mora(django_apps, None)

    for plantilla, archivo in ((intacta, "contrato_prestamo.txt"), (pagare, "pagare_notarial_codeudor.txt")):
        plantilla.refresh_from_db()
        assert plantilla.content == migracion.NUEVO[archivo]
    editada.refresh_from_db()
    assert editada.content == migracion.ANTERIOR["contrato_prestamo.txt"] + "\nCláusula propia."


def test_migracion_informa_actualizadas_y_editadas_y_revierte(tenant_schema, capsys):
    import importlib
    from django.apps import apps as django_apps
    from apps.loans.models_contracts import ContractTemplate

    migracion = importlib.import_module("apps.loans.migrations.0033_clausula_mora_plantillas")
    ContractTemplate.objects.all().delete()
    ContractTemplate.objects.create(
        name="Contrato de préstamo (modelo CrediFlux)", content=migracion.ANTERIOR["contrato_prestamo.txt"])
    ContractTemplate.objects.create(
        name="Pagaré notarial con co-deudor", content=migracion.ANTERIOR["pagare_notarial_codeudor.txt"] + "\nEditado")

    assert migracion.poner_clausula_de_mora(django_apps, None) == (1, 1)
    salida = capsys.readouterr().out
    assert "1 copia(s) actualizada(s)" in salida and "1 editada(s)" in salida

    assert migracion.volver_a_la_anterior(django_apps, None) == (1, 1)
    assert ContractTemplate.objects.filter(content=migracion.ANTERIOR["contrato_prestamo.txt"]).count() == 1


# --- La coma de «sin recargo» sólo se pega a «pagar», no recorre el cuerpo ----------------------

def test_plantilla_propia_con_la_variable_al_inicio_de_linea_no_pierde_saltos(loan, tenant):
    _politica(tenant, late_fee_type="none")
    fuente = "PRIMERO: texto previo.\n\n{{mora_clausula}} todas las costas.\n\nSEGUNDO: fin."
    texto = replace_contract_variables(fuente, loan, tenant)
    assert texto.startswith("PRIMERO: texto previo.\n\n")
    assert "\n\n, sin recargo alguno" in texto or "\n\nsin recargo alguno" in texto
    assert "SEGUNDO: fin." in texto and "\n\nSEGUNDO" in texto


def test_coma_sin_mora_no_se_pega_a_un_salto_de_linea_anterior(loan, tenant):
    _politica(tenant, late_fee_type="none")
    texto = replace_contract_variables("a pagar\n{{mora_clausula}} costas", loan, tenant)
    assert texto == "a pagar\n, sin recargo alguno por concepto de interés indemnizatorio o mora, costas"


def test_coma_sin_mora_se_pega_a_la_palabra_anterior_en_la_misma_linea(loan, tenant):
    _politica(tenant, late_fee_type="none")
    texto = replace_contract_variables("a pagar {{mora_clausula}} costas", loan, tenant)
    assert texto == "a pagar, sin recargo alguno por concepto de interés indemnizatorio o mora, costas"


# --- Cláusula de saldo anticipado (SEXTO del pagaré): el mínimo de cuotas de la financiera -----

@pytest.fixture
def minimo(tenant, monkeypatch):
    """Fija el mínimo de cuotas en el tenant de la sesión y lo restaura al terminar."""
    return lambda n: monkeypatch.setattr(tenant, "early_payoff_min_installments", n)


def _saldo(loan, tenant, minimo, n):
    minimo(n)
    return replace_contract_variables("{{clausula_saldo_anticipado}}", loan, tenant)


def test_clausula_saldo_anticipado_con_seis(loan, tenant, minimo):
    assert _saldo(loan, tenant, minimo, 6) == (
        "se comprometen con LA ACREEDORA a un pago mínimo de SEIS (6) cuotas a título de indemnización"
    )


@pytest.mark.parametrize("n, letras", [(1, "UNA (1) cuota"), (21, "VEINTIUNA (21) cuotas"), (12, "DOCE (12) cuotas")])
def test_clausula_saldo_anticipado_en_femenino(loan, tenant, minimo, n, letras):
    assert f"pago mínimo de {letras} a título" in _saldo(loan, tenant, minimo, n)


def test_clausula_saldo_anticipado_con_cero(loan, tenant, minimo):
    assert _saldo(loan, tenant, minimo, 0) == "sólo pagarán el capital pendiente, sin indemnización alguna"


def test_clausula_saldo_anticipado_sin_financiera(loan):
    from apps.loans.utils_contracts import BLANK

    assert replace_contract_variables("{{clausula_saldo_anticipado}}", loan, None) == BLANK


def test_clausula_saldo_anticipado_en_la_lista_de_variables():
    from apps.loans.utils_contracts import get_available_variables

    variables = get_available_variables()
    planas = variables if isinstance(variables, list) else [v for g in variables.values() for v in g]
    assert any(v["variable"] == "{{clausula_saldo_anticipado}}" for v in planas)


@pytest.mark.parametrize("n", [6, 0])
def test_pagare_usa_la_clausula_de_saldo_anticipado(loan, tenant, minimo, n):
    import re
    from apps.loans.services.contracts import TEMPLATES_DIR

    fuente = (TEMPLATES_DIR / "pagare_notarial_codeudor.txt").read_text(encoding="utf-8")
    assert "{{clausula_saldo_anticipado}}" in fuente
    assert "seis (6) cuotas" not in fuente
    minimo(n)
    texto = replace_contract_variables(fuente, loan, tenant)
    assert not re.findall(r"\{\{.*?\}\}", texto)
    sexto = next(linea for linea in texto.splitlines() if linea.startswith("SEXTO:"))
    assert sexto.startswith(
        "SEXTO: En caso de que EL DEUDOR y EL CO-DEUDOR pretendan saldar dicha deuda antes del plazo "
        "establecido en este contrato, "
    )
    assert sexto.endswith(";")
    if n:
        assert "pago mínimo de SEIS (6) cuotas a título de indemnización;" in sexto
    else:
        assert "sólo pagarán el capital pendiente, sin indemnización alguna;" in sexto


def test_migracion_saldo_anticipado_solo_copias_sin_editar(tenant_schema, capsys):
    import importlib
    from django.apps import apps as django_apps
    from apps.loans.models_contracts import ContractTemplate
    from apps.loans.services.contracts import TEMPLATES_DIR

    migracion = importlib.import_module("apps.loans.migrations.0034_clausula_saldo_anticipado")
    anterior = migracion.ANTERIOR["pagare_notarial_codeudor.txt"]
    assert "seis (6) cuotas a título de indemnización" in anterior
    ContractTemplate.objects.all().delete()
    intacta = ContractTemplate.objects.create(name="Pagaré notarial con co-deudor", content=anterior)
    editada = ContractTemplate.objects.create(name="Pagaré notarial con co-deudor", content=anterior + "\nPropia.")

    assert migracion.poner_clausula(django_apps, None) == (1, 1)
    salida = capsys.readouterr().out
    assert "1 copia(s) actualizada(s)" in salida and "1 editada(s)" in salida

    intacta.refresh_from_db()
    editada.refresh_from_db()
    # El archivo de hoy lleva además `{{moneda_curso}}` (0037) donde 0034 dejaba la frase.
    assert intacta.content == (TEMPLATES_DIR / "pagare_notarial_codeudor.txt").read_text(
        encoding="utf-8").replace("{{moneda_curso}}", "moneda de curso legal")
    assert editada.content == anterior + "\nPropia."

    assert migracion.volver_a_la_anterior(django_apps, None) == (1, 1)
    intacta.refresh_from_db()
    assert intacta.content == anterior


def test_total_amount_se_puede_pisar_para_un_documento(loan, tenant):
    contenido = "{{total_amount}}|{{ total_amount }}"

    assert replace_contract_variables(contenido, loan, tenant, overrides={"total_amount": "RD$ 15,488.89"}) \
        == "RD$ 15,488.89|RD$ 15,488.89"
    # Sin `overrides` la variable conserva su valor de siempre (saldo pendiente del préstamo).
    assert replace_contract_variables(contenido, loan, tenant) != "RD$ 15,488.89|RD$ 15,488.89"


def test_fecha_del_acto_es_la_de_hoy_en_la_zona_del_tenant(loan, tenant):
    from datetime import datetime, timezone as dt_timezone
    from unittest import mock

    from django.utils import timezone as tz

    # 02:30 UTC del 6-dic es todavía el 5-dic en Santo Domingo (UTC-4).
    instante = datetime(2026, 12, 6, 2, 30, tzinfo=dt_timezone.utc)
    with mock.patch.object(tz, "now", return_value=instante), tz.override("America/Santo_Domingo"):
        rendered = replace_contract_variables("{{dia}}|{{mes}}|{{año}}", loan, tenant)

    assert rendered == "5|diciembre|2026"


def test_ciudad_del_tenant_sin_ciudad_deja_linea_en_blanco(loan, tenant):
    tenant.city = None

    assert replace_contract_variables("{{ciudad}}", loan, tenant) == "________________"
