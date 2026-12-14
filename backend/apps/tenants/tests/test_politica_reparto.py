"""Política de reparto de pagos de la financiera (Configuración › Préstamos)."""
import pytest

from apps.loans.services.payment_allocation import PoliticaReparto
from apps.tenants.models import Tenant

pytestmark = pytest.mark.django_db

URL = '/api/tenants/settings/'


def test_politica_por_defecto_es_la_del_prototipo(tenant):
    t = Tenant.objects.get(pk=tenant.pk)
    assert t.payment_concept_order == 'late_fee,interest,principal'
    assert t.payment_allocation_mode == 'por_cuota'
    assert t.payment_excess_mode == 'abono_ultimas'
    assert t.early_payoff_min_installments == 6
    assert PoliticaReparto.de_tenant(t) == PoliticaReparto(minimo_saldar=6)


def test_la_api_expone_la_politica(auth_client):
    data = auth_client.get(URL).json()
    assert data['payment_concept_order'] == 'late_fee,interest,principal'
    assert data['payment_allocation_mode'] == 'por_cuota'
    assert data['payment_excess_mode'] == 'abono_ultimas'
    assert data['early_payoff_min_installments'] == 6


def test_guardar_politica_por_api(auth_client, tenant):
    resp = auth_client.patch(URL, {
        'payment_concept_order': 'interest,late_fee,principal',
        'payment_allocation_mode': 'por_concepto',
        'payment_excess_mode': 'adelantar_cuotas',
        'early_payoff_min_installments': 0,
    }, format='json')
    assert resp.status_code == 200, resp.content
    t = Tenant.objects.get(pk=tenant.pk)
    assert t.payment_concept_order == 'interest,late_fee,principal'
    assert PoliticaReparto.de_tenant(t) == PoliticaReparto(
        orden=('interest', 'late_fee', 'principal'),
        modo='por_concepto', sobrante='adelantar_cuotas', minimo_saldar=0,
    )
    assert auth_client.get(URL).json()['payment_allocation_mode'] == 'por_concepto'


@pytest.mark.parametrize('campo,valor', [
    ('payment_concept_order', 'principal,principal,interest'),
    ('payment_concept_order', 'late_fee,interest'),
    ('payment_allocation_mode', 'al_azar'),
    ('payment_excess_mode', 'regalar'),
    ('early_payoff_min_installments', -1),
    ('early_payoff_min_installments', 61),
])
def test_valor_invalido_400_en_el_campo(auth_client, campo, valor):
    resp = auth_client.patch(URL, {campo: valor}, format='json')
    assert resp.status_code == 400
    assert campo in resp.json()


def test_guardar_minimo_de_cuotas_al_saldar(auth_client, tenant):
    resp = auth_client.patch(URL, {'early_payoff_min_installments': 60}, format='json')
    assert resp.status_code == 200, resp.content
    assert Tenant.objects.get(pk=tenant.pk).early_payoff_min_installments == 60
    assert auth_client.get(URL).json()['early_payoff_min_installments'] == 60


def test_la_api_ya_no_expone_el_pago_anticipado_sin_uso(auth_client, tenant):
    """`allow_early_repayment` y `early_repayment_penalty` no los lee ninguna lógica."""
    data = auth_client.get(URL).json()
    assert 'allow_early_repayment' not in data
    assert 'early_repayment_penalty' not in data

    antes = Tenant.objects.get(pk=tenant.pk).early_repayment_penalty
    resp = auth_client.patch(URL, {'early_repayment_penalty': '9.00'}, format='json')
    assert resp.status_code == 200, resp.content
    assert Tenant.objects.get(pk=tenant.pk).early_repayment_penalty == antes


def test_el_admin_de_la_financiera_no_muestra_el_pago_anticipado_sin_uso():
    from django.contrib import admin

    campos = [
        campo
        for _, opciones in admin.site._registry[Tenant].fieldsets
        for campo in opciones['fields']
    ]
    assert 'allow_early_repayment' not in campos
    assert 'early_repayment_penalty' not in campos
