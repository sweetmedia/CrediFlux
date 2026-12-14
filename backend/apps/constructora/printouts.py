"""Impresos PDF de una venta: balance de cuotas, estado del cliente, recibo de pago y promesa de compraventa.

Dos capas:

- Datos puros (`balance_data`, `statement_data`, `receipt_data`): leen la venta, sus ítems y sus
  pagos (usan `.all()`, así que aprovechan el `prefetch_related` de `sale_queryset` /
  `payment_queryset`) y devuelven montos `Decimal` y textos ya formateados. Los pagos anulados
  no cuentan en el balance ni en el estado.
- Render (`render_balance`, `render_statement`, `render_receipt`): carta con reportlab/platypus,
  membrete del tenant, pie «Generado el … por …» y «Página n de N».

Todo texto que venga de la BD pasa por `escape` antes de llegar a `Paragraph` (el marcado del
usuario no se interpreta y reportlab no carga recursos desde él). Todo monto lleva el símbolo de
su moneda (`US$`, `RD$`), nunca el código ISO.
"""
import logging
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from io import BytesIO
from types import SimpleNamespace
from xml.sax.saxutils import escape

from django.db.models import Prefetch
from django.utils import timezone
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import inch
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas as rl_canvas
from reportlab.platypus import (
    Image,
    KeepTogether,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from .models import Commission, PlanItem, Sale, SalePayment

logger = logging.getLogger(__name__)

CENT = Decimal('0.01')
ZERO = Decimal('0')
SYMBOLS = {'USD': 'US$', 'DOP': 'RD$'}
MONTHS = ('enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre',
          'octubre', 'noviembre', 'diciembre')
MONTHS_SHORT = ('ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic')
LABELS = {
    PlanItem.Kind.SEPARACION: 'Separación',
    PlanItem.Kind.FIRMA: 'Firma',
    PlanItem.Kind.ADICIONAL: 'Pago adicional',
    PlanItem.Kind.ENTREGA: 'Entrega',
}
ID_TYPES = {
    'cedula': 'Cédula', 'rnc': 'RNC', 'nss': 'NSS', 'ncf': 'NCF', 'passport': 'Pasaporte',
    'driver_license': 'Licencia',
}
PAGADO, PARCIAL, ATRASADO = 'Pagado', 'Parcial', 'Atrasado'


# ---------------------------------------------------------------------------
# Formato
# ---------------------------------------------------------------------------


def _q(amount) -> Decimal:
    return Decimal(amount).quantize(CENT, rounding=ROUND_HALF_UP)


def symbol(currency: str) -> str:
    return SYMBOLS.get(str(currency), '')


def fmt_amount(amount) -> str:
    """`1,000.00` (sin símbolo: para columnas cuyo encabezado ya lo lleva)."""
    return f'{_q(amount):,.2f}'


def fmt_money(amount: Decimal, currency: str) -> str:
    """`US$ 1,000.00` / `RD$ 1,000.00`."""
    return f'{symbol(currency)} {fmt_amount(amount)}'.strip()


def fmt_rate(rate) -> str:
    return f'{Decimal(rate):.4f}'


def fmt_date(value: date) -> str:
    """`12 sep 2025`."""
    return f'{value.day:02d} {MONTHS_SHORT[value.month - 1]} {value.year}'


def fmt_long_date(value: date) -> str:
    """`10 de abril de 2026`."""
    return f'{value.day} de {MONTHS[value.month - 1]} de {value.year}'


def business_name(tenant) -> str:
    """Nombre comercial del tenant para impresos y avisos; si está vacío, su `name`."""
    if tenant is None:
        return ''
    return (getattr(tenant, 'business_name', '') or '').strip() or (getattr(tenant, 'name', '') or '').strip()


def _pct(value) -> str:
    text = f'{Decimal(value):.2f}'.rstrip('0').rstrip('.')
    return text or '0'


# ---------------------------------------------------------------------------
# Datos
# ---------------------------------------------------------------------------


def sale_queryset():
    """Venta con todo lo que leen los impresos, en un número fijo de consultas."""
    return Sale.objects.select_related(
        'customer', 'co_buyer', 'unit__building__project', 'unit__unit_type',
    ).prefetch_related(
        'items',
        Prefetch('payments', queryset=SalePayment.objects.select_related('bank_account')),
        'payments__allocations',
    )


def payment_queryset():
    """Pago con su venta, su reparto y los demás pagos de la venta (para lo pendiente)."""
    return SalePayment.objects.select_related(
        'sale__customer', 'sale__unit__building__project', 'sale__unit__unit_type',
        'bank_account', 'voided_by', 'created_by',
    ).prefetch_related('allocations', 'sale__items', 'sale__payments')


def item_label(item, total_cuotas: int, n: int) -> str:
    """`Separación`, `Firma`, `Pago adicional`, `Cuota 3 / 40`, `Entrega`."""
    if item.kind == PlanItem.Kind.CUOTA:
        return f'Cuota {n} / {total_cuotas}'
    return LABELS.get(item.kind, str(item.kind))


def ordered_items(sale) -> list:
    """Ítems cobrables por `(due_date, order)` y la `entrega` al final."""
    items = list(sale.items.all())
    chargeable = sorted((i for i in items if i.kind != PlanItem.Kind.ENTREGA), key=lambda i: (i.due_date, i.order))
    delivery = sorted((i for i in items if i.kind == PlanItem.Kind.ENTREGA), key=lambda i: i.order)
    return chargeable + delivery


def _labels(items) -> dict:
    """Etiqueta de cada ítem; las cuotas se numeran por su posición en `items`."""
    total = sum(1 for i in items if i.kind == PlanItem.Kind.CUOTA)
    labels, n = {}, 0
    for item in items:
        if item.kind == PlanItem.Kind.CUOTA:
            n += 1
        labels[item.pk] = item_label(item, total, n)
    return labels


def plan_labels(sale) -> dict:
    """`{id del ítem: etiqueta}` de todo el plan de la venta («Cuota 7 / 40», «Firma», …)."""
    return _labels(ordered_items(sale))


def _live_payments(sale) -> list:
    """Pagos no anulados, por fecha y número."""
    return sorted(
        (p for p in sale.payments.all() if p.status != SalePayment.Status.ANULADO),
        key=lambda p: (p.date, p.number),
    )


def _allocations(payment) -> list:
    return sorted(payment.allocations.all(), key=lambda a: a.position)


def _pending(item) -> Decimal:
    return item.amount.amount - item.paid_amount.amount


def _status(item, today) -> str:
    if _pending(item) <= 0:
        return PAGADO
    if item.due_date < today:
        return ATRASADO
    if item.paid_amount.amount > 0:
        return PARCIAL
    return ''


def _closed_flags(sale) -> dict:
    return {
        'cancelled': sale.status == Sale.Status.CANCELADA,
        'delivered': sale.status == Sale.Status.ENTREGADA,
    }


def balance_data(sale, *, today: date) -> dict:
    """Plan del inicial fila por fila, con los recibos aplicados y lo que falta después de cada fila.

    En una venta cancelada nada está atrasado ni hay próximo vencimiento.
    """
    flags = _closed_flags(sale)
    items = ordered_items(sale)
    labels = _labels(items)
    receipts = {}
    for payment in _live_payments(sale):
        for allocation in _allocations(payment):
            numbers = receipts.setdefault(allocation.item_id, [])
            if payment.number not in numbers:
                numbers.append(payment.number)

    remaining = sale.initial_amount.amount
    rows = []
    paid = pending = overdue_amount = ZERO
    overdue_count = 0
    next_due = None
    for item in items:
        row = {
            'kind': item.kind,
            'due_date': item.due_date,
            'label': labels[item.pk],
            'amount': item.amount.amount,
            'receipts': receipts.get(item.pk, []),
        }
        if item.kind == PlanItem.Kind.ENTREGA:
            row.update(remaining=None, status=None)
        else:
            remaining -= item.amount.amount
            item_pending = _pending(item)
            status = _status(item, today)
            if flags['cancelled'] and status == ATRASADO:
                status = PARCIAL if item.paid_amount.amount > 0 else ''
            row.update(remaining=remaining, status=status, pending=item_pending)
            paid += item.paid_amount.amount
            pending += item_pending
            if status == ATRASADO:
                overdue_count += 1
                overdue_amount += item_pending
            elif item_pending > 0 and next_due is None and not flags['cancelled']:
                next_due = {'label': row['label'], 'due_date': item.due_date, 'amount': item_pending}
        rows.append(row)

    initial = sale.initial_amount.amount
    paid_pct = (paid * 100 / initial).quantize(Decimal('0.1'), rounding=ROUND_HALF_UP) if initial else ZERO
    return {
        'summary': {
            'paid': paid,
            'paid_pct': paid_pct,
            'pending': pending,
            'overdue_amount': overdue_amount,
            'overdue_count': overdue_count,
            'next': next_due,
        },
        'rows': rows,
        **flags,
    }


def _method(payment) -> str:
    return payment.get_method_display()


def statement_data(sale, *, today: date) -> dict:
    """Pagos no anulados con lo aplicado y el saldo de la venta tras cada uno; próximos vencimientos.

    Cancelada: sin vencimientos atrasados. Entregada: el saldo a la entrega no se suma como deuda
    (`total_balance` = lo que falta del inicial).
    """
    flags = _closed_flags(sale)
    items = ordered_items(sale)
    labels = _labels(items)
    price = sale.agreed_price.amount
    applied_total = ZERO
    rows = []
    for payment in _live_payments(sale):
        applied = payment.converted_amount.amount
        applied_total += applied
        method = _method(payment)
        if payment.bank_account_id:
            method = f'{method} · {payment.bank_account.bank_name}'
        same_currency = str(payment.amount.currency) == sale.currency
        rows.append({
            'date': payment.date,
            'number': payment.number,
            'concept': ' + '.join(labels.get(a.item_id, '') for a in _allocations(payment)),
            'method': method,
            'received': fmt_money(payment.amount.amount, str(payment.amount.currency)),
            'rate': '—' if same_currency else fmt_rate(payment.rate),
            'applied': applied,
            'balance': price - applied_total,
            'unconfirmed': payment.destination == SalePayment.Destination.BANCO and not payment.deposit_confirmed,
        })

    chargeable = [i for i in items if i.kind != PlanItem.Kind.ENTREGA]
    paid = sum((i.paid_amount.amount for i in chargeable), ZERO)
    pending = sum((_pending(i) for i in chargeable), ZERO)
    upcoming = [
        {
            'label': labels[i.pk], 'due_date': i.due_date, 'amount': _pending(i),
            'overdue': i.due_date < today and not flags['cancelled'],
        }
        for i in chargeable if _pending(i) > 0
    ][:3]
    return {
        'rows': rows,
        'totals': {'applied': applied_total, 'balance': price - applied_total},
        'upcoming': upcoming,
        'summary': {
            'price': price,
            'paid': paid,
            'payments_count': len(rows),
            'pending': pending,
            'total_balance': pending if flags['delivered'] else pending + sale.delivery_balance.amount,
        },
        **flags,
    }


def _rate_line(payment, sale_currency: str):
    if str(payment.amount.currency) == sale_currency:
        return None
    if payment.rate_source == SalePayment.RateSource.BCRD and not payment.rate_edited:
        # La tasa usada es la última publicada en o antes de la fecha del pago.
        return f'Tasa BCRD vigente al {payment.date:%d/%m/%Y}: {fmt_rate(payment.rate)}'
    return f'Tasa aplicada: {fmt_rate(payment.rate)}'


CREDIT_LINE = 'Tasa: Divisa (divisa.do)'


def _credit_line(payment, sale_currency: str):
    """El crédito de la tasa, sólo si hubo conversión y la tasa vino de Divisa (`rates.credit_visible`)."""
    if _rate_line(payment, sale_currency) is None or payment.rate_source == SalePayment.RateSource.NONE:
        return None
    from .rates import credit_visible

    return CREDIT_LINE if credit_visible(payment.rate_source, payment.rate_edited) else None


def _destination(payment) -> str:
    if payment.destination == SalePayment.Destination.CAJA:
        return 'Caja'
    account = payment.bank_account
    if account is None:
        return 'Banco'
    text = f'{account.bank_name} · {account.name}'
    return f'{text} (…{account.number_last4})' if account.number_last4 else text


def receipt_data(payment) -> dict:
    """Recibo de un pago (también anulado: `voided` y `void_reason`)."""
    sale = payment.sale
    labels = _labels(ordered_items(sale))
    voided = payment.status == SalePayment.Status.ANULADO
    pending_after = None
    if not voided:
        key = (payment.date, payment.number)
        applied_until = sum(
            (p.converted_amount.amount for p in _live_payments(sale) if (p.date, p.number) <= key), ZERO,
        )
        pending_after = sale.initial_amount.amount - applied_until
    return {
        'received': fmt_money(payment.amount.amount, str(payment.amount.currency)),
        'method': _method(payment),
        'destination': _destination(payment),
        'reference': payment.reference,
        'rate_line': _rate_line(payment, sale.currency),
        'credit_line': _credit_line(payment, sale.currency),
        'applied': payment.converted_amount.amount,
        'allocations': [
            {'label': labels.get(a.item_id, ''), 'amount': a.amount.amount} for a in _allocations(payment)
        ],
        'pending_after': pending_after,
        'voided': voided,
        'void_reason': payment.void_reason,
    }


def commission_number(commission) -> str:
    """Número del comprobante: una comisión por venta, así que sale del número de la venta."""
    return f'COM-{commission.sale.number}'


def commission_receipt_data(commission) -> dict:
    """Comprobante del pago de una comisión (sólo de una pagada)."""
    cur = str(commission.amount.currency)
    account = commission.bank_account
    if commission.paid_destination == Commission.Destination.CAJA:
        destination = 'Caja'
    elif account is None:
        destination = 'Banco'
    else:
        destination = f'{account.bank_name} · {account.name}'
        if account.number_last4:
            destination += f' (…{account.number_last4})'
    if commission.kind == 'porcentaje':
        rule = f'{_pct(commission.value)} % de {fmt_money(commission.base.amount, cur)}'
    else:
        rule = f'Monto fijo de {fmt_money(commission.value, cur)}'
    if commission.amount_edited:
        rule += ' (monto ajustado)'
    profile = commission.seller
    seller_lines, seller_account = [], ''
    if profile.id_number:
        seller_lines.append(f'{ID_TYPES.get(profile.id_type, "Documento")} {profile.id_number}')
    if profile.phone:
        seller_lines.append(f'Tel. {profile.phone}')
    if profile.address:
        seller_lines.append(profile.address)
    if profile.bank_account_number:
        kind = f' · {profile.get_bank_account_type_display()}' if profile.bank_account_type else ''
        seller_account = f'{profile.bank_name}{kind} · {profile.bank_account_number}'
    email = profile.email or (profile.user.email if profile.user_id else '')
    if email:
        seller_lines.append(email)
    return {
        'seller_lines': seller_lines,
        'seller_account': seller_account,
        'number': commission_number(commission),
        'paid': fmt_money(commission.amount.amount, cur),
        'destination': destination,
        'reference': commission.paid_reference,
        'rule': rule,
    }


# ---------------------------------------------------------------------------
# Render: estilos y piezas comunes
# ---------------------------------------------------------------------------

INK = colors.HexColor('#163300')
INK_2 = colors.HexColor('#4a5a3d')
INK_3 = colors.HexColor('#5c6d4d')
RULE = colors.HexColor('#dce0d9')
RULE_2 = colors.HexColor('#eef0ec')
LATE_BG = colors.HexColor('#fff4eb')
LATE = colors.HexColor('#a64600')
PAID = colors.HexColor('#2d5a10')
VOID = colors.HexColor('#b42318')

PAGE_W, PAGE_H = letter
MARGIN_X = 0.7 * inch
CONTENT_W = PAGE_W - 2 * MARGIN_X

_BASE = ParagraphStyle('cf-base', fontName='Helvetica', fontSize=9, leading=12, textColor=INK)
S = {
    'base': _BASE,
    'muted': ParagraphStyle('cf-muted', parent=_BASE, fontSize=8, leading=11, textColor=INK_2),
    'note': ParagraphStyle('cf-note', parent=_BASE, fontSize=7.5, leading=10, textColor=INK_3),
    'eb': ParagraphStyle('cf-eb', parent=_BASE, fontName='Helvetica-Bold', fontSize=6.5, leading=9,
                         textColor=INK_3),
    'brand': ParagraphStyle('cf-brand', parent=_BASE, fontName='Helvetica-Bold', fontSize=11.5, leading=14),
    'sub': ParagraphStyle('cf-sub', parent=_BASE, fontSize=7.5, leading=10, textColor=INK_3),
    'doc': ParagraphStyle('cf-doc', parent=_BASE, fontName='Helvetica-Bold', fontSize=14, leading=17,
                          alignment=TA_RIGHT),
    'docnum': ParagraphStyle('cf-docnum', parent=_BASE, fontName='Courier', fontSize=9, leading=12,
                             alignment=TA_RIGHT),
    'docdate': ParagraphStyle('cf-docdate', parent=_BASE, fontSize=8, leading=11, textColor=INK_3,
                              alignment=TA_RIGHT),
    'name': ParagraphStyle('cf-name', parent=_BASE, fontName='Helvetica-Bold', fontSize=11, leading=14),
    'amt': ParagraphStyle('cf-amt', parent=_BASE, fontName='Helvetica-Bold', fontSize=11, leading=14),
    'big': ParagraphStyle('cf-big', parent=_BASE, fontName='Helvetica-Bold', fontSize=20, leading=24),
    'cell': ParagraphStyle('cf-cell', parent=_BASE, fontSize=8, leading=10),
    'mono': ParagraphStyle('cf-mono', parent=_BASE, fontSize=11, leading=11, textColor=colors.white,
                           fontName='Helvetica-Bold', alignment=TA_CENTER),
    'void': ParagraphStyle('cf-void', parent=_BASE, fontName='Helvetica-Bold', fontSize=26, leading=30,
                           textColor=VOID, alignment=TA_CENTER),
    'voidnote': ParagraphStyle('cf-voidnote', parent=_BASE, textColor=VOID, alignment=TA_CENTER),
    'mark': ParagraphStyle('cf-mark', parent=_BASE, fontName='Helvetica-Bold', fontSize=12, leading=15,
                           textColor=VOID, alignment=TA_CENTER),
}


def _e(value) -> str:
    """Texto de la BD listo para `Paragraph`: escapado y sin `None`."""
    return escape('' if value is None else str(value))


def P(markup: str, style: str = 'base') -> Paragraph:
    return Paragraph(markup, S[style])


def _tenant_from_connection():
    from .sales import _tenant

    return _tenant()


def _logo(tenant, size=40):
    """Logo del tenant como `Image`, o None si no hay, falta el archivo o no es una imagen."""
    field = getattr(tenant, 'logo', None)
    if not field:
        return None
    try:
        # Por el storage (no `field.open`, que reabre el archivo que tuviera abierto antes).
        with field.storage.open(field.name, 'rb') as handle:
            data = handle.read()
        width, height = ImageReader(BytesIO(data)).getSize()
        scale = min(size / width, size / height)
        return Image(BytesIO(data), width=width * scale, height=height * scale)
    except Exception as exc:  # noqa: BLE001 — sin logo, pero el impreso sale
        logger.warning('No se pudo leer el logo del tenant para el impreso: %s', type(exc).__name__)
        return None


def _monogram(name: str):
    initial = (name or '·').strip()[:1].upper() or '·'
    box = Table([[P(_e(initial), 'mono')]], colWidths=[34], rowHeights=[34])
    box.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, -1), INK),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('LEFTPADDING', (0, 0), (-1, -1), 0), ('RIGHTPADDING', (0, 0), (-1, -1), 0),
    ]))
    return box


