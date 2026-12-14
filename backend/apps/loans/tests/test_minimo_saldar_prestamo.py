"""El mínimo de cuotas al saldar (cláusula SEXTO) es el del contrato de cada préstamo.

Decisión de Juan (5-dic): el préstamo guarda el número que dice su contrato al generarse; el
número de la financiera sólo vale para los contratos nuevos, y un contrato sin la cláusula
deja 0.
"""
import importlib

import pytest
from django.apps import apps as django_apps
from django.utils import timezone

from apps.loans.models import Loan
from apps.loans.models_contracts import Contract, ContractTemplate
from apps.loans.services.contracts import (
    fijar_minimo_saldar,
    minimo_saldar_del_texto,
    seed_system_templates,
)
from apps.loans.services.payment_allocation import politica_del_prestamo

PAGARE = 'Pagaré notarial con co-deudor'


@pytest.fixture
def minimo_financiera(tenant_schema):
    """Cambia el mínimo de la financiera (guardado: la API lo lee de la base) y lo restaura."""
    antes = tenant_schema.early_payoff_min_installments

    def cambiar(n):
        tenant_schema.early_payoff_min_installments = n
        tenant_schema.save(update_fields=['early_payoff_min_installments'])

    yield cambiar
    cambiar(antes)


def _payload(customer, **extra):
    return {
        'customer': str(customer.id), 'loan_type': 'personal',
        'principal_amount': '5000.00', 'principal_amount_currency': 'DOP',
        'interest_rate': '5.00', 'interest_type': 'flat', 'term_months': 6,
        'payment_frequency': 'monthly', 'payment_amount': '1.00',
        'payment_amount_currency': 'DOP', **extra,
    }


def _crear(auth_client, customer_factory, plantilla=None):
    seed_system_templates()
    extra = {}
    if plantilla:
        extra['contract_template'] = str(ContractTemplate.objects.get(name=plantilla).pk)
    resp = auth_client.post('/api/loans/', _payload(customer_factory(), **extra), format='json')
    assert resp.status_code == 201, resp.content
    return Loan.objects.get(pk=resp.json()['id'])


# --- El texto dice el número ------------------------------------------------------------------

@pytest.mark.parametrize('texto, n', [
    ('se comprometen con LA ACREEDORA a un pago mínimo de SEIS (6) cuotas a título de indemnización', 6),
    ('a un pago mínimo de seis (6) cuotas a título de indemnización;', 6),  # copia editada a mano
    ('a un pago mínimo de UNA (1) cuota a título de indemnización', 1),
    ('a un pago minimo de doce (12) cuotas a titulo de indemnizacion', 12),
    ('sólo pagarán el capital pendiente, sin indemnización alguna', 0),
    ('Contrato sin cláusula de saldo anticipado.', 0),
    ('', 0),
    (None, 0),
    ('pago mínimo de NOVENTA Y NUEVE (99) cuotas a título de indemnización', 60),
])
def test_minimo_saldar_del_texto(texto, n):
    assert minimo_saldar_del_texto(texto) == n


# --- Al generar el contrato -------------------------------------------------------------------

@pytest.mark.django_db
def test_contrato_con_la_clausula_fija_el_numero_de_la_financiera(auth_client, customer_factory, minimo_financiera):
    minimo_financiera(6)
    loan = _crear(auth_client, customer_factory, PAGARE)
    assert loan.early_payoff_min_installments == 6


@pytest.mark.django_db
def test_contrato_sin_la_clausula_deja_cero(auth_client, customer_factory, minimo_financiera):
    minimo_financiera(6)
    loan = _crear(auth_client, customer_factory)  # el modelo genérico no trae SEXTO
    assert loan.early_payoff_min_installments == 0


@pytest.mark.django_db
def test_financiera_en_cero_deja_cero(auth_client, customer_factory, minimo_financiera):
    minimo_financiera(0)
    loan = _crear(auth_client, customer_factory, PAGARE)
    assert loan.early_payoff_min_installments == 0


@pytest.mark.django_db
def test_regenerar_un_contrato_sin_firmar_toma_el_numero_nuevo(auth_client, customer_factory, minimo_financiera):
    minimo_financiera(6)
    loan = _crear(auth_client, customer_factory, PAGARE)
    minimo_financiera(3)
    contrato = Contract.objects.get(loan=loan)
    resp = auth_client.post(f'/api/loans/contracts/{contrato.pk}/regenerate/')
    assert resp.status_code == 200, resp.content
    loan.refresh_from_db()
    assert loan.early_payoff_min_installments == 3


@pytest.mark.django_db
def test_cambiar_terminos_regenera_con_la_financiera(auth_client, customer_factory, minimo_financiera):
    """El PATCH de términos rehace el contrato con la financiera: la cláusula no queda en blanco."""
    minimo_financiera(6)
    loan = _crear(auth_client, customer_factory, PAGARE)
    resp = auth_client.patch(f'/api/loans/{loan.pk}/', {'term_months': 12}, format='json')
    assert resp.status_code == 200, resp.content
    loan.refresh_from_db()
    assert loan.early_payoff_min_installments == 6
    assert 'SEIS (6) cuotas' in Contract.objects.get(loan=loan).content


