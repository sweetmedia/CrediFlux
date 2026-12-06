"""Balance de cuotas (WeasyPrint): carta y ticket de 80 mm, misma URL que el de ReportLab."""
import io

from pypdf import PdfReader

from apps.core.templatetags.printing import num, rd
from apps.core.tests.printing_utils import pdf_text


def _pdf(loan, formato='carta') -> bytes:
    from apps.loans.printing.balance import render_balance

    return render_balance(loan, formato)


def test_balance_carta_lista_cuotas(active_loan):
    texto = pdf_text(_pdf(active_loan))

    for n in range(1, 7):
        assert f'{n}/6' in texto
    assert active_loan.loan_number in texto
    assert active_loan.customer.get_full_name() in texto
    assert num(active_loan.outstanding_balance) in texto
    assert 'Balance de cuotas' in texto or 'BALANCE DE CUOTAS' in texto
    assert 'Totales' in texto
    assert 'Active' not in texto and 'Activo' in texto


def test_balance_ticket_80mm(active_loan):
    pdf = _pdf(active_loan, 'ticket')
    box = PdfReader(io.BytesIO(pdf)).pages[0].mediabox
    assert abs(float(box.width) - 226.8) <= 1
    texto = pdf_text(pdf)
    assert active_loan.loan_number in texto
    assert 'CONSULTA DE BALANCE' in texto.upper()
    assert 'PRÓXIMAS CUOTAS' in texto.upper()
    assert 'no es un recibo' in texto
    assert rd(active_loan.outstanding_balance) in texto


def test_balance_report_nombre_archivo(auth_client, active_loan):
    response = auth_client.get(f'/api/loans/{active_loan.id}/balance_report/')

    assert response.status_code == 200
    assert response['Content-Type'] == 'application/pdf'
    assert response['Content-Disposition'] == f'attachment; filename="balance_cuotas_{active_loan.loan_number}.pdf"'
    assert response.content.startswith(b'%PDF')


def test_balance_report_ticket(auth_client, active_loan):
    response = auth_client.get(f'/api/loans/{active_loan.id}/balance_report/?formato=ticket')

    assert response.status_code == 200
    box = PdfReader(io.BytesIO(response.content)).pages[0].mediabox
    assert abs(float(box.width) - 226.8) <= 1


def test_balance_formato_invalido_400(auth_client, active_loan):
    response = auth_client.get(f'/api/loans/{active_loan.id}/balance_report/?formato=foto')

    assert response.status_code == 400