def _letterhead(tenant, doc_type: str, number: str, when: str):
    name = business_name(tenant)
    lines = []
    if getattr(tenant, 'tax_id', None):
        lines.append(f'RNC {_e(tenant.tax_id)}')
    address = ', '.join(_e(x) for x in (getattr(tenant, 'address', None), getattr(tenant, 'city', None)) if x)
    if address:
        lines.append(address)
    contact = ' · '.join(_e(x) for x in (getattr(tenant, 'phone', None), getattr(tenant, 'email', None)) if x)
    if contact:
        lines.append(contact)
    brand = [P(_e(name), 'brand')]
    if lines:
        brand.append(P('<br/>'.join(lines), 'sub'))
    mark = _logo(tenant) or _monogram(name)
    left = Table([[mark, brand]], colWidths=[48, CONTENT_W * 0.62 - 48])
    left.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 0), ('RIGHTPADDING', (0, 0), (-1, -1), 0),
        ('TOPPADDING', (0, 0), (-1, -1), 0), ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
    ]))
    right = [P(_e(doc_type.upper()), 'doc'), P(_e(number), 'docnum'), P(_e(when), 'docdate')]
    head = Table([[left, right]], colWidths=[CONTENT_W * 0.62, CONTENT_W * 0.38])
    head.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 0), ('RIGHTPADDING', (0, 0), (-1, -1), 0),
        ('TOPPADDING', (0, 0), (-1, -1), 0), ('BOTTOMPADDING', (0, 0), (-1, -1), 10),
        ('LINEBELOW', (0, 0), (-1, 0), 2, INK),
    ]))
    return head


