"""Compromiso de pago (ticket de 80 mm): sale de un contacto de cobranza con promesa."""
import io
from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money
from pypdf import PdfReader

from apps.core.templatetags.printing import rd
from apps.core.tests.printing_utils import pdf_text


@pytest.fixture
def contacto(active_loan, admin_user):
    from apps.loans.models import CollectionContact

    return CollectionContact.objects.create(
        loan=active_loan, customer=active_loan.customer, contact_type='home_visit',
        outcome='promise_to_pay', contacted_by=admin_user, notes='Visita',
        promise_date=date(2026, 4, 14), promise_amount=Money(Decimal('7744.44'), 'DOP'),
    )


def _pdf(contacto) -> bytes:
    from apps.loans.printing.promise import render_promise

    return render_promise(contacto)


def test_compromiso_cifras(contacto, active_loan):
    from apps.loans.printing.balance import balance_context

    pdf = _pdf(contacto)
    texto = pdf_text(pdf)
    ctx = balance_context(active_loan)

    assert abs(float(PdfReader(io.BytesIO(pdf)).pages[0].mediabox.width) - 226.8) <= 1
    assert 'COMPROMISO DE PAGO' in texto.upper()
    assert 'ME COMPROMETO A PAGAR' in texto.upper()
    assert rd(Decimal('7744.44')) in texto
    assert '14/04/2026' in texto
    assert active_loan.customer.get_full_name() in texto
    assert active_loan.loan_number in texto
    assert contacto.get_contact_type_display() in texto
    assert contacto.contacted_by.get_full_name() in texto
    assert rd(ctx['overdue_balance']) in texto
    assert rd(ctx['pending_late_fee']) in texto
    assert 'Firma del cliente' in texto
    assert 'None' not in texto


def test_promise_ticket_endpoint(auth_client, contacto):
    response = auth_client.get(f'/api/loans/collection-contacts/{contacto.id}/promise-ticket/')

    assert response.status_code == 200
    assert response['Content-Type'] == 'application/pdf'
    assert response['Content-Disposition'] == f'attachment; filename="compromiso_{contacto.loan.loan_number}.pdf"'


def test_promise_ticket_sin_promesa_400(auth_client, contacto):
    contacto.promise_date = None
    contacto.promise_amount = None
    contacto.save()

    response = auth_client.get(f'/api/loans/collection-contacts/{contacto.id}/promise-ticket/')

    assert response.status_code == 400
    assert response.json() == {'error': 'El contacto no tiene una promesa de pago'}
