"""Acto de intimación de pago (carta): el modelo de `contract_templates/intimacion.txt` con los datos del préstamo.

El texto se guarda tal cual lo redactó el abogado: sólo se sustituyen las variables y se parte en
párrafos con las mismas reglas que el contrato. Nada se marca como seguro (la plantilla autoescapa;
sólo ``legal_text`` pone en negrita los montos con símbolo de moneda ya escapados).
"""
import re
from decimal import Decimal
from pathlib import Path

from django.db import connection
from django.utils import timezone

from apps.core.printing.context import letterhead
from apps.core.printing.render import render_pdf
from apps.loans.printing import moneda_prestamo
from apps.loans.services.payment_allocation import atajos, open_installments, politica_actual
from apps.loans.utils_contracts import BLANK, _money_str, replace_contract_variables
from apps.tenants.currency import simbolo_moneda

from .contract import contract_blocks

TEMPLATE = 'printing/loans/intimacion.html'
MODEL_FILE = Path(__file__).resolve().parents[1] / 'contract_templates' / 'intimacion.txt'
_ITEM = re.compile(r'^(?P<label>[a-z]\))\s+(?P<text>.*)\Z', re.DOTALL)


def amount_due(loan) -> Decimal:
    """Lo que el deudor debe pagar para saldar hoy: la misma cifra («saldar») del balance y los pagos."""
    saldar = atajos(open_installments(loan, timezone.localdate()), politica_actual())['saldar']
    return saldar


def intimacion_blocks(text: str) -> list[dict]:
    """Bloques del acto: los incisos «a)», «b)» van con su letra aparte, como en el diseño."""
    blocks = []
    for block in contract_blocks(text):
        if block['kind'] == 'para' and (m := _ITEM.match(block['text'])):
            block = {'kind': 'item', 'ordinal': m['label'], 'text': m['text']}
        blocks.append(block)
    return blocks


def intimacion_context(loan, tenant=None) -> dict:
    tenant = tenant or connection.tenant
    total = _money_str(amount_due(loan), simbolo_moneda(moneda_prestamo(loan)))
    text = replace_contract_variables(
        MODEL_FILE.read_text(encoding='utf-8'), loan, tenant, overrides={
            'total_amount': total,
            # Quien firma por la empresa es su presidente, no el oficial del préstamo: va en blanco para llenarlo a mano.
            'loan_officer': BLANK,
        },
    )
    return {
        'lh': letterhead(tenant),
        'doc_type': 'Intimación de pago',
        'doc_number': loan.loan_number,
        'loan': loan,
        'customer': loan.customer,
        'blocks': intimacion_blocks(text),
        'signers': [
            {'role': 'Alguacil · firma y sello', 'name': 'Ministerial actuante', 'image': None,
             'signed_at': None, 'fingerprint': False},
            {'role': 'Nombre · cédula · fecha', 'name': 'Recibido por', 'image': None,
             'signed_at': None, 'fingerprint': False},
        ],
    }


def render_intimacion(loan, tenant=None) -> bytes:
    return render_pdf(TEMPLATE, intimacion_context(loan, tenant))