def _kv(rows, widths):
    """Tabla clave → valor (los valores ya son `Paragraph`)."""
    table = Table([[P(_e(k), 'muted'), v] for k, v in rows], colWidths=widths)
    table.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 0), ('RIGHTPADDING', (0, 0), (-1, -1), 6),
        ('TOPPADDING', (0, 0), (-1, -1), 1), ('BOTTOMPADDING', (0, 0), (-1, -1), 1),
    ]))
    return table


def _phone(value) -> str:
    if not value:
        return ''
    try:
        return value.as_national
    except Exception:  # noqa: BLE001 — número no parseable: tal cual
        return str(value)


def _unit_parts(unit) -> list:
    parts = [unit.building.name, f'No. {unit.number}']
    if unit.unit_type_id and unit.unit_type.bedrooms:
        parts.append(f'{unit.unit_type.bedrooms} hab')
    if unit.area_m2:
        parts.append(f'{unit.area_m2:,.2f} m²')
    return parts


def _unit_text(unit) -> str:
    return ' · '.join(_e(p) for p in _unit_parts(unit))


def _parties(sale):
    """Bloque comprador | unidad (precio, inicial y entrega)."""
    customer = sale.customer
    cur = sale.currency
    id_label = ID_TYPES.get(customer.id_type, 'Documento')
    address = ', '.join(x for x in (customer.address_line1, customer.address_line2, customer.city) if x)
    contact = ' · '.join(x for x in (_phone(customer.phone), customer.email) if x)
    buyer = [
        P('COMPRADOR', 'eb'),
        P(_e(customer.get_full_name()), 'name'),
        P('<br/>'.join(x for x in (
            f'{id_label} {_e(customer.id_number)}', _e(address), _e(contact),
        ) if x), 'muted'),
    ]
    co_buyer = sale.co_buyer
    if co_buyer is not None:
        buyer += [
            Spacer(1, 5),
            P('CO-COMPRADOR', 'eb'),
            P(_e(co_buyer.get_full_name()), 'name'),
            P(f"{ID_TYPES.get(co_buyer.id_type, 'Documento')} {_e(co_buyer.id_number)}", 'muted'),
        ]
    project = sale.unit.building.project
    delivery = next((i for i in sale.items.all() if i.kind == PlanItem.Kind.ENTREGA), None)
    delivery_text = fmt_money(sale.delivery_balance.amount, cur)
    when = delivery.due_date if delivery else project.delivery_date
    if sale.status == Sale.Status.ENTREGADA:
        delivery_text += ' · entregada'
    elif when:
        delivery_text += f' · {MONTHS_SHORT[when.month - 1]} {when.year}'
    half = (CONTENT_W - 24) / 2
    unit = [
        P('UNIDAD', 'eb'),
        _kv([
            ('Proyecto', P(_e(project.name))),
            ('Unidad', P(_unit_text(sale.unit))),
            ('Precio', P(fmt_money(sale.agreed_price.amount, cur))),
            (f'Inicial {_pct(sale.initial_pct)} %', P(fmt_money(sale.initial_amount.amount, cur))),
            ('A la entrega', P(delivery_text)),
        ], [70, half - 70]),
    ]
    table = Table([[buyer, '', unit]], colWidths=[half, 24, half])
    table.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 0), ('RIGHTPADDING', (0, 0), (-1, -1), 0),
        ('TOPPADDING', (0, 0), (-1, -1), 0), ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
    ]))
    return table


