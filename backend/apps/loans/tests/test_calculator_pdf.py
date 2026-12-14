"""PDF de la simulación de la calculadora (WeasyPrint, carta).

`POST /api/loans/calculate/pdf/` recibe el mismo cuerpo que `/calculate/` y hace el mismo
cálculo. El texto del PDF se extrae con pypdf.
"""

from decimal import Decimal

import pytest

from apps.core.tests.printing_utils import pdf_fonts, pdf_text

URL = '/api/loans/calculate/pdf/'
CUERPO = {
    'principal_amount': '100000.00',
    'interest_rate': '3.5',
    'term': 30,
    'payment_frequency': 'monthly',
    'amortization_method': 'french',
    'legal_fees': '3000.00',
    'legal_fees_condition': 'deducted',
    'start_date': '2027-01-05',
}


def _dinero(valor) -> str:
    return f'{Decimal(str(valor)):,.2f}'


def test_pdf_simulacion(auth_client):
    calculo = auth_client.post('/api/loans/calculate/', CUERPO, format='json')
    assert calculo.status_code == 200, calculo.content
    ultima = calculo.json()['schedule'][-1]

    response = auth_client.post(URL, CUERPO, format='json')

    assert response.status_code == 200, response.content
    assert response['Content-Type'] == 'application/pdf'
    assert response['Content-Disposition'] == 'attachment; filename="simulacion-100000.00-2027-01-05.pdf"'
    assert response.content.startswith(b'%PDF')
    texto = pdf_text(response.content)
    assert 'SIMULACIÓN DE PRÉSTAMO' in texto.upper()
    assert 'Simulación: no es una oferta ni un contrato.' in texto
    assert 'RD$ 100,000.00' in texto
    assert 'Francés' in texto
    assert '3.5 % mensual' in texto
    assert 'TOTAL A PAGAR' in texto.upper()
    assert f"RD$ {_dinero(calculo.json()['total_loan'])}" in texto
    assert 'gastos deducidos' in texto
    # La tabla está completa: la cuota 30 con su fecha, capital, interés, cuota y saldo.
    assert ultima['installment_number'] == 30
    a, m, d = ultima['due_date'].split('-')
    assert f'{d}/{m}/{a}' in texto
    for campo in ('principal', 'interest', 'payment'):
        assert _dinero(ultima[campo]) in texto
    assert 'SALDO CAPITAL' in texto.upper()
    assert 'Totales' in texto


def test_pdf_simulacion_usa_las_fuentes_del_diseno(auth_client):
    fuentes = pdf_fonts(auth_client.post(URL, CUERPO, format='json').content)
    assert any('Whyte' in f for f in fuentes), fuentes


def test_pdf_cuota_variable_dice_primera_cuota(auth_client):
    cuerpo = {**CUERPO, 'amortization_method': 'german', 'term': 6}
    calculo = auth_client.post('/api/loans/calculate/', cuerpo, format='json').json()
    texto = pdf_text(auth_client.post(URL, cuerpo, format='json').content)
    assert 'PRIMERA CUOTA' in texto.upper()
    assert f"baja hasta RD$ {_dinero(calculo['schedule'][-1]['payment'])}" in texto
    assert 'Alemán' in texto


def test_pdf_mismo_calculo_que_calculate(auth_client):
    """Gastos financiados: el total a pagar del PDF es el de /calculate/ (mismo cálculo)."""
    cuerpo = {**CUERPO, 'legal_fees_condition': 'financed', 'amortization_method': 'saldo_insoluto', 'term': 12}
    calculo = auth_client.post('/api/loans/calculate/', cuerpo, format='json').json()
    texto = pdf_text(auth_client.post(URL, cuerpo, format='json').content)
    assert f"RD$ {_dinero(calculo['total_loan'])}" in texto
    assert f"RD$ {_dinero(calculo['total_disbursed'])}" in texto
    assert 'Saldo insoluto' in texto
    assert 'gastos financiados' in texto


def test_pdf_sin_gastos_legales(auth_client):
    texto = pdf_text(auth_client.post(URL, {**CUERPO, 'legal_fees': '0'}, format='json').content)
    assert 'Sin gastos legales' in texto


def test_pdf_valida_igual_que_calculate(auth_client):
    response = auth_client.post(URL, {**CUERPO, 'principal_amount': '0'}, format='json')
    assert response.status_code == 400
    assert 'principal_amount' in response.json()


def test_pdf_requiere_permiso(api_client, user_factory, tenant_schema):
    from apps.users.models import Role

    Role.objects.create(tenant=tenant_schema, key='sin-calculadora', name='Sin calculadora', permissions=['loans.view'])
    api_client.force_authenticate(user=user_factory(role='sin-calculadora'))

    assert api_client.post(URL, CUERPO, format='json').status_code == 403


def test_pdf_requiere_sesion(api_client):
    assert api_client.post(URL, CUERPO, format='json').status_code in (401, 403)


@pytest.mark.parametrize('url', ['/api/loans/calculate/', URL])
@pytest.mark.parametrize('cambios,campo,mensaje', [
    ({'legal_fees': '-1.00'}, 'legal_fees', 'Los gastos no pueden ser negativos.'),
    (
        {'legal_fees': '100000.00', 'legal_fees_condition': 'deducted'},
        'legal_fees',
        'Los gastos deducidos no pueden ser iguales o mayores que el monto.',
    ),
    (
        {'legal_fees': '150000.00', 'legal_fees_condition': 'deducted'},
        'legal_fees',
        'Los gastos deducidos no pueden ser iguales o mayores que el monto.',
    ),
])
def test_gastos_invalidos_400_en_el_campo(auth_client, url, cambios, campo, mensaje):
    response = auth_client.post(url, {**CUERPO, **cambios}, format='json')
    assert response.status_code == 400, response.content
    assert response.json()[campo] == [mensaje]


def test_gastos_financiados_mayores_que_el_monto_se_aceptan(auth_client):
    cuerpo = {**CUERPO, 'legal_fees': '150000.00', 'legal_fees_condition': 'financed'}
    assert auth_client.post('/api/loans/calculate/', cuerpo, format='json').status_code == 200