@pytest.mark.django_db
def test_contrato_firmado_conserva_su_numero(auth_client, customer_factory, minimo_financiera):
    minimo_financiera(6)
    loan = _crear(auth_client, customer_factory, PAGARE)
    Contract.objects.filter(loan=loan).update(status='signed', customer_signed_at=timezone.now())
    minimo_financiera(2)
    fijar_minimo_saldar(loan, 'a un pago mínimo de DOS (2) cuotas a título de indemnización')
    loan.refresh_from_db()
    assert loan.early_payoff_min_installments == 6


# --- Al cobrar --------------------------------------------------------------------------------

@pytest.mark.django_db
def test_politica_del_prestamo_usa_el_numero_del_prestamo(tenant_schema, minimo_financiera, loan_factory):
    minimo_financiera(6)
    loan = loan_factory()
    assert politica_del_prestamo(loan).minimo_saldar == 0
    loan.early_payoff_min_installments = 4
    assert politica_del_prestamo(loan).minimo_saldar == 4


@pytest.mark.django_db
def test_politica_del_prestamo_conserva_el_reparto_de_la_financiera(tenant_schema, loan_factory):
    from apps.loans.services.payment_allocation import politica_actual

    loan = loan_factory()
    loan.early_payoff_min_installments = 6
    politica = politica_del_prestamo(loan)
    base = politica_actual()
    assert (politica.orden, politica.modo, politica.sobrante) == (base.orden, base.modo, base.sobrante)


# --- Migración 0035: los préstamos existentes toman el número de su contrato ------------------

def _contrato(loan, contenido, **campos):
    from apps.loans.models_contracts import Contract

    return Contract.objects.create(loan=loan, content=contenido, **campos)


@pytest.mark.django_db
def test_migracion_toma_el_numero_del_contrato_vigente(tenant_schema, loan_factory, capsys):
    migracion = importlib.import_module('apps.loans.migrations.0035_loan_early_payoff_min_installments')
    seis = 'a un pago mínimo de SEIS (6) cuotas a título de indemnización'
    tres = 'a un pago mínimo de TRES (3) cuotas a título de indemnización'

    con_pagare = loan_factory()
    _contrato(con_pagare, seis, status='signed', customer_signed_at=timezone.now())
    generico = loan_factory()
    _contrato(generico, 'Contrato sin cláusula.', status='pending_signature')
    firmado_y_borrador = loan_factory()
    _contrato(firmado_y_borrador, tres, status='active', customer_signed_at=timezone.now())
    _contrato(firmado_y_borrador, 'Borrador sin cláusula.', status='draft')
    cancelado = loan_factory()
    _contrato(cancelado, seis, status='cancelled')
    sin_contrato = loan_factory()

    Loan.objects.update(early_payoff_min_installments=0)
    migracion.fijar_desde_contratos(django_apps, None)

    def n(loan):
        loan.refresh_from_db()
        return loan.early_payoff_min_installments

    assert n(con_pagare) == 6
    assert n(generico) == 0
    assert n(firmado_y_borrador) == 3
    assert n(cancelado) == 0
    assert n(sin_contrato) == 0
    assert 'préstamos con mínimo al saldar: 2' in capsys.readouterr().out


# --- Al firmar y al desembolsar vale el contrato firmado, no el último generado -----------------

@pytest.mark.django_db
def test_firmar_fija_el_numero_del_contrato_firmado(auth_client, customer_factory, minimo_financiera):
    """Otro borrador con el pagaré generado después no cambia lo que firma el cliente."""
    minimo_financiera(6)
    loan = _crear(auth_client, customer_factory)  # contrato genérico por firmar: 0
    generico = Contract.objects.get(loan=loan)
    pagare = ContractTemplate.objects.get(name=PAGARE)
    borrador = Contract.objects.create(loan=loan, template=pagare, status='draft', content='')
    resp = auth_client.post(f'/api/loans/contracts/{borrador.pk}/regenerate/')
    assert resp.status_code == 200, resp.content
    loan.refresh_from_db()
    assert loan.early_payoff_min_installments == 6  # el último generado

    resp = auth_client.post(f'/api/loans/contracts/{generico.pk}/sign_customer/', {}, format='json')
    assert resp.status_code == 200, resp.content
    loan.refresh_from_db()
    assert loan.early_payoff_min_installments == 0


@pytest.mark.django_db
def test_desembolsar_toma_el_numero_del_contrato_desembolsado(tenant_schema, loan_factory):
    from apps.loans.disbursement import apply_disbursement

    loan = loan_factory()
    contrato = _contrato(
        loan, 'a un pago mínimo de CUATRO (4) cuotas a título de indemnización',
        status='signed', customer_signed_at=timezone.now(),
    )
    apply_disbursement(loan, contrato)
    loan.refresh_from_db()
    assert loan.early_payoff_min_installments == 4