def _boxes(boxes):
    """Fila de recuadros (título, monto, nota)."""
    gap = 8
    width = (CONTENT_W - gap * (len(boxes) - 1)) / len(boxes)
    cells, widths, style = [], [], [
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('TOPPADDING', (0, 0), (-1, -1), 7), ('BOTTOMPADDING', (0, 0), (-1, -1), 7),
        ('LEFTPADDING', (0, 0), (-1, -1), 8), ('RIGHTPADDING', (0, 0), (-1, -1), 6),
    ]
    for n, (title, amount, note) in enumerate(boxes):
        if n:
            cells.append('')
            widths.append(gap)
        col = len(cells)
        cells.append([P(_e(title.upper()), 'eb'), P(_e(amount), 'amt'), P(_e(note or ' '), 'note')])
        widths.append(width)
        style.append(('BOX', (col, 0), (col, 0), 0.75, RULE))
    table = Table([cells], colWidths=widths)
    table.setStyle(TableStyle(style))
    return table


def _grid(header, rows, widths, *, right_cols=(), extra_style=(), repeat=True):
    """Tabla de datos con encabezado repetido en cada página."""
    head = [P(f'<b>{_e(h).upper()}</b>', 'eb') for h in header]
    for col in right_cols:
        head[col] = Paragraph(f'<b>{_e(header[col]).upper()}</b>', ParagraphStyle(
            f'cf-eb-r{col}', parent=S['eb'], alignment=TA_RIGHT))
    table = Table([head, *rows], colWidths=widths, repeatRows=1 if repeat else 0, hAlign='LEFT')
    style = [
        ('FONTNAME', (0, 1), (-1, -1), 'Helvetica'),
        ('FONTSIZE', (0, 1), (-1, -1), 8),
        ('TEXTCOLOR', (0, 1), (-1, -1), INK),
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 3), ('RIGHTPADDING', (0, 0), (-1, -1), 3),
        ('TOPPADDING', (0, 0), (-1, -1), 3), ('BOTTOMPADDING', (0, 0), (-1, -1), 3),
        ('LINEBELOW', (0, 0), (-1, 0), 1.2, INK),
        ('LINEBELOW', (0, 1), (-1, -1), 0.4, RULE_2),
        *(('ALIGN', (c, 1), (c, -1), 'RIGHT') for c in right_cols),
        *extra_style,
    ]
    table.setStyle(TableStyle(style))
    return table


def _cell(markup: str, *, right=False, style='cell') -> Paragraph:
    if right:
        return Paragraph(markup, ParagraphStyle('cf-cell-r', parent=S[style], alignment=TA_RIGHT))
    return P(markup, style)


def _note(sale) -> str:
    own = symbol(sale.currency)
    other = symbol('DOP' if sale.currency == 'USD' else 'USD')
    return f'Sin interés ni mora. Montos en {own}; pagos en {other} convertidos a la tasa aplicada en cada pago.'


def _void_banner(title: str, lines: list) -> Table:
    """Recuadro rojo con el título grande (ANULADO, VENTA CANCELADA) y sus notas."""
    box = Table([[[P(_e(title), 'void'), *lines]]], colWidths=[CONTENT_W])
    box.setStyle(TableStyle([
        ('BOX', (0, 0), (-1, -1), 1.5, VOID),
        ('TOPPADDING', (0, 0), (-1, -1), 8), ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
    ]))
    return box


def _cancelled_banner(sale) -> list:
    """Marca de venta cancelada para el balance y el estado (vacía si la venta no lo está)."""
    if sale.status != Sale.Status.CANCELADA:
        return []
    lines = []
    if sale.cancel_reason:
        lines.append(P(f'Motivo: {_e(sale.cancel_reason)}', 'voidnote'))
    if sale.cancelled_at:
        when = timezone.localtime(sale.cancelled_at)
        lines.append(P(f'Cancelada el {fmt_date(when.date())}. Sus vencimientos ya no se cobran.', 'voidnote'))
    return [_void_banner('VENTA CANCELADA', lines), Spacer(1, 14)]


def _user_name(user) -> str:
    if user is None:
        return ''
    return (user.get_full_name() or '').strip() or getattr(user, 'email', '') or str(user)


def _canvas_maker(footer: str, watermark: str | None = None):
    """Canvas de dos pasadas: guarda cada página y al final escribe el pie con «Página n de N»."""

    class NumberedCanvas(rl_canvas.Canvas):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self._pages = []

        def showPage(self):
            self._pages.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            total = len(self._pages)
            for n, state in enumerate(self._pages, start=1):
                self.__dict__.update(state)
                self._decorate(n, total)
                super().showPage()
            super().save()

        def _decorate(self, n, total):
            self.saveState()
            if watermark:
                self.setFillColor(VOID)
                self.setFillAlpha(0.12)
                self.setFont('Helvetica-Bold', 96)
                self.translate(PAGE_W / 2, PAGE_H / 2)
                self.rotate(30)
                self.drawCentredString(0, -30, watermark)
                self.restoreState()
                self.saveState()
            y = 0.45 * inch
            self.setStrokeColor(RULE)
            self.setLineWidth(0.5)
            self.line(MARGIN_X, y + 10, PAGE_W - MARGIN_X, y + 10)
            self.setFillColor(INK_3)
            self.setFont('Helvetica', 7)
            self.drawString(MARGIN_X, y, footer)
            self.drawRightString(PAGE_W - MARGIN_X, y, f'Página {n} de {total}')
            self.restoreState()

    return NumberedCanvas


def _build(story, *, title: str, user, watermark: str | None = None) -> bytes:
    buffer = BytesIO()
    # El marco de platypus deja 6 pt de relleno: el contenido queda justo en MARGIN_X.
    doc = SimpleDocTemplate(
        buffer, pagesize=letter, leftMargin=MARGIN_X - 6, rightMargin=MARGIN_X - 6,
        topMargin=0.6 * inch, bottomMargin=0.8 * inch, title=title, author='CrediFlux',
    )
    now = timezone.localtime(timezone.now())
    footer = f'Generado el {fmt_date(now.date())} {now:%H:%M}'
    name = _user_name(user)
    if name:
        footer += f' por {name}'
    footer += ' · CrediFlux'
    doc.build(story, canvasmaker=_canvas_maker(footer, watermark))
    return buffer.getvalue()


# ---------------------------------------------------------------------------
# Render: los tres impresos
# ---------------------------------------------------------------------------


