"""Comprobante de desembolso (ticket de 80 mm): monto, cuotas y primera fecha salen del préstamo."""
import io

from pypdf import PdfReader

from apps.core.templatetags.printing import cedula, monto, num
from apps.core.tests.printing_utils import pdf_text


def _pdf(loan) -> bytes:
    from apps.loans.printing.disbursement import render_disbursement

    return render_disbursement(loan)


def test_comprobante_desembolso_cifras(active_loan):
    pdf = _pdf(active_loan)
    box = PdfReader(io.BytesIO(pdf)).pages[0].mediabox
    texto = pdf_text(pdf)

    assert abs(float(box.width) - 226.8) <= 1
    assert 'COMPROBANTE DE DESEMBOLSO' in texto.upper()
    assert active_loan.customer.get_full_name() in texto
    assert active_loan.loan_number in texto
    assert cedula(active_loan.customer.id_number) in texto or active_loan.customer.id_number in texto
    assert monto(active_loan.principal_amount) in texto
    assert '6 cuotas de' in texto
    assert num(active_loan.payment_amount) in texto
    assert '01/02/2026' in texto            # primera cuota
    assert '01/01/2026' in texto            # fecha del desembolso
    assert 'Recibí conforme' in texto
    assert 'None' not in texto


def test_disbursement_ticket_endpoint(auth_client, active_loan):
    response = auth_client.get(f'/api/loans/{active_loan.id}/disbursement-ticket/')

    assert response.status_code == 200
    assert response['Content-Type'] == 'application/pdf'
    assert response['Content-Disposition'] == f'attachment; filename="desembolso_{active_loan.loan_number}.pdf"'
    assert abs(float(PdfReader(io.BytesIO(response.content)).pages[0].mediabox.width) - 226.8) <= 1


def test_disbursement_ticket_sin_desembolso_400(auth_client, active_loan):
    active_loan.disbursement_date = None
    active_loan.save()

    response = auth_client.get(f'/api/loans/{active_loan.id}/disbursement-ticket/')

    assert response.status_code == 400
    assert response.json() == {'error': 'El préstamo aún no se ha desembolsado'}


def test_comprobante_desembolso_en_carta(active_loan):
    from apps.loans.printing.disbursement import render_disbursement

    pdf = render_disbursement(active_loan, 'carta')
    box = PdfReader(io.BytesIO(pdf)).pages[0].mediabox
    texto = pdf_text(pdf)

    assert (round(float(box.width)), round(float(box.height))) == (612, 792)
    assert 'MONTO DESEMBOLSADO' in texto.upper()
    assert monto(active_loan.principal_amount) in texto
    assert active_loan.customer.get_full_name() in texto
    assert '01/02/2026' in texto
    assert 'Recibí conforme' in texto
    assert 'None' not in texto


def test_disbursement_endpoint_formato(auth_client, active_loan):
    carta = auth_client.get(f'/api/loans/{active_loan.id}/disbursement-ticket/?formato=carta')
    malo = auth_client.get(f'/api/loans/{active_loan.id}/disbursement-ticket/?formato=a4')

    assert carta.status_code == 200
    assert round(float(PdfReader(io.BytesIO(carta.content)).pages[0].mediabox.width)) == 612
    assert malo.status_code == 400
