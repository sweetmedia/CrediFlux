"""F3b-2 · Task 8: PDF de la simulación de la calculadora.

`POST /api/loans/calculate/pdf/` recibe el mismo cuerpo que `/calculate/` y hace el mismo
cálculo. El texto del PDF se lee sin comprimir (`pageCompression = 0`); reportlab escribe los
caracteres fuera de ASCII en octal (WinAnsi), así que las frases se comparan escapadas.
"""

from decimal import Decimal

import pytest
from reportlab import rl_config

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


@pytest.fixture
def pdf_en_claro(monkeypatch):
    monkeypatch.setattr(rl_config, 'pageCompression', 0)


def _pdf(texto: str) -> str:
    """Cómo queda `texto` dentro del contenido sin comprimir del PDF."""
    salida = []
    for c in texto:
        if ord(c) < 128:
            salida.append('\\' + c if c in '()\\' else c)
        else:
            salida.append('\\%03o' % c.encode('cp1252')[0])
    return ''.join(salida)


def _dinero(valor) -> str:
    return f'{Decimal(str(valor)):,.2f}'


def test_pdf_simulacion(pdf_en_claro, auth_client):
    calculo = auth_client.post('/api/loans/calculate/', CUERPO, format='json')
    assert calculo.status_code == 200, calculo.content
    ultima = calculo.json()['schedule'][-1]

    response = auth_client.post(URL, CUERPO, format='json')

    assert response.status_code == 200, response.content
    assert response['Content-Type'] == 'application/pdf'
    assert response['Content-Disposition'] == 'attachment; filename="simulacion-100000.00-2027-01-05.pdf"'
    texto = response.content.decode('latin-1')
    assert texto.startswith('%PDF')
    assert _pdf('Simulación de préstamo') in texto
    assert _pdf('Simulación: no es una oferta ni un contrato.') in texto
    assert 'RD$ 100,000.00' in texto
    assert _pdf('Francés') in texto
    assert _pdf('3.5 % mensual') in texto
    assert 'TOTAL A PAGAR' in texto  # las etiquetas de los KPI van en mayúsculas
    assert f"RD$ {_dinero(calculo.json()['total_loan'])}" in texto
    # La tabla está completa: la cuota 30 con su fecha, capital, interés, cuota y saldo.
    assert ultima['installment_number'] == 30
    a, m, d = ultima['due_date'].split('-')
    assert f'{d}/{m}/{a}' in texto
    for campo in ('principal', 'interest', 'payment'):
        assert _dinero(ultima[campo]) in texto
    assert '(30)' in texto


def test_pdf_mismo_calculo_que_calculate(pdf_en_claro, auth_client):
    """Gastos financiados: el total a pagar del PDF es el de /calculate/ (mismo cálculo)."""
    cuerpo = {**CUERPO, 'legal_fees_condition': 'financed', 'amortization_method': 'saldo_insoluto', 'term': 12}
    calculo = auth_client.post('/api/loans/calculate/', cuerpo, format='json').json()
    texto = auth_client.post(URL, cuerpo, format='json').content.decode('latin-1')
    assert f"RD$ {_dinero(calculo['total_loan'])}" in texto
    assert f"RD$ {_dinero(calculo['total_disbursed'])}" in texto
    assert 'Saldo insoluto' in texto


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