def render_balance(sale, *, today: date, user, tenant=None) -> bytes:
    """Balance de cuotas: el plan del inicial fila por fila."""
    tenant = tenant if tenant is not None else _tenant_from_connection()
    data = balance_data(sale, today=today)
    s, cur = data['summary'], sale.currency
    chargeable = [r for r in data['rows'] if r['kind'] != PlanItem.Kind.ENTREGA]
    late = [r for r in chargeable if r['status'] == ATRASADO]
    if not late:
        late_note = 'al día'
    elif len(late) == 1:
        d = late[0]['due_date']
        late_note = f"{late[0]['label'].split(' /')[0].lower()} · {d.day:02d} {MONTHS_SHORT[d.month - 1]}"
    else:
        late_note = f'{len(late)} vencimientos'
    if data['cancelled']:
        late_note = 'venta cancelada'
    nxt = s['next']
    story = [
        _letterhead(tenant, 'Balance de cuotas', sale.number, f'Al {fmt_long_date(today)}'),
        Spacer(1, 14), *_cancelled_banner(sale), _parties(sale), Spacer(1, 14),
        _boxes([
            ('Pagado del inicial', fmt_money(s['paid'], cur), f"{s['paid_pct']} %"),
            ('Falta del inicial', fmt_money(s['pending'], cur), ''),
            ('Atrasado', fmt_money(s['overdue_amount'], cur), late_note),
            ('Próximo', fmt_money(nxt['amount'], cur) if nxt else '—',
             fmt_date(nxt['due_date']) if nxt else 'sin pendientes'),
        ]),
        Spacer(1, 14),
        P(f'PLAN DEL INICIAL · {len(chargeable)} VENCIMIENTOS', 'eb'), Spacer(1, 3),
    ]
    rows, extra = [], []
    for n, row in enumerate(data['rows'], start=1):
        if row['kind'] == PlanItem.Kind.ENTREGA:
            continue
        rows.append([
            fmt_date(row['due_date']), row['label'], fmt_amount(row['amount']),
            _cell(_e(', '.join(row['receipts'])) or '—'), fmt_amount(row['remaining']), row['status'],
        ])
        if row['status'] == ATRASADO:
            extra += [('BACKGROUND', (0, n), (-1, n), LATE_BG), ('FONTNAME', (0, n), (-1, n), 'Helvetica-Bold'),
                      ('TEXTCOLOR', (5, n), (5, n), LATE)]
        elif row['status'] == PAGADO:
            extra += [('TEXTCOLOR', (0, n), (4, n), INK_2), ('TEXTCOLOR', (5, n), (5, n), PAID)]
    total_row = len(rows) + 1
    rows.append(['', 'Total del inicial', fmt_amount(sale.initial_amount.amount), '',
                 fmt_amount(chargeable[-1]['remaining'] if chargeable else ZERO), ''])
    extra += [('LINEABOVE', (0, total_row), (-1, total_row), 1.2, INK),
              ('FONTNAME', (0, total_row), (-1, total_row), 'Helvetica-Bold')]
    for row in data['rows']:
        if row['kind'] == PlanItem.Kind.ENTREGA:
            rows.append([fmt_date(row['due_date']), 'Entrega (saldo)', fmt_amount(row['amount']), '', '', ''])
            extra.append(('TEXTCOLOR', (0, len(rows)), (-1, len(rows)), INK_3))
    story.append(_grid(
        ['Vence', 'Concepto', f'Monto {symbol(cur)}', 'Recibo', 'Falta', 'Estado'], rows,
        [62, 106, 68, 145, 70, 60], right_cols=(2, 4), extra_style=extra,
    ))
    story += [Spacer(1, 10), P(_e(
        'La entrega no forma parte del inicial: se paga al recibir la unidad. ' + _note(sale)), 'note')]
    return _build(
        story, title=f'Balance de cuotas {sale.number}', user=user,
        watermark='CANCELADA' if data['cancelled'] else None,
    )


def render_statement(sale, *, today: date, user, tenant=None) -> bytes:
    """Estado del cliente: pagos recibidos, saldo tras cada uno y próximos vencimientos."""
    tenant = tenant if tenant is not None else _tenant_from_connection()
    data = statement_data(sale, today=today)
    s, cur = data['summary'], sale.currency
    count = s['payments_count']
    if data['delivered']:
        last_box = ('Unidad entregada', fmt_money(s['total_balance'], cur), 'pendiente del inicial')
    else:
        last_box = ('Saldo total', fmt_money(s['total_balance'], cur), 'incluye la entrega')
    story = [
        _letterhead(tenant, 'Estado del cliente', sale.number, f'Al {fmt_long_date(today)}'),
        Spacer(1, 14), *_cancelled_banner(sale), _parties(sale), Spacer(1, 14),
        _boxes([
            ('Precio de venta', fmt_money(s['price'], cur), ''),
            ('Pagado a la fecha', fmt_money(s['paid'], cur), f"{count} pago{'' if count == 1 else 's'}"),
            ('Falta del inicial', fmt_money(s['pending'], cur), ''),
            last_box,
        ]),
        Spacer(1, 14), P('INGRESOS RECIBIDOS', 'eb'), Spacer(1, 3),
    ]
    rows, extra = [], []
    for row in data['rows']:
        method = _e(row['method'])
        if row['unconfirmed']:
            method += '<br/><font color="#a64600">por confirmar</font>'
        rows.append([
            fmt_date(row['date']), row['number'], _cell(_e(row['concept'])), _cell(method),
            row['received'], row['rate'], fmt_amount(row['applied']), fmt_amount(row['balance']),
        ])
    if rows:
        n = len(rows) + 1
        rows.append(['', '', 'Totales', '', '', '', fmt_amount(data['totals']['applied']),
                     fmt_amount(data['totals']['balance'])])
        extra += [('LINEABOVE', (0, n), (-1, n), 1.2, INK), ('FONTNAME', (0, n), (-1, n), 'Helvetica-Bold')]
    else:
        rows.append(['Sin pagos registrados.', '', '', '', '', '', '', ''])
        extra += [('SPAN', (0, 1), (-1, 1)), ('TEXTCOLOR', (0, 1), (-1, 1), INK_3)]
    story.append(_grid(
        ['Fecha', 'Recibo', 'Concepto', 'Forma', 'Recibido', 'Tasa', f'Aplicado {symbol(cur)}', 'Saldo'], rows,
        [50, 68, 100, 80, 64, 38, 54, 57], right_cols=(4, 5, 6, 7), extra_style=extra,
    ))

    upcoming = []
    for item in data['upcoming']:
        label = f"{item['label']} · atrasada" if item['overdue'] else item['label']
        upcoming.append([label, fmt_date(item['due_date']), fmt_amount(item['amount'])])
    if upcoming:
        late = [('BACKGROUND', (0, n), (-1, n), LATE_BG) for n, u in enumerate(data['upcoming'], 1) if u['overdue']]
        block = [P('PRÓXIMOS VENCIMIENTOS', 'eb'), Spacer(1, 3), _grid(
            ['Concepto', 'Vence', f'Monto {symbol(cur)}'], upcoming, [150, 80, 80], right_cols=(2,),
            extra_style=late,
        )]
    else:
        block = [P('PRÓXIMOS VENCIMIENTOS', 'eb'), Spacer(1, 3), P('Sin vencimientos pendientes.', 'muted')]
    note = _note(sale)
    if not data['delivered']:
        note = (
            f"Saldo total = lo que falta del inicial ({fmt_money(s['pending'], cur)}) más el saldo a la "
            f"entrega ({fmt_money(sale.delivery_balance.amount, cur)}). " + note
        )
    story += [Spacer(1, 14), KeepTogether(block), Spacer(1, 10), P(_e(note), 'note')]
    return _build(
        story, title=f'Estado del cliente {sale.number}', user=user,
        watermark='CANCELADA' if data['cancelled'] else None,
    )


