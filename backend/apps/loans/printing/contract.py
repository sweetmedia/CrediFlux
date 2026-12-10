"""Contrato (y pagaré) en carta: el texto plano de `Contract.content` pasa a cláusulas por reglas.

`Contract.content` sigue siendo texto plano (editable por el usuario). Nada de él se marca
como seguro: la plantilla autoescapa todo y sólo el filtro ``legal_text`` pone
en negrita los montos con símbolo de moneda (``RD$ …``, ``US$ …``) sobre el texto ya escapado.
"""
import re
from pathlib import Path

from django.conf import settings
from django.db import connection

from apps.core.printing.context import letterhead
from apps.core.printing.render import render_pdf

TEMPLATE = 'printing/loans/contract.html'

_UNIDADES = r'PRIMER[OA]|SEGUND[OA]|TERCER[OA]|CUART[OA]|QUINT[OA]|SEXT[OA]|S[ÉE]PTIM[OA]|OCTAV[OA]|NOVEN[OA]'
_DECENAS = r'D[ÉE]CIM[OA]|VIG[ÉE]SIM[OA]|TRIG[ÉE]SIM[OA]'
_ORDINAL_PALABRA = (
    rf'(?:(?:{_DECENAS})(?:[ -]?(?:{_UNIDADES}))?|UND[ÉE]CIM[OA]|DUOD[ÉE]CIM[OA]|[ÚU]NIC[OA]|{_UNIDADES})'
)
# «PRIMERO:», «PRIMERO (Objeto):», «DÉCIMO PRIMERA:» o «12.» al inicio del párrafo.
_CLAUSULA = re.compile(
    rf'^(?P<ordinal>{_ORDINAL_PALABRA}(?:\s*\([^()\n]{{1,80}}\))?:|\d{{1,3}}\.)(?=\s)\s*(?P<text>.*)\Z',
    re.DOTALL,
)
_PARRAFOS = re.compile(r'\n[ \t]*\n')


def _es_titulo(parrafo: str) -> bool:
    """Una sola línea cuyas letras están todas en mayúsculas."""
    letras = [c for c in parrafo if c.isalpha()]
    return '\n' not in parrafo and bool(letras) and all(c.isupper() for c in letras)


def contract_blocks(content: str) -> list[dict]:
    """Parte el texto en bloques ``heading`` / ``clause`` / ``para`` (texto sin escapar)."""
    blocks = []
    for crudo in _PARRAFOS.split((content or '').replace('\r\n', '\n')):
        parrafo = crudo.strip()
        if not parrafo:
            continue
        # La cláusula va antes que el título: «SEGUNDO: EL DEUDOR PAGA.» sigue siendo cláusula.
        if m := _CLAUSULA.match(parrafo):
            blocks.append({'kind': 'clause', 'ordinal': m['ordinal'], 'text': m['text'].strip()})
        elif _es_titulo(parrafo):
            blocks.append({'kind': 'heading', 'ordinal': '', 'text': parrafo})
        else:
            blocks.append({'kind': 'para', 'ordinal': '', 'text': parrafo})
    return blocks


def _signature_path(field) -> str | None:
    """Ruta local de una firma guardada bajo MEDIA_ROOT, o None (sin firma, storage remoto o ausente)."""
    if not field:
        return None
    try:
        path = Path(field.path).resolve()
    except (NotImplementedError, ValueError, AttributeError):
        return None
    if not path.is_file() or not path.is_relative_to(Path(settings.MEDIA_ROOT).resolve()):
        return None
    return str(path)


def _signer(role, name, *, image=None, signed_at=None, fingerprint=True) -> dict:
    return {
        'role': role,
        'name': name,
        'image': image,
        'signed_at': signed_at if image else None,
        'fingerprint': fingerprint and not image,
    }


def _signers(contract) -> list[dict]:
    loan = contract.loan
    officer = loan.loan_officer if loan else None
    customer_sig = _signature_path(contract.customer_signature)
    officer_sig = _signature_path(contract.officer_signature)
    signers = [
        _signer('Deudor', loan.customer.get_full_name() if loan else '',
                image=customer_sig, signed_at=contract.customer_signed_at),
        _signer('Oficial de crédito', (officer.get_full_name() if officer else '') or '',
                image=officer_sig, signed_at=contract.officer_signed_at, fingerprint=False),
    ]
    if loan:
        for g in loan.guarantors.order_by('last_name', 'first_name'):
            signers.append(_signer('Garante', f'{g.first_name} {g.last_name}'.strip()))
    return signers


def contract_context(contract, tenant=None) -> dict:
    loan = contract.loan
    blocks = contract_blocks(contract.content)
    title = ''
    if blocks and blocks[0]['kind'] == 'heading':
        title = blocks.pop(0)['text']
    own_signatures = bool(contract.template and contract.template.includes_signatures)
    signers = [] if own_signatures else _signers(contract)
    # La plantilla trae sus propias líneas «____»: sólo se añaden las firmas electrónicas
    # reales (quien firmó, con imagen guardada), nunca huecos ni huella.
    e_signers = [s for s in _signers(contract) if s['image']] if own_signatures else []
    return {
        'lh': letterhead(tenant or connection.tenant),
        'doc_type': 'Pagaré' if title.upper().startswith('PAGARÉ') else 'Contrato',
        'doc_number': contract.contract_number,
        'contract': contract,
        'loan': loan,
        'customer': loan.customer if loan else None,
        'title': title or 'Contrato de préstamo',
        'template_name': contract.template.name if contract.template else '',
        'has_content': bool((contract.content or '').strip()),
        'blocks': blocks,
        'signers': signers,
        'e_signers': e_signers,
        'signature_media': [s['image'] for s in [*signers, *e_signers] if s['image']],
    }


def render_contract(contract, tenant=None) -> bytes:
    context = contract_context(contract, tenant)
    return render_pdf(TEMPLATE, context, media_files=context['signature_media'])
