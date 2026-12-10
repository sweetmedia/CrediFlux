"""Cierre de caja: carta (resumen, arqueo y egresos) y ticket de 80 mm."""
from decimal import Decimal

from django.db import connection
from django.db.models import Sum
from django.utils import timezone

from apps.core.printing.context import letterhead
from apps.core.printing.render import render_pdf
from apps.core.templatetags.printing import monto_texto
from apps.tenants.currency import simbolo_moneda

from .models import CashMovement

TEMPLATES = {
    'carta': 'printing/cashbox/session_close.html',
    'ticket': 'printing/cashbox/session_close_ticket.html',
}
ZERO = Decimal('0.00')
CLOSED_STATUSES = ('closed', 'reconciled')
CATEGORY_LABELS = dict(CashMovement._meta.get_field('category').choices)

# (campo de DenominationCount, etiqueta de la carta, valor en RD$), de mayor a menor. Son billetes y
# monedas dominicanos: sólo se imprimen en una sesión en pesos (DOP).
DENOMINATIONS = (
    ('bills_2000', '2,000', 2000),
    ('bills_1000', '1,000', 1000),
    ('bills_500', '500', 500),
    ('bills_200', '200', 200),
    ('bills_100', '100', 100),
    ('bills_50', '50', 50),
    ('coins_25', '25 (moneda)', 25),
    ('coins_10', '10 (moneda)', 10),
    ('coins_5', '5 (moneda)', 5),
    ('coins_1', '1 (moneda)', 1),
)
TICKET_DENOMINATIONS_PER_LINE = 3
MONEDA_ARQUEO = 'DOP'


def _amount(value) -> Decimal:
    return Decimal(str(getattr(value, 'amount', value) or 0))


def session_summary_data(session) -> dict:
    """Resumen de la sesión con las mismas claves de ``GET /api/cashbox/sessions/{id}/summary/``.

    Los montos son ``Decimal`` (la vista los pasa a ``float`` para el JSON; el PDF los imprime tal cual).
    """
    movements = session.movements.all()
    # Totales y categorías en la moneda de la sesión; el resto va en `otras_monedas`.
    en_su_moneda = movements.filter(amount_currency=session.moneda)
    inflows_by_cat = list(en_su_moneda.filter(movement_type='inflow').values('category').annotate(total=Sum('amount')))
    outflows_by_cat = list(en_su_moneda.filter(movement_type='outflow').values('category').annotate(total=Sum('amount')))
    total_inflows = sum((i['total'] or 0 for i in inflows_by_cat), Decimal('0'))
    total_outflows = sum((o['total'] or 0 for o in outflows_by_cat), Decimal('0'))
    opening = _amount(session.opening_balance)
    return {
        'session_id': str(session.id),
        'register': session.register.name,
        'status': session.status,
        'currency': session.moneda,
        'opened_at': session.opened_at,
        'closed_at': session.closed_at,
        'opening_balance': opening,
        'total_inflows': total_inflows,
        'total_outflows': total_outflows,
        'expected_balance': opening + total_inflows - total_outflows,
        'closing_balance': _amount(session.closing_balance) if session.closing_balance else None,
        'difference': _amount(session.difference) if session.difference else None,
        'inflows_by_category': inflows_by_cat,
        'outflows_by_category': outflows_by_cat,
        'otras_monedas': session.otras_monedas,
        'movement_count': movements.count(),
    }


def _name(user) -> str:
    if not user:
        return ''
    return user.get_full_name() or user.email


def _ticket_denomination_lines(rows) -> list[str]:
    cells = [f'{r["value"]}x{r["count"]}' for r in rows if r['count']]
    step = TICKET_DENOMINATIONS_PER_LINE
    return ['  '.join(cells[i:i + step]) for i in range(0, len(cells), step)]


def close_context(session) -> dict:
    summary = session_summary_data(session)
    counted = summary['closing_balance'] or ZERO
    # Documento de auditoría: lo que el cierre guardó; el recálculo sólo si la sesión no lo trae.
    expected = _amount(session.expected_balance) if session.expected_balance is not None else summary['expected_balance']
    difference = _amount(session.difference) if session.difference is not None else counted - expected
    opened = timezone.localtime(session.opened_at)
    closed = timezone.localtime(session.closed_at) if session.closed_at else None

    moneda = summary['currency']
    # Sólo los movimientos en la moneda de la sesión: los de otra moneda van únicamente en «Otras monedas en caja».
    movements = [
        m for m in session.movements.select_related('recorded_by').order_by('created_at')
        if m.amount.currency.code == moneda
    ]
    inflows = [m for m in movements if m.movement_type == 'inflow']
    outflows = [m for m in movements if m.movement_type == 'outflow']
    by_category = {
        'inflow': sorted(summary['inflows_by_category'], key=lambda c: c['category']),
        'outflow': sorted(summary['outflows_by_category'], key=lambda c: c['category']),
    }

    def categories(kind):
        return [
            {'label': CATEGORY_LABELS.get(c['category'], c['category']), 'total': _amount(c['total'])}
            for c in by_category[kind]
        ]

    count = session.denomination_counts.filter(count_type='closing').order_by('-id').first()
    arqueo_no_aplica = bool(count) and moneda != MONEDA_ARQUEO
    denominations = []
    if count and not arqueo_no_aplica:
        denominations = [
            {'label': label, 'value': value, 'count': getattr(count, field), 'amount': Decimal(getattr(count, field) * value)}
            for field, label, value in DENOMINATIONS
        ]
    return {
        'lh': letterhead(connection.tenant),
        'doc_type': 'Cierre de caja',
        'doc_number': f'{session.register.code}-{opened:%y%m%d}',
        'session': session,
        'moneda': moneda,
        'simbolo': simbolo_moneda(moneda),
        # Neto de cada otra moneda en caja, como en la pantalla («−€ 30.00 · US$ 70.00»); no entra en el cuadre.
        'otras_monedas': ' · '.join(monto_texto(Decimal(v), m) for m, v in summary['otras_monedas'].items()),
        'register_name': session.register.name,
        'cashier_name': _name(session.cashier),
        'supervisor_name': _name(session.closed_by),
        'opened_at': opened,
        'closed_at': closed,
        'opening_balance': summary['opening_balance'],
        'total_inflows': summary['total_inflows'],
        'total_outflows': summary['total_outflows'],
        'expected_balance': expected,
        'counted_balance': counted,
        'difference': difference,
        'cuadra': difference == 0,
        'inflow_count': len(inflows),
        'outflow_count': len(outflows),
        'movement_count': len(movements),
        'inflow_categories': categories('inflow'),
        'outflow_categories': categories('outflow'),
        'outflow_rows': [
            {
                'time': timezone.localtime(m.created_at),
                'description': m.description,
                'category': CATEGORY_LABELS.get(m.category, m.category),
                'recorded_by': _name(m.recorded_by),
                'amount': _amount(m.amount),
            }
            for m in outflows
        ],
        'denominations': denominations,
        'denominations_total': Decimal(count.total) if count and not arqueo_no_aplica else ZERO,
        'arqueo_no_aplica': arqueo_no_aplica,
        'denomination_lines': _ticket_denomination_lines(denominations),
        'closing_notes': session.closing_notes,
    }


def render_session_close(session, formato: str = 'carta') -> bytes:
    if formato not in TEMPLATES:
        raise ValueError(f'Formato de cierre de caja no válido: {formato!r}')
    return render_pdf(TEMPLATES[formato], close_context(session))