def render_receipt(payment, *, user, tenant=None) -> bytes:
    """Recibo de un pago. El anulado se imprime igual, con «ANULADO» y el motivo."""
    tenant = tenant if tenant is not None else _tenant_from_connection()
    data = receipt_data(payment)
    sale = payment.sale
    cur = sale.currency
    customer = sale.customer
    story = [_letterhead(tenant, 'Recibo de pago', payment.number, fmt_long_date(payment.date)), Spacer(1, 14)]
    if data['voided']:
        lines = [P(f"Motivo: {_e(data['void_reason'])}", 'voidnote')]
        if payment.voided_at:
            when = timezone.localtime(payment.voided_at)
            by = f' por {_e(_user_name(payment.voided_by))}' if payment.voided_by_id else ''
            lines.append(P(f'Anulado el {fmt_date(when.date())}{by}. Este pago no cuenta en la venta.', 'voidnote'))
        story += [_void_banner('ANULADO', lines), Spacer(1, 14)]

    id_label = ID_TYPES.get(customer.id_type, 'Documento')
    half = (CONTENT_W - 24) / 2
    who = [
        P('RECIBIMOS DE', 'eb'), P(_e(customer.get_full_name()), 'name'),
        P(f'{id_label} {_e(customer.id_number)}', 'muted'),
    ]
    what = [P('POR LA VENTA', 'eb'), _kv([
        ('Venta', P(_e(sale.number))),
        ('Proyecto', P(_e(sale.unit.building.project.name))),
        ('Unidad', P(_unit_text(sale.unit))),
    ], [60, half - 60])]
    parties = Table([[who, '', what]], colWidths=[half, 24, half])
    parties.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 0), ('RIGHTPADDING', (0, 0), (-1, -1), 0),
    ]))
    details = [
        ('Forma de pago', P(_e(data['method']))),
        ('Destino', P(_e(data['destination']))),
    ]
    if data['reference']:
        details.append(('Referencia', P(_e(data['reference']))))
    if data['rate_line']:
        details.append(('Conversión', P(_e(data['rate_line']))))
    if data.get('credit_line'):
        details.append(('Fuente de la tasa', P(_e(data['credit_line']))))
    details.append(('Aplicado a la venta', P(f"<b>{fmt_money(data['applied'], cur)}</b>")))
    if data['pending_after'] is not None:
        details.append(('Falta del inicial', P(fmt_money(data['pending_after'], cur))))
    story += [
        parties, Spacer(1, 16),
        P('MONTO RECIBIDO', 'eb'), P(_e(data['received']), 'big'), Spacer(1, 8),
        _kv(details, [110, CONTENT_W - 110]), Spacer(1, 14),
    ]
    if data['allocations']:
        rows = [[a['label'], fmt_amount(a['amount'])] for a in data['allocations']]
        n = len(rows) + 1
        rows.append(['Total aplicado', fmt_amount(data['applied'])])
        story += [P('APLICADO AL PLAN', 'eb'), Spacer(1, 3), _grid(
            ['Concepto', f'Monto {symbol(cur)}'], rows, [200, 90], right_cols=(1,),
            extra_style=[('LINEABOVE', (0, n), (-1, n), 1.2, INK), ('FONTNAME', (0, n), (-1, n), 'Helvetica-Bold')],
        )]
    signatures = Table(
        [['', '', ''], [P(f"Recibido por {_e(_user_name(payment.created_by))}".strip(), 'muted'), '',
                        P('Firma del cliente', 'muted')]],
        colWidths=[(CONTENT_W - 40) / 2, 40, (CONTENT_W - 40) / 2], rowHeights=[36, None],
    )
    signatures.setStyle(TableStyle([
        ('LINEBELOW', (0, 0), (0, 0), 0.75, INK), ('LINEBELOW', (2, 0), (2, 0), 0.75, INK),
        ('LEFTPADDING', (0, 0), (-1, -1), 0),
    ]))
    story += [Spacer(1, 30), KeepTogether(signatures), Spacer(1, 12), P(_e(_note(sale)), 'note')]
    return _build(
        story, title=f'Recibo {payment.number}', user=user, watermark='ANULADO' if data['voided'] else None,
    )


def render_commission_receipt(commission, *, user, tenant=None) -> bytes:
    """Comprobante del pago de una comisión al vendedor, con las dos firmas. No calcula retenciones."""
    tenant = tenant if tenant is not None else _tenant_from_connection()
    data = commission_receipt_data(commission)
    sale = commission.sale
    seller = commission.seller
    story = [
        _letterhead(tenant, 'Pago de comisión', data['number'], fmt_long_date(commission.paid_at)),
        Spacer(1, 14),
    ]
    half = (CONTENT_W - 24) / 2
    who = [P('PAGADO A', 'eb'), P(_e(seller.display_name), 'name')]
    who += [P(_e(line), 'muted') for line in data['seller_lines']]
    what = [P('POR LA VENTA', 'eb'), _kv([
        ('Venta', P(_e(sale.number))),
        ('Comprador', P(_e(sale.customer.get_full_name()))),
        ('Proyecto', P(_e(sale.unit.building.project.name))),
        ('Unidad', P(_unit_text(sale.unit))),
    ], [60, half - 60])]
    parties = Table([[who, '', what]], colWidths=[half, 24, half])
    parties.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 0), ('RIGHTPADDING', (0, 0), (-1, -1), 0),
    ]))
    details = [('Cálculo', P(_e(data['rule']))), ('Pagado desde', P(_e(data['destination'])))]
    if data['seller_account']:
        details.append(('Cuenta del vendedor', P(_e(data['seller_account']))))
    if data['reference']:
        details.append(('Referencia', P(_e(data['reference']))))
    signatures = Table(
        [['', '', ''], [P(f"Pagado por {_e(_user_name(commission.paid_by))}".strip(), 'muted'), '',
                        P(f"Recibí conforme: {_e(seller.display_name)}", 'muted')]],
        colWidths=[(CONTENT_W - 40) / 2, 40, (CONTENT_W - 40) / 2], rowHeights=[36, None],
    )
    signatures.setStyle(TableStyle([
        ('LINEBELOW', (0, 0), (0, 0), 0.75, INK), ('LINEBELOW', (2, 0), (2, 0), 0.75, INK),
        ('LEFTPADDING', (0, 0), (-1, -1), 0),
    ]))
    story += [
        parties, Spacer(1, 16),
        P('MONTO PAGADO', 'eb'), P(_e(data['paid']), 'big'), Spacer(1, 8),
        _kv(details, [110, CONTENT_W - 110]),
        Spacer(1, 30), KeepTogether(signatures), Spacer(1, 12),
        P('Comprobante interno del pago de la comisión. No es un comprobante fiscal ni incluye retenciones.', 'note'),
    ]
    return _build(story, title=f"Comisión {data['number']}", user=user)


# ---------------------------------------------------------------------------
# Tickets de 80 mm (impresora térmica)
# ---------------------------------------------------------------------------
# Salen con la misma base de ticket que los de préstamos (WeasyPrint, `printing/base_ticket.html`):
# membrete del tenant y alto de página ajustado al contenido. Las cifras son las de los impresos en carta.
FORMATOS = ('carta', 'ticket')
TICKET_NEXT = 3


def _ticket(template: str, tenant, context: dict) -> bytes:
    from apps.core.printing.context import letterhead
    from apps.core.printing.render import render_pdf

    tenant = tenant if tenant is not None else _tenant_from_connection()
    return render_pdf(f'printing/constructora/{template}', {'lh': letterhead(tenant), **context})


def _sale_ticket_context(sale) -> dict:
    customer = sale.customer
    return {
        'customer_name': customer.get_full_name(),
        'customer_id': f'{ID_TYPES.get(customer.id_type, "Documento")} {customer.id_number}'
        if customer.id_number else '',
        'sale_number': sale.number,
        'project': sale.unit.building.project.name,
        'unit': ' · '.join(_unit_parts(sale.unit)[:2]),
    }


