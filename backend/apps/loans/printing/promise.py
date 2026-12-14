"""Compromiso de pago (ticket de 80 mm o carta) de un contacto de cobranza con promesa (monto y fecha)."""
from django.db import connection
from django.utils import timezone

from apps.core.printing.context import letterhead
from apps.core.printing.render import render_pdf
from apps.loans.printing.balance import balance_context

TEMPLATES = {
    'ticket': 'printing/loans/promise_ticket.html',
    'carta': 'printing/loans/promise_letter.html',
}


def promise_context(contact) -> dict:
    loan = contact.loan
    balance = balance_context(loan)
    return {
        'lh': letterhead(connection.tenant),
        'doc_type': 'Compromiso de pago',
        'doc_number': loan.loan_number,
        'contact': contact,
        'contact_type': contact.get_contact_type_display(),
        'contact_date': timezone.localtime(contact.contact_date),
        'collector_name': contact.contacted_by.get_full_name() if contact.contacted_by else '',
        'customer_name': contact.customer.get_full_name(),
        'customer_id_number': contact.customer.id_number or '',
        'loan': loan,
        'moneda': balance['moneda'],
        'overdue_balance': balance['overdue_balance'],
        'pending_late_fee': balance['pending_late_fee'],
        'promise_amount': contact.promise_amount,
        'promise_date': contact.promise_date,
    }


def render_promise(contact, formato: str = 'ticket') -> bytes:
    if formato not in TEMPLATES:
        raise ValueError(f'Formato de compromiso no válido: {formato!r}')
    return render_pdf(TEMPLATES[formato], promise_context(contact))
