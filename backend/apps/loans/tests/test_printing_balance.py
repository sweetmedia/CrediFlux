"""Balance de cuotas (WeasyPrint): carta y ticket de 80 mm, misma URL que el de ReportLab."""
import io
from decimal import Decimal

from pypdf import PdfReader

from apps.core.templatetags.printing import monto, num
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
    assert monto(active_loan.outstanding_balance) in texto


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


def _con_mora(loan):
    """Cuota 1 con mora de 300 (pendiente), cuota 2 con mora de 500 condonada por completo."""
    from django.utils import timezone
    from moneyed import Money

    from apps.loans.models import LateFeeWaiver

    cuotas = list(loan.payment_schedules.order_by('installment_number'))
    for s, mora in zip(cuotas[:2], ('300.00', '500.00'), strict=False):
        s.late_fee_amount = Money(mora, 'DOP')
        s.save()
    LateFeeWaiver.objects.create(
        loan=loan, schedule=cuotas[1], amount=Money('500.00', 'DOP'), reason='Prueba'
    )
    assert cuotas[0].due_date < timezone.localdate()
    return loan


def test_balance_ticket_para_saldar_es_el_monto_del_servicio(active_loan):
    from django.utils import timezone

    from apps.loans.services.payment_allocation import atajos, open_installments, politica_actual

    loan = _con_mora(active_loan)
    saldar = atajos(open_installments(loan, timezone.localdate()), politica_actual())['saldar']
    texto = pdf_text(_pdf(loan, 'ticket'))

    assert saldar != loan.outstanding_balance.amount
    assert monto(saldar) in texto
    linea = next(x for x in texto.splitlines() if 'saldar' in x)
    assert monto(loan.outstanding_balance) not in linea


def test_balance_mora_excluye_pagada_y_condonada(active_loan):
    loan = _con_mora(active_loan)
    ticket = pdf_text(_pdf(loan, 'ticket'))
    carta = pdf_text(_pdf(loan))

    linea = next(x for x in ticket.splitlines() if x.startswith('Mora'))
    assert monto(Decimal('300.00')) in linea  # sólo la pendiente
    assert monto(Decimal('800.00')) not in ticket
    assert 'MORA PENDIENTE' in carta.upper()
    assert '300.00' in carta


def test_balance_plazo_en_meses_y_cuotas(active_loan):
    from apps.loans.models import Loan

    Loan.objects.filter(pk=active_loan.pk).update(payment_frequency='weekly', term_months=12)
    active_loan.refresh_from_db()
    n = active_loan.payment_schedules.count()
    texto = pdf_text(_pdf(active_loan))

    assert f'12 meses · {n} cuotas' in texto
    assert 'Semanas' not in texto