def render_receipt_ticket(payment, *, user, tenant=None) -> bytes:
    """Recibo de un pago en ticket de 80 mm: las mismas cifras que `render_receipt`."""
    data = receipt_data(payment)
    sale = payment.sale
    cur = sale.currency
    voided_at = timezone.localtime(payment.voided_at) if data['voided'] and payment.voided_at else None
    return _ticket('receipt_ticket.html', tenant, {
        **_sale_ticket_context(sale),
        'doc_type': 'Recibo de pago',
        'doc_number': payment.number,
        'payment_date': fmt_date(payment.date),
        'data': data,
        'applied': fmt_money(data['applied'], cur),
        'allocations': [
            {'label': a['label'], 'amount': fmt_money(a['amount'], cur)} for a in data['allocations']
        ],
        'pending_after': fmt_money(data['pending_after'], cur) if data['pending_after'] is not None else '',
        'voided_at': fmt_date(voided_at.date()) if voided_at else '',
        'served_by': _user_name(payment.created_by),
        'note': _note(sale),
    })


def render_commission_receipt_ticket(commission, *, user, tenant=None) -> bytes:
    """Comprobante del pago de una comisión en ticket de 80 mm."""
    data = commission_receipt_data(commission)
    return _ticket('commission_ticket.html', tenant, {
        **_sale_ticket_context(commission.sale),
        'doc_type': 'Pago de comisión',
        'doc_number': data['number'],
        'paid_at': fmt_date(commission.paid_at),
        'seller_name': commission.seller.display_name,
        'data': data,
        'paid_by': _user_name(commission.paid_by),
    })


def render_balance_ticket(sale, *, today: date, user, tenant=None) -> bytes:
    """Consulta del balance en ticket de 80 mm: totales y los próximos vencimientos (no es un recibo)."""
    data = balance_data(sale, today=today)
    s, cur = data['summary'], sale.currency
    pending_rows = [
        r for r in data['rows']
        if r['kind'] != PlanItem.Kind.ENTREGA and r['status'] != PAGADO
    ]
    return _ticket('balance_ticket.html', tenant, {
        **_sale_ticket_context(sale),
        'doc_type': 'Consulta de balance',
        'doc_number': sale.number,
        'cancelled': data['cancelled'],
        'initial': fmt_money(sale.initial_amount.amount, cur),
        'paid': fmt_money(s['paid'], cur),
        'paid_pct': _pct(s['paid_pct']),
        'pending': fmt_money(s['pending'], cur),
        'overdue': fmt_money(s['overdue_amount'], cur) if s['overdue_count'] else '',
        'overdue_count': s['overdue_count'],
        'next_rows': [] if data['cancelled'] else [
            {'label': r['label'], 'due_date': fmt_date(r['due_date']), 'late': r['status'] == ATRASADO,
             'amount': fmt_money(r['pending'], cur)}
            for r in pending_rows[:TICKET_NEXT]
        ],
        'note': _note(sale),
    })


# ---------------------------------------------------------------------------
# Promesa de compraventa
# ---------------------------------------------------------------------------

MODEL_MARK = 'MODELO — revisar con su abogado'
CURRENCY_WORDS = {'USD': 'DÓLAR ESTADOUNIDENSE', 'DOP': 'PESO DOMINICANO'}
CURRENCY_WORDS_PLURAL = {'USD': 'DÓLARES ESTADOUNIDENSES', 'DOP': 'PESOS DOMINICANOS'}


def price_in_words(amount, currency: str) -> str:
    """Monto en letras de cheque: `CIENTO TREINTA Y TRES MIL … DÓLARES ESTADOUNIDENSES CON 00/100`."""
    from apps.loans.utils_contracts import amount_to_words_es

    amount = _q(getattr(amount, 'amount', amount))
    names = CURRENCY_WORDS if int(amount) == 1 else CURRENCY_WORDS_PLURAL
    return amount_to_words_es(amount, names.get(str(currency), CURRENCY_WORDS_PLURAL['DOP']))


def model_clauses(sale, *, seller: str) -> list[tuple[str, str]]:
    """Cláusulas genéricas (título, texto) cuando el tenant no cargó las suyas. Sin porcentajes ni
    penalidades inventadas: el abogado de la empresa las completa."""
    project = sale.unit.building.project
    cur = sale.currency
    delivery = next((i for i in sale.items.all() if i.kind == PlanItem.Kind.ENTREGA), None)
    when = delivery.due_date if delivery else project.delivery_date
    entrega = (
        f'EL VENDEDOR entregará la unidad en la fecha prevista de {fmt_long_date(when)}, contra el pago del saldo '
        f'a la entrega de {fmt_money(sale.delivery_balance.amount, cur)}.'
        if when else
        f'EL VENDEDOR entregará la unidad en la fecha que se acuerde, contra el pago del saldo a la entrega de '
        f'{fmt_money(sale.delivery_balance.amount, cur)}.'
    )
    return [
        ('Objeto', f'{seller} (EL VENDEDOR) promete vender y EL COMPRADOR promete comprar la unidad descrita '
                   f'arriba, del proyecto {project.name}, en las condiciones de esta promesa.'),
        ('Precio y forma de pago',
         f'El precio es de {fmt_money(sale.agreed_price.amount, cur)}. EL COMPRADOR pagará el inicial de '
         f'{fmt_money(sale.initial_amount.amount, cur)} en los vencimientos del plan de pagos de este documento '
         'y el resto, a la entrega.'),
        ('Monedas', 'Los pagos pueden hacerse en las monedas que EL VENDEDOR acepte y se convierten a la moneda '
                    'del precio a la tasa aplicada en cada pago, que consta en su recibo.'),
        ('Entrega', entrega),
        ('Incumplimiento', 'Si una de las partes incumple sus obligaciones, la otra podrá exigir su cumplimiento '
                           'o dar por terminada esta promesa, conforme a la ley y a lo que acuerden las partes.'),
        ('Contrato definitivo', 'Cumplidas las condiciones de esta promesa, las partes otorgarán el contrato '
                                'definitivo de compraventa.'),
        ('Gastos e impuestos', 'Los gastos e impuestos de la transferencia se pagarán como establezca el '
                               'contrato definitivo.'),
        ('Jurisdicción', 'Lo no previsto se rige por las leyes de la República Dominicana y las partes se '
                         'someten a sus tribunales competentes.'),
    ]


def _custom_clauses(text: str) -> list[str]:
    """Cláusulas propias del tenant: un párrafo por bloque separado por línea en blanco."""
    blocks = [' '.join(line.strip() for line in block.splitlines() if line.strip())
              for block in text.replace('\r\n', '\n').split('\n\n')]
    return [b for b in blocks if b]


def promise_data(sale, *, clauses: str = '', tenant=None) -> dict:
    """Datos de la promesa: partes, unidad, precio en letras, plan completo, saldo y cláusulas."""
    cur = sale.currency
    items = ordered_items(sale)
    labels = _labels(items)
    plan = [
        {'label': labels[i.pk], 'due_date': i.due_date, 'amount': i.amount.amount, 'kind': i.kind}
        for i in items if i.kind != PlanItem.Kind.ENTREGA
    ]
    buyers = [sale.customer] + ([sale.co_buyer] if sale.co_buyer_id else [])
    seller = business_name(tenant)
    custom = _custom_clauses(clauses or '')
    return {
        'seller': seller,
        'buyers': [
            {'name': b.get_full_name(), 'id_label': ID_TYPES.get(b.id_type, 'Documento'), 'id_number': b.id_number}
            for b in buyers
        ],
        'price': sale.agreed_price.amount,
        'price_words': price_in_words(sale.agreed_price.amount, cur),
        'initial': sale.initial_amount.amount,
        'plan': plan,
        'delivery_balance': sale.delivery_balance.amount,
        'is_model': not custom,
        'clauses': [(None, c) for c in custom] if custom else model_clauses(sale, seller=seller or 'La empresa'),
    }


