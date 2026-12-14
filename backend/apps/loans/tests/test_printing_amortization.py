"""Tabla de amortización (WeasyPrint): carta, se entrega al desembolsar."""
import re
from decimal import Decimal

from apps.core.templatetags.printing import monto, num
from apps.core.tests.printing_utils import pdf_text


def _pdf(loan) -> bytes:
    from apps.loans.printing.amortization import render_amortization

    return render_amortization(loan)


def test_amortizacion_una_fila_por_cuota(active_loan):
    texto = pdf_text(_pdf(active_loan))
    filas = active_loan.payment_schedules.count()

    assert filas == 6
    for s in active_loan.payment_schedules.all():
        assert num(s.total_amount) in texto
        assert s.due_date.strftime('%d/%m/%Y') in texto
    assert 'SALDO CAPITAL' in texto.upper()
    assert len(re.findall(r'\d{2}/\d{2}/\d{4}', texto)) >= filas
    assert active_loan.loan_number in texto
    assert active_loan.customer.get_full_name() in texto
    assert 'Totales' in texto
    assert 'TABLA DE PAGOS' in texto.upper()


def test_amortizacion_totales_son_la_suma_de_las_cuotas(active_loan):
    texto = pdf_text(_pdf(active_loan))
    cuotas = list(active_loan.payment_schedules.all())
    total = sum((c.total_amount.amount for c in cuotas), Decimal('0'))
    capital = sum((c.principal_amount.amount for c in cuotas), Decimal('0'))
    interes = sum((c.interest_amount.amount for c in cuotas), Decimal('0'))

    assert f'{total:,.2f}' in texto
    assert f'{capital:,.2f}' in texto
    assert f'{interes:,.2f}' in texto
    assert monto(active_loan.principal_amount) in texto


def test_amortizacion_pdf_adjunto_por_defecto(auth_client, active_loan):
    response = auth_client.get(f'/api/loans/{active_loan.id}/amortization-pdf/')

    assert response.status_code == 200
    assert response['Content-Type'] == 'application/pdf'
    assert response['Content-Disposition'] == f'attachment; filename="amortizacion_{active_loan.loan_number}.pdf"'
    assert response.content.startswith(b'%PDF')


def test_amortizacion_pdf_inline(auth_client, active_loan):
    response = auth_client.get(f'/api/loans/{active_loan.id}/amortization-pdf/?inline=1')

    assert response.status_code == 200
    assert response['Content-Disposition'] == f'inline; filename="amortizacion_{active_loan.loan_number}.pdf"'


def test_amortizacion_sin_permiso_403(api_client, user_factory, active_loan, tenant_schema):
    from tests.authz_helpers import cambiar_rol

    cambiar_rol(tenant_schema, 'viewer', quitar=('loans.view',))
    api_client.force_authenticate(user=user_factory(role='viewer'))

    response = api_client.get(f'/api/loans/{active_loan.id}/amortization-pdf/')

    assert response.status_code == 403
    assert response.json()['required_permission'] == 'loans.view'


def test_amortizacion_en_ticket(auth_client, active_loan):
    import io

    from pypdf import PdfReader

    from apps.loans.printing.amortization import render_amortization

    pdf = render_amortization(active_loan, 'ticket')
    texto = pdf_text(pdf)

    assert abs(float(PdfReader(io.BytesIO(pdf)).pages[0].mediabox.width) - 226.8) <= 1
    assert len(PdfReader(io.BytesIO(pdf)).pages) == 1
    for s in active_loan.payment_schedules.all():
        assert num(s.total_amount) in texto
        assert s.due_date.strftime('%d/%m/%Y') in texto
    assert 'Total a pagar' in texto
    assert 'None' not in texto

    por_ruta = auth_client.get(f'/api/loans/{active_loan.id}/amortization-pdf/?formato=ticket')
    assert por_ruta.status_code == 200
    assert abs(float(PdfReader(io.BytesIO(por_ruta.content)).pages[0].mediabox.width) - 226.8) <= 1
    assert auth_client.get(f'/api/loans/{active_loan.id}/amortization-pdf/?formato=a4').status_code == 400
