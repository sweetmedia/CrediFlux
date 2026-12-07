"""Exportar ventas, prospectos y comisiones a CSV.

Funciones puras: un iterable de filas del modelo (ya filtrado y con sus relaciones traídas por la vista)
→ cabeceras y filas. El CSV se escribe en un solo lugar (`to_csv`), que es también donde se frena la
inyección de fórmulas.
"""
import csv
import io
from datetime import date, datetime
from decimal import Decimal

from django.utils import timezone

from .leads import unit_label
from .models import Project, SellerProfile
from .serializers import SaleSerializer, seller_kind_of

# Tope de filas por descarga; las pruebas lo bajan con monkeypatch.
MAX_ROWS = 5000
BOM = '﻿'
_FORMULA_START = ('=', '+', '-', '@', '\t', '\r')

SALE_HEADERS = [
    'Número', 'Fecha de separación', 'Estado', 'Proyecto', 'Edificio', 'Unidad', 'Comprador', 'Documento',
    'Co-comprador', 'Vendedor', 'Tipo de vendedor', 'Moneda', 'Precio', 'Inicial', 'Pagado',
    'Pendiente del inicial', 'Atrasado', 'Cuotas atrasadas', 'Próxima fecha', 'Saldo a la entrega',
]
LEAD_HEADERS = [
    'Llegó', 'Nombre', 'Teléfono', 'Correo', 'Proyecto', 'Unidad', 'Origen', 'Estado', 'Lo atiende',
    'Contactado el', 'Venta', 'Motivo de descarte',
]
COMMISSION_HEADERS = [
    'Venta', 'Fecha de separación', 'Vendedor', 'Tipo de vendedor', 'Comprador', 'Proyecto', 'Unidad',
    'Moneda', 'Precio', 'Regla', 'Comisión', 'Estado', 'Ganada el', 'Pagada el', 'Referencia',
]


def _day(value):
    """Fecha de un `DateTimeField` en la zona del tenant (los `date` pasan tal cual)."""
    if isinstance(value, datetime):
        return timezone.localtime(value).date()
    return value


def _kind(user):
    return SellerProfile.Kind(seller_kind_of(user)).label


def _cell(value) -> str:
    """Una celda: montos con 2 decimales, fechas `AAAA-MM-DD`, vacío para `None`; el texto que empieza
    con `=`, `+`, `-`, `@`, tab o retorno se prefija con `'` para que la hoja no lo ejecute."""
    if value is None:
        return ''
    if isinstance(value, bool):
        return 'Sí' if value else 'No'
    if isinstance(value, Decimal):
        return f'{value:.2f}'
    if isinstance(value, (date, datetime)):
        return _day(value).isoformat()
    text = str(value)
    return f"'{text}" if text.startswith(_FORMULA_START) else text


def to_csv(headers, rows) -> str:
    """CSV (con BOM, para que Excel lea las tildes) de `headers` y `rows`."""
    out = io.StringIO()
    writer = csv.writer(out, lineterminator='\r\n')
    writer.writerow([_cell(h) for h in headers])
    for row in rows:
        writer.writerow([_cell(v) for v in row])
    return BOM + out.getvalue()


def sale_rows(sales) -> list[list]:
    """Ventas de la lista (con sus anotaciones). Pagado, pendiente, atraso y próxima fecha salen del
    mismo `SaleSerializer` que la lista, así que coinciden con ella por construcción."""
    sales = list(sales)
    data = SaleSerializer(sales, many=True).data
    rows = []
    for sale, item in zip(sales, data, strict=True):
        building = sale.unit.building
        rows.append([
            sale.number, sale.reservation_date, sale.get_status_display(), building.project.name,
            building.name, sale.unit.number, sale.customer.get_full_name(), sale.customer.id_number,
            sale.co_buyer.get_full_name() if sale.co_buyer_id else '',
            sale.seller.get_full_name(), _kind(sale.seller), sale.currency,
            sale.agreed_price.amount, sale.initial_amount.amount,
            Decimal(item['paid_total']), Decimal(item['pending_total']), Decimal(item['overdue_amount']),
            item['overdue_count'], item['next_due_date'], sale.delivery_balance.amount,
        ])
    return rows


def lead_rows(leads) -> list[list]:
    rows = []
    for lead in leads:
        unit = unit_label(lead.unit) if lead.unit_id else ''
        rows.append([
            lead.created_at, lead.name, lead.phone, lead.email, lead.project.name, unit,
            lead.get_source_display(), lead.get_status_display(),
            lead.assigned_to.get_full_name() if lead.assigned_to_id else '',
            lead.contacted_at, lead.sale.number if lead.sale_id else '', lead.discard_reason,
        ])
    return rows


def _rule(commission) -> str:
    if commission.kind == Project.CommissionType.PORCENTAJE:
        return f'{commission.value:.2f} % del precio'
    return f'Monto fijo {commission.value:.2f}'


def commission_rows(commissions) -> list[list]:
    rows = []
    for c in commissions:
        sale = c.sale
        rows.append([
            sale.number, sale.reservation_date, c.seller.get_full_name(), _kind(c.seller),
            sale.customer.get_full_name(), sale.unit.building.project.name,
            f'{sale.unit.building.name} · {sale.unit.number}', c.amount_currency, c.base.amount, _rule(c),
            c.amount.amount, c.get_status_display(), c.earned_at, c.paid_at, c.paid_reference,
        ])
    return rows