EXAMPLE_MARK = 'EJEMPLO — SIN VALOR'


def sample_sale(today: date):
    """Venta ficticia, sólo en memoria (nada se guarda), para el «Ver ejemplo» de la promesa: las mismas
    propiedades que lee `promise_data`, con datos que no pueden confundirse con una venta real."""
    money = lambda value: SimpleNamespace(amount=Decimal(value))  # noqa: E731
    first = today.replace(day=1) + timedelta(days=32)
    due = lambda n: (first.replace(day=1) + timedelta(days=31 * n)).replace(day=15)  # noqa: E731
    kinds = PlanItem.Kind
    items = [SimpleNamespace(pk=1, kind=kinds.SEPARACION, due_date=today, order=0, amount=money('5000.00')),
             SimpleNamespace(pk=2, kind=kinds.FIRMA, due_date=due(0), order=1, amount=money('15000.00'))]
    items += [SimpleNamespace(pk=3 + n, kind=kinds.CUOTA, due_date=due(n + 1), order=2 + n, amount=money('2500.00'))
              for n in range(4)]
    items.append(SimpleNamespace(pk=99, kind=kinds.ENTREGA, due_date=due(12), order=99, amount=money('120000.00')))
    project = SimpleNamespace(name='PROYECTO DE EJEMPLO', location='Santiago, República Dominicana',
                              delivery_date=due(12))
    unit = SimpleNamespace(building=SimpleNamespace(name='Torre A', project=project), number='101',
                           unit_type_id=None, area_m2=Decimal('85.00'))
    buyer = SimpleNamespace(get_full_name=lambda: 'COMPRADOR DE EJEMPLO', id_type='cedula', id_number='000-0000000-0')
    return SimpleNamespace(
        number='EJEMPLO', currency='USD', unit=unit, customer=buyer, co_buyer=None, co_buyer_id=None,
        agreed_price=money('150000.00'), initial_pct=Decimal('20'), initial_amount=money('30000.00'),
        delivery_balance=money('120000.00'), items=SimpleNamespace(all=lambda: items),
    )


def render_promise(sale, *, today: date, user, tenant=None, clauses: str = '', example: bool = False) -> bytes:
    """Promesa de compraventa de la venta (no se genera para una cancelada: lo valida la vista).
    `example`: la marca «EJEMPLO — SIN VALOR» arriba y de fondo (sólo con `sample_sale`)."""
    tenant = tenant if tenant is not None else _tenant_from_connection()
    data = promise_data(sale, clauses=clauses, tenant=tenant)
    cur = sale.currency
    project = sale.unit.building.project
    story = [_letterhead(tenant, 'Promesa de compraventa', sale.number, f'Al {fmt_long_date(today)}'), Spacer(1, 12)]
    if example:
        mark = Table([[P(_e(EXAMPLE_MARK), 'mark')]], colWidths=[CONTENT_W])
        mark.setStyle(TableStyle([('BOX', (0, 0), (-1, -1), 1.5, VOID), ('TOPPADDING', (0, 0), (-1, -1), 6),
                                  ('BOTTOMPADDING', (0, 0), (-1, -1), 6)]))
        story += [mark, Spacer(1, 12)]
    if data['is_model']:
        banner = Table([[[P(_e(MODEL_MARK), 'mark'), P(
            'Cláusulas genéricas: cargue las de su empresa en Configuración.', 'voidnote')]]], colWidths=[CONTENT_W])
        banner.setStyle(TableStyle([
            ('BOX', (0, 0), (-1, -1), 1.5, VOID),
            ('TOPPADDING', (0, 0), (-1, -1), 6), ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
        ]))
        story += [banner, Spacer(1, 12)]

    parties = [[P('VENDEDOR', 'eb'), P(f"<b>{_e(data['seller'])}</b>" + (
        f'<br/>RNC {_e(tenant.tax_id)}' if getattr(tenant, 'tax_id', None) else ''))]]
    for n, buyer in enumerate(data['buyers']):
        parties.append([
            P('COMPRADOR' if n == 0 else 'CO-COMPRADOR', 'eb'),
            P(f"<b>{_e(buyer['name'])}</b><br/>{_e(buyer['id_label'])} {_e(buyer['id_number'])}"),
        ])
    story.append(_grid_plain(parties, [90, CONTENT_W - 90]))
    story += [Spacer(1, 10), P('UNIDAD', 'eb'), Spacer(1, 2), _kv([
        ('Proyecto', P(_e(project.name) + (f' · {_e(project.location)}' if project.location else ''))),
        ('Unidad', P(_unit_text(sale.unit))),
        ('Precio', P(f"<b>{fmt_money(data['price'], cur)}</b><br/>({_e(data['price_words'])})")),
        (f'Inicial {_pct(sale.initial_pct)} %', P(fmt_money(data['initial'], cur))),
        ('Saldo a la entrega', P(fmt_money(data['delivery_balance'], cur))),
    ], [90, CONTENT_W - 90]), Spacer(1, 12)]

    story += [P(f"PLAN DE PAGOS · {len(data['plan'])} VENCIMIENTOS", 'eb'), Spacer(1, 3)]
    rows = [[fmt_date(r['due_date']), r['label'], fmt_amount(r['amount'])] for r in data['plan']]
    total = len(rows) + 1
    rows.append(['', 'Total del inicial', fmt_amount(data['initial'])])
    rows.append(['', 'Saldo a la entrega', fmt_amount(data['delivery_balance'])])
    story.append(_grid(
        ['Vence', 'Concepto', f'Monto {symbol(cur)}'], rows, [90, 200, 90], right_cols=(2,),
        extra_style=[('LINEABOVE', (0, total), (-1, total), 1.2, INK), ('FONTNAME', (0, total), (-1, total), 'Helvetica-Bold')],
    ))

    story += [Spacer(1, 14), P('CLÁUSULAS' + (f' · {_e(MODEL_MARK).upper()}' if data['is_model'] else ''), 'eb'),
              Spacer(1, 3)]
    for n, (title, text) in enumerate(data['clauses'], start=1):
        head = f'<b>{n}. {_e(title).upper()}.</b> ' if title else f'<b>{n}.</b> '
        story += [P(head + _e(text)), Spacer(1, 4)]

    def line(label):
        return [P(_e(label), 'muted')]

    cells = [[line(f"{data['seller']} (VENDEDOR)")] + [line(f"{b['name']} ({'COMPRADOR' if n == 0 else 'CO-COMPRADOR'})")
                                                       for n, b in enumerate(data['buyers'])]]
    count = len(cells[0])
    width = (CONTENT_W - 30 * (count - 1)) / count
    widths, row = [], []
    for n, cell in enumerate(cells[0]):
        if n:
            row.append('')
            widths.append(30)
        row.append(cell)
        widths.append(width)
    signatures = Table([['' for _ in widths], row], colWidths=widths, rowHeights=[40, None])
    signatures.setStyle(TableStyle([
        ('LINEBELOW', (c, 0), (c, 0), 0.75, INK) for c in range(0, len(widths), 2)
    ] + [('LEFTPADDING', (0, 0), (-1, -1), 0), ('VALIGN', (0, 1), (-1, 1), 'TOP')]))
    story += [Spacer(1, 22), KeepTogether([P('FIRMAS', 'eb'), signatures, Spacer(1, 8),
                                           P('Lugar y fecha: ______________________________', 'muted')])]
    return _build(story, title=f'Promesa de compraventa {sale.number}', user=user,
                  watermark='EJEMPLO' if example else None)


def _grid_plain(rows, widths):
    """Tabla sin encabezado ni rejilla: etiqueta | contenido."""
    table = Table(rows, colWidths=widths)
    table.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 0), ('RIGHTPADDING', (0, 0), (-1, -1), 6),
        ('TOPPADDING', (0, 0), (-1, -1), 2), ('BOTTOMPADDING', (0, 0), (-1, -1), 2),
    ]))
    return table
