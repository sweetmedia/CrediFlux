"""Impresos PDF de una venta: balance de cuotas, estado del cliente y recibo de pago.

La venta canónica es la del prototipo (`print-sale-balance.html`): 133,894.00 al 25 %
(33,473.50), separación 1,000, firma 2,000, cuatro pagos adicionales de 2,500 (30 de
noviembre de 2025 a 2028) y 40 cuotas de 511.84 (la última 511.74) desde el 30 oct 2025.
Pagados: separación, firma, cuotas 1 a 5 y el adicional de 2025 (8,059.20); la cuota 5, en
RD$ 31,990.00 a 62.5000. Al 10 abr 2026 la cuota 6 (30 mar) está atrasada.
"""
import re
import uuid
from datetime import date
from decimal import Decimal as D
from io import BytesIO
from unittest import mock

import pytest
from django.core.files.base import ContentFile
from django.db import connection
from django.test.utils import CaptureQueriesContext
from djmoney.money import Money
from rest_framework.test import APIClient

from apps.cashbox.models import BankAccount
from apps.constructora import printouts
from apps.constructora.models import PlanItem, SalePayment
from apps.constructora.payments import confirm_deposit, register_payment, void_payment
from apps.constructora.plan import PlanLine, build_plan
from apps.constructora.printouts import (
    balance_data,
    fmt_money,
    item_label,
    ordered_items,
    receipt_data,
    render_balance,
    render_receipt,
    render_statement,
    statement_data,
)
from apps.constructora.replan import apply_replan
from apps.constructora.sales import cancel_sale, create_sale, mark_delivered
from apps.core.models import ReferenceRate
from tests.factories import BuildingFactory, CustomerFactory, ProjectFactory, UnitFactory

BASE = '/api/constructora'
HOST = 'tenant.test.localhost'
HOY = date(2026, 4, 10)


# ---------------------------------------------------------------------------
# Venta canónica
# ---------------------------------------------------------------------------


def _lineas(installments=40):
    return build_plan(
        price=D('133894.00'), initial_pct=D('25'), reservation=D('1000'), signing=D('2000'),
        extras=[(date(year, 11, 30), D('2500')) for year in (2025, 2026, 2027, 2028)],
        installments=installments, first_due=date(2025, 10, 30), reservation_date=date(2025, 9, 12),
        signing_date=date(2025, 9, 30), delivery_date=date(2029, 12, 15),
    )


def _venta(user, *, customer=None, lines=None):
    proyecto = ProjectFactory(currency='USD', name='Residencial Gabriel III')
    unidad = UnitFactory(building=BuildingFactory(project=proyecto), list_price=D('133894.00'))
    return create_sale(
        customer=customer or CustomerFactory(), unit=unidad, seller=user, agreed_price=D('133894.00'),
        initial_pct=D('25'), lines=lines or _lineas(), reservation_date=date(2025, 9, 12), user=user,
    )


@pytest.fixture
def cuentas(tenant_schema):
    return {
        'USD': BankAccount.objects.create(bank_name='Banco Popular', name='Operativa', number_last4='1234',
                                          currency='USD'),
        'DOP': BankAccount.objects.create(bank_name='BHD', name='Pesos', number_last4='5678', currency='DOP'),
    }


def _pagar(venta, user, cuentas, monto, fecha, *, currency='USD', rate=None, confirmar=True, reference=''):
    pago = register_payment(
        sale=venta, amount=Money(D(monto), currency), date=fecha, method='transfer', destination='banco',
        bank_account=cuentas[currency], reference=reference, rate=None if rate is None else D(rate),
        item_ids=None, user=user,
    )
    if confirmar:
        confirm_deposit(pago, user)
    return pago


@pytest.fixture
def canonica(constructora_on, tenant_schema, admin_user, cuentas):
    venta = _venta(admin_user)
    for monto, fecha in (
        ('1000.00', date(2025, 9, 12)), ('2000.00', date(2025, 9, 30)), ('511.84', date(2025, 10, 29)),
        ('3011.84', date(2025, 11, 28)), ('511.84', date(2025, 12, 30)), ('511.84', date(2026, 1, 29)),
    ):
        _pagar(venta, admin_user, cuentas, monto, fecha)
    # Cuota 5 en pesos a tasa manual (el admin puede cambiar la tasa).
    _pagar(venta, admin_user, cuentas, '31990.00', date(2026, 3, 2), currency='DOP', rate='62.5000')
    return venta


def _textos(valor):
    """Todos los textos de una estructura de datos (dicts, listas, tuplas)."""
    if isinstance(valor, str):
        yield valor
    elif isinstance(valor, dict):
        for v in valor.values():
            yield from _textos(v)
    elif isinstance(valor, list | tuple):
        for v in valor:
            yield from _textos(v)


def _paginas(pdf: bytes) -> int:
    return max(int(n) for n in re.findall(rb'/Count (\d+)', pdf))


# ---------------------------------------------------------------------------
# Formato y etiquetas
# ---------------------------------------------------------------------------


def test_fmt_money():
    assert fmt_money(D('1000'), 'USD') == 'US$ 1,000.00'
    assert fmt_money(D('31990'), 'DOP') == 'RD$ 31,990.00'
    assert fmt_money(D('0.005'), 'USD') == 'US$ 0.01'  # ROUND_HALF_UP


def test_item_label():
    item = PlanItem(kind='cuota')
    assert item_label(item, 40, 3) == 'Cuota 3 / 40'
    assert item_label(PlanItem(kind='separacion'), 40, 0) == 'Separación'
    assert item_label(PlanItem(kind='firma'), 40, 0) == 'Firma'
    assert item_label(PlanItem(kind='adicional'), 40, 0) == 'Pago adicional'
    assert item_label(PlanItem(kind='entrega'), 40, 0) == 'Entrega'


# ---------------------------------------------------------------------------
# Balance de cuotas
# ---------------------------------------------------------------------------


def test_balance_del_caso_canonico(canonica):
    d = balance_data(canonica, today=HOY)
    rows = d['rows']
    assert len(rows) == 47  # 46 vencimientos del inicial + la entrega
    assert rows[0]['label'] == 'Separación' and rows[0]['remaining'] == D('32473.50')
    assert rows[0]['due_date'] == date(2025, 9, 12) and rows[0]['status'] == 'Pagado'
    assert rows[-2]['label'] == 'Cuota 40 / 40' and rows[-2]['remaining'] == D('0.00')
    assert rows[-1]['label'] == 'Entrega' and rows[-1]['amount'] == D('100420.50')
    assert rows[-1]['remaining'] is None and rows[-1]['status'] is None

    s = d['summary']
    assert s['paid'] == D('8059.20') and s['pending'] == D('25414.30')
    assert s['paid'] + s['pending'] == D('33473.50')
    assert s['paid_pct'] == D('24.1')
    assert s['overdue_count'] == 1 and s['overdue_amount'] == D('511.84')
    assert s['next'] == {'label': 'Cuota 7 / 40', 'due_date': date(2026, 4, 30), 'amount': D('511.84')}

    cuota6 = next(r for r in rows if r['label'] == 'Cuota 6 / 40')
    assert cuota6['status'] == 'Atrasado' and cuota6['receipts'] == []
    cuota5 = next(r for r in rows if r['label'] == 'Cuota 5 / 40')
    assert cuota5['receipts'] == ['PV-2026-000002'] and cuota5['status'] == 'Pagado'
    assert [r['status'] for r in rows if r['label'] == 'Cuota 7 / 40'] == ['']
    # Un pago que cubrió dos ítems aparece en los dos.
    nov = [r for r in rows if r['due_date'] == date(2025, 11, 30)]
    assert {r['label'] for r in nov} == {'Pago adicional', 'Cuota 2 / 40'}
    assert {tuple(r['receipts']) for r in nov} == {('PV-2025-000004',)}


def test_cuota_parcial_vencida_sale_atrasada_y_la_futura_no(canonica, admin_user, cuentas):
    _pagar(canonica, admin_user, cuentas, '200.00', date(2026, 4, 5))  # va a la cuota 6
    d = balance_data(canonica, today=HOY)
    cuota6 = next(r for r in d['rows'] if r['label'] == 'Cuota 6 / 40')
    assert cuota6['status'] == 'Atrasado'
    assert d['summary']['overdue_amount'] == D('311.84') and d['summary']['overdue_count'] == 1
    assert d['summary']['next']['label'] == 'Cuota 7 / 40'

    # Antes de su vencimiento la misma cuota es sólo parcial; nada está atrasado.
    d = balance_data(canonica, today=date(2026, 3, 15))
    cuota6 = next(r for r in d['rows'] if r['label'] == 'Cuota 6 / 40')
    assert cuota6['status'] == 'Parcial'
    assert d['summary']['overdue_count'] == 0 and d['summary']['overdue_amount'] == D('0')
    assert d['summary']['next'] == {'label': 'Cuota 6 / 40', 'due_date': date(2026, 3, 30), 'amount': D('311.84')}


def test_entrega_vencida_no_cuenta_como_atraso(canonica):
    d = balance_data(canonica, today=date(2030, 6, 1))
    assert d['rows'][-1]['label'] == 'Entrega' and d['rows'][-1]['status'] is None
    s = d['summary']
    assert s['overdue_amount'] == s['pending'] == D('25414.30')
    assert s['overdue_count'] == 38  # cuotas 6 a 40 y tres adicionales; la entrega no
    assert s['next'] is None


def test_recibos_de_la_fila_no_incluyen_pagos_anulados(canonica, admin_user):
    pago = SalePayment.objects.get(number='PV-2025-000003')  # cuota 1
    void_payment(pago, reason='Cheque devuelto', authorizer=admin_user, user=admin_user)
    d = balance_data(canonica, today=HOY)
    cuota1 = next(r for r in d['rows'] if r['label'] == 'Cuota 1 / 40')
    assert cuota1['receipts'] == [] and cuota1['status'] == 'Atrasado'
    assert all('PV-2025-000003' not in r['receipts'] for r in d['rows'])
    assert d['summary']['paid'] == D('7547.36')
    # El estado tampoco lo lista.
    assert 'PV-2025-000003' not in [r['number'] for r in statement_data(canonica, today=HOY)['rows']]


def test_tras_un_reacomodo_las_filas_van_por_fecha_y_la_entrega_al_final(canonica, admin_user):
    apply_replan(
        canonica,
        lines=[
            PlanLine('cuota', 1, date(2026, 5, 15), D('12207.15')),
            PlanLine('adicional', 2, date(2026, 1, 15), D('1000.00')),  # antes de cuotas ya pagadas
            PlanLine('cuota', 3, date(2026, 6, 15), D('12207.15')),
        ],
        reason='Reacomodo pedido por el cliente', confirm_warnings=True, user=admin_user,
    )
    items = ordered_items(canonica)
    assert items[-1].kind == 'entrega'
    fechas = [i.due_date for i in items[:-1]]
    assert fechas == sorted(fechas)
    # El adicional nuevo tiene `order` mayor que la cuota 5 pero sale antes, por su fecha.
    rows = balance_data(canonica, today=HOY)['rows']
    labels = [r['label'] for r in rows]
    assert labels.index('Pago adicional', 4) == labels.index('Cuota 4 / 7') - 1
    assert labels[-3:] == ['Cuota 6 / 7', 'Cuota 7 / 7', 'Entrega']
    assert rows[-2]['remaining'] == D('0.00')


def test_cuotas_se_numeran_n_de_total(canonica):
    labels = [r['label'] for r in balance_data(canonica, today=HOY)['rows'] if r['label'].startswith('Cuota')]
    assert labels == [f'Cuota {n} / 40' for n in range(1, 41)]


# ---------------------------------------------------------------------------
# Estado del cliente
# ---------------------------------------------------------------------------


def test_estado_muestra_la_conversion_del_pago_en_pesos(canonica):
    rows = statement_data(canonica, today=HOY)['rows']
    usd = rows[0]
    assert (usd['received'], usd['rate'], usd['applied']) == ('US$ 1,000.00', '—', D('1000.00'))
    rd = rows[-1]
    assert rd['number'] == 'PV-2026-000002' and rd['date'] == date(2026, 3, 2)
    assert rd['received'] == 'RD$ 31,990.00' and rd['rate'] == '62.5000' and rd['applied'] == D('511.84')
    assert rd['concept'] == 'Cuota 5 / 40' and rd['method'] == 'Transferencia · BHD'
    assert rows[3]['concept'] == 'Pago adicional + Cuota 2 / 40'


def test_estado_saldo_baja_con_cada_pago_y_total_incluye_la_entrega(canonica):
    d = statement_data(canonica, today=HOY)
    saldos = [r['balance'] for r in d['rows']]
    assert saldos[0] == D('132894.00')
    assert all(a > b for a, b in zip(saldos, saldos[1:], strict=False))
    assert d['totals'] == {'applied': D('8059.20'), 'balance': D('125834.80')}
    s = d['summary']
    assert s['price'] == D('133894.00') and s['paid'] == D('8059.20') and s['payments_count'] == 7
    assert s['pending'] == D('25414.30')
    assert s['total_balance'] == D('125834.80') == s['pending'] + D('100420.50')
    assert [(u['label'], u['due_date'], u['amount'], u['overdue']) for u in d['upcoming']] == [
        ('Cuota 6 / 40', date(2026, 3, 30), D('511.84'), True),
        ('Cuota 7 / 40', date(2026, 4, 30), D('511.84'), False),
        ('Cuota 8 / 40', date(2026, 5, 30), D('511.84'), False),
    ]


def test_estado_marca_el_deposito_sin_confirmar(canonica, admin_user, cuentas):
    _pagar(canonica, admin_user, cuentas, '511.84', date(2026, 4, 1), confirmar=False)
    rows = statement_data(canonica, today=HOY)['rows']
    assert [r['unconfirmed'] for r in rows] == [False] * 7 + [True]
    # Sigue contando como aplicado.
    assert rows[-1]['applied'] == D('511.84') and rows[-1]['balance'] == D('125322.96')


# ---------------------------------------------------------------------------
# Recibo
# ---------------------------------------------------------------------------


def test_recibo_misma_moneda_no_lleva_tasa(canonica):
    d = receipt_data(SalePayment.objects.get(number='PV-2025-000004'))
    assert d['rate_line'] is None
    assert d['received'] == 'US$ 3,011.84' and d['applied'] == D('3011.84')
    assert d['method'] == 'Transferencia' and d['reference'] == ''
    assert d['destination'] == 'Banco Popular · Operativa (…1234)'
    assert [(a['label'], a['amount']) for a in d['allocations']] == [
        ('Pago adicional', D('2500.00')), ('Cuota 2 / 40', D('511.84')),
    ]
    assert d['pending_after'] == D('26949.82')  # 33,473.50 − 1,000 − 2,000 − 511.84 − 3,011.84
    assert d['voided'] is False and d['void_reason'] == ''


def test_recibo_con_tasa_bcrd_y_con_tasa_editada(canonica, admin_user, cuentas):
    editada = receipt_data(SalePayment.objects.get(number='PV-2026-000002'))
    assert editada['rate_line'] == 'Tasa aplicada: 62.5000'
    assert editada['received'] == 'RD$ 31,990.00' and editada['applied'] == D('511.84')
    assert editada['pending_after'] == D('25414.30')

    ReferenceRate.objects.create(date=date(2026, 4, 2), buy=D('62.0000'), sell=D('62.5000'))
    bcrd = _pagar(canonica, admin_user, cuentas, '3125.00', date(2026, 4, 2), currency='DOP', rate='62.5000')
    assert (bcrd.rate_source, bcrd.rate_edited) == ('bcrd', False)
    assert receipt_data(bcrd)['rate_line'] == 'Tasa BCRD vigente al 02/04/2026: 62.5000'

    # Con la de referencia precargada pero cambiada a mano también es «Tasa aplicada».
    cambiada = _pagar(canonica, admin_user, cuentas, '3130.00', date(2026, 4, 2), currency='DOP', rate='62.6000')
    assert cambiada.rate_edited is True
    assert receipt_data(cambiada)['rate_line'] == 'Tasa aplicada: 62.6000'


def test_recibo_anulado_lo_dice(canonica, admin_user):
    pago = SalePayment.objects.get(number='PV-2025-000003')
    void_payment(pago, reason='Cheque <devuelto> & sin fondos', authorizer=admin_user, user=admin_user)
    pago.refresh_from_db()
    d = receipt_data(pago)
    assert d['voided'] is True and d['void_reason'] == 'Cheque <devuelto> & sin fondos'
    assert d['pending_after'] is None
    with mock.patch.object(printouts, 'Paragraph', wraps=printouts.Paragraph) as paragraph:
        pdf = render_receipt(pago, user=admin_user)
    assert pdf.startswith(b'%PDF')
    textos = [c.args[0] for c in paragraph.call_args_list]
    assert any('ANULADO' in t for t in textos)
    assert any('Cheque &lt;devuelto&gt; &amp; sin fondos' in t for t in textos)
    assert not any('<devuelto>' in t for t in textos)


def test_ningun_impreso_dice_usd_suelto(canonica, admin_user):
    pago = SalePayment.objects.get(number='PV-2026-000002')
    datos = [balance_data(canonica, today=HOY), statement_data(canonica, today=HOY), receipt_data(pago)]
    textos = list(_textos(datos))
    assert textos and not [t for t in textos if re.search(r'\b(USD|DOP)\b', t)]

    with mock.patch.object(printouts, 'Paragraph', wraps=printouts.Paragraph) as paragraph:
        render_balance(canonica, today=HOY, user=admin_user)
        render_statement(canonica, today=HOY, user=admin_user)
        render_receipt(pago, user=admin_user)
    impresos = [c.args[0] for c in paragraph.call_args_list]
    assert any('US$ 133,894.00' in t for t in impresos)
    assert any('RD$ 31,990.00' in t for t in impresos)
    assert not [t for t in impresos if re.search(r'\b(USD|DOP)\b', t)]


# ---------------------------------------------------------------------------
# Render
# ---------------------------------------------------------------------------


def test_plan_de_150_lineas_sale_en_varias_paginas(constructora_on, tenant_schema, admin_user):
    venta = _venta(admin_user, lines=_lineas(installments=144))  # 150 cobrables + entrega
    assert venta.items.exclude(kind='entrega').count() == 150
    pdf = render_balance(venta, today=HOY, user=admin_user)
    assert pdf.startswith(b'%PDF') and _paginas(pdf) >= 2
    assert _paginas(render_statement(venta, today=HOY, user=admin_user)) >= 1


def test_nombre_con_marcado_no_se_interpreta(constructora_on, tenant_schema, admin_user, cuentas):
    cliente = CustomerFactory(first_name='<b>Ana</b> & <img src="file:///etc/passwd"/>')
    venta = _venta(admin_user, customer=cliente)
    venta.unit.building.project.name = '<font color="red">Torre</font>'
    venta.unit.building.project.save()
    pago = _pagar(venta, admin_user, cuentas, '1000.00', date(2025, 9, 12), reference='<a href="x">r</a>')

    with mock.patch.object(printouts, 'Paragraph', wraps=printouts.Paragraph) as paragraph:
        render_balance(venta, today=HOY, user=admin_user)
        render_statement(venta, today=HOY, user=admin_user)
        render_receipt(pago, user=admin_user)
    textos = [c.args[0] for c in paragraph.call_args_list]
    assert any('&lt;b&gt;Ana&lt;/b&gt; &amp; &lt;img src="file:///etc/passwd"/&gt;' in t for t in textos)
    assert any('&lt;font color="red"&gt;Torre' in t for t in textos)
    assert any('&lt;a href="x"&gt;r&lt;/a&gt;' in t for t in textos)
    assert not any('<img' in t or '<font color="red"' in t or '<a ' in t for t in textos)


def _png():
    from PIL import Image

    buffer = BytesIO()
    Image.new('RGB', (40, 20), (22, 51, 0)).save(buffer, format='PNG')
    return buffer.getvalue()


def test_venta_sin_logo_ni_rnc_del_tenant_igual_imprime(canonica, admin_user, tenant):
    pago = SalePayment.objects.get(number='PV-2025-000001')
    assert not tenant.logo and not tenant.tax_id
    with mock.patch.object(printouts, 'Paragraph', wraps=printouts.Paragraph) as paragraph:
        assert render_balance(canonica, today=HOY, user=admin_user).startswith(b'%PDF')
    textos = [c.args[0] for c in paragraph.call_args_list]
    assert any('Financiera de Prueba SRL' in t for t in textos)
    assert not any('RNC' in t for t in textos)

    original = tenant.logo.name
    storage = tenant.logo.storage
    nombre = storage.save(f'tmp_printouts/{uuid.uuid4().hex}.png', ContentFile(_png()))
    try:
        # Logo que no existe o no es una imagen: imprime sin logo, sin lanzar.
        for logo in ('tenant_logos/no-existe.png', nombre.replace('.png', '.txt')):
            tenant.logo.name = logo
            assert render_balance(canonica, today=HOY, user=admin_user).startswith(b'%PDF')
        storage.save(nombre.replace('.png', '.txt'), ContentFile(b'esto no es una imagen'))
        assert render_receipt(pago, user=admin_user).startswith(b'%PDF')
        # Con un logo legible también imprime (lleva la imagen).
        tenant.logo.name = nombre
        tenant.tax_id = '1-32-00000-0'
        with mock.patch.object(printouts, 'Paragraph', wraps=printouts.Paragraph) as paragraph:
            pdf = render_statement(canonica, today=HOY, user=admin_user)
        assert pdf.startswith(b'%PDF') and b'/Subtype /Image' in pdf
        assert any('RNC 1-32-00000-0' in c.args[0] for c in paragraph.call_args_list)
    finally:
        tenant.logo.name = original
        tenant.tax_id = None
        for archivo in (nombre, nombre.replace('.png', '.txt')):
            if storage.exists(archivo):
                storage.delete(archivo)


# ---------------------------------------------------------------------------
# Rutas
# ---------------------------------------------------------------------------


def test_pdf_del_balance_responde_inline(auth_client, canonica):
    r = auth_client.get(f'{BASE}/sales/{canonica.id}/balance.pdf')
    assert r.status_code == 200 and r['Content-Type'] == 'application/pdf'
    assert r.content.startswith(b'%PDF') and r['Content-Disposition'].startswith('inline')
    assert f'filename="balance-{canonica.number}.pdf"' in r['Content-Disposition']
    assert 'no-store' in r['Cache-Control']


def test_download_1_lo_baja_como_adjunto(auth_client, canonica):
    r = auth_client.get(f'{BASE}/sales/{canonica.id}/balance.pdf', {'download': '1'})
    assert r.status_code == 200
    assert r['Content-Disposition'] == f'attachment; filename="balance-{canonica.number}.pdf"'


def test_estado_y_recibo_responden_pdf(auth_client, canonica):
    r = auth_client.get(f'{BASE}/sales/{canonica.id}/statement.pdf', {'download': '1'})
    assert r.status_code == 200 and r['Content-Type'] == 'application/pdf' and r.content.startswith(b'%PDF')
    assert r['Content-Disposition'] == f'attachment; filename="estado-{canonica.number}.pdf"'
    pago = SalePayment.objects.get(number='PV-2026-000002')
    r = auth_client.get(f'{BASE}/payments/{pago.id}/receipt.pdf')
    assert r.status_code == 200 and r['Content-Type'] == 'application/pdf' and r.content.startswith(b'%PDF')
    assert r['Content-Disposition'] == 'inline; filename="recibo-PV-2026-000002.pdf"'


def test_pdf_acepta_accept_application_pdf(auth_client, canonica):
    r = auth_client.get(f'{BASE}/sales/{canonica.id}/balance.pdf', HTTP_ACCEPT='application/pdf')
    assert r.status_code == 200 and r.content.startswith(b'%PDF')


def _cliente(user):
    client = APIClient(HTTP_HOST=HOST)
    client.force_authenticate(user=user)
    return client


def test_cajero_imprime_y_viewer_no(canonica, user_factory):
    cajero = _cliente(user_factory(role='cashier'))
    viewer = _cliente(user_factory(role='viewer'))
    pago = SalePayment.objects.get(number='PV-2025-000001')
    urls = [
        f'{BASE}/sales/{canonica.id}/balance.pdf',
        f'{BASE}/sales/{canonica.id}/statement.pdf',
        f'{BASE}/payments/{pago.id}/receipt.pdf',
    ]
    for url in urls:
        assert cajero.get(url).status_code == 200, url
        assert viewer.get(url).status_code == 403, url


def test_pdf_con_modulo_apagado_da_404(auth_client, canonica, tenant_modules):
    pago = SalePayment.objects.get(number='PV-2025-000001')
    tenant_modules(['loans'])
    for url in (
        f'{BASE}/sales/{canonica.id}/balance.pdf',
        f'{BASE}/sales/{canonica.id}/statement.pdf',
        f'{BASE}/payments/{pago.id}/receipt.pdf',
    ):
        assert auth_client.get(url).status_code == 404, url


def test_pdf_de_venta_inexistente_da_404(auth_client, constructora_on):
    otro = uuid.uuid4()
    for url in (
        f'{BASE}/sales/{otro}/balance.pdf', f'{BASE}/sales/{otro}/statement.pdf',
        f'{BASE}/payments/{otro}/receipt.pdf',
    ):
        r = auth_client.get(url)
        assert r.status_code == 404 and r['Content-Type'].startswith('application/json'), url


def test_recibo_de_pago_anulado_se_imprime(auth_client, canonica, admin_user):
    pago = SalePayment.objects.get(number='PV-2025-000003')
    void_payment(pago, reason='Error de digitación', authorizer=admin_user, user=admin_user)
    r = auth_client.get(f'{BASE}/payments/{pago.id}/receipt.pdf')
    assert r.status_code == 200 and r.content.startswith(b'%PDF')


def test_sin_n_mas_1_por_pago(auth_client, canonica, admin_user, cuentas):
    def consultas(url):
        with CaptureQueriesContext(connection) as ctx:
            assert auth_client.get(url).status_code == 200
        return len(ctx.captured_queries)

    pago = SalePayment.objects.get(number='PV-2025-000001')
    urls = [
        f'{BASE}/sales/{canonica.id}/balance.pdf', f'{BASE}/sales/{canonica.id}/statement.pdf',
        f'{BASE}/payments/{pago.id}/receipt.pdf',
    ]
    for url in urls:  # calienta lo que se cachea por proceso
        consultas(url)
    antes = [consultas(url) for url in urls]
    for dia in (1, 2, 3):
        _pagar(canonica, admin_user, cuentas, '100.00', date(2026, 4, dia))
    assert [consultas(url) for url in urls] == antes


# ---------------------------------------------------------------------------
# Ola final: B1 (nombre del tenant), B7 (ventas cerradas), B8 (textos de la tasa), B9 (errores JSON)
# ---------------------------------------------------------------------------


def _parrafos(render, *args, **kwargs):
    with mock.patch.object(printouts, 'Paragraph', wraps=printouts.Paragraph) as paragraph:
        pdf = render(*args, **kwargs)
    assert pdf.startswith(b'%PDF')
    return [c.args[0] for c in paragraph.call_args_list]


def test_business_name_cae_al_nombre_del_tenant(tenant):
    from apps.constructora.printouts import business_name

    assert business_name(tenant) == 'Financiera de Prueba SRL'
    original = tenant.business_name
    try:
        for vacio in ('', '   ', None):
            tenant.business_name = vacio
            assert business_name(tenant) == 'Financiera de Prueba'
    finally:
        tenant.business_name = original
    assert business_name(None) == ''


def test_membrete_sin_business_name_lleva_el_nombre(canonica, admin_user, tenant):
    original = tenant.business_name
    tenant.business_name = ''
    try:
        textos = _parrafos(render_balance, canonica, today=HOY, user=admin_user, tenant=tenant)
    finally:
        tenant.business_name = original
    assert 'Financiera de Prueba' in textos


def test_nota_del_pie_habla_de_la_tasa_aplicada(canonica, admin_user):
    textos = _parrafos(render_balance, canonica, today=HOY, user=admin_user)
    nota = next(t for t in textos if 'Sin interés ni mora' in t)
    assert 'pagos en RD$ convertidos a la tasa aplicada en cada pago' in nota
    assert 'tasa del día del pago' not in nota


def test_venta_cancelada_no_tiene_atrasos(canonica, admin_user):
    assert balance_data(canonica, today=HOY)['summary']['overdue_count'] == 1
    cancel_sale(canonica, reason='Desistió', user=admin_user)
    canonica.refresh_from_db()
    d = balance_data(canonica, today=HOY)
    assert d['cancelled'] is True and d['delivered'] is False
    assert not [r for r in d['rows'] if r['status'] == 'Atrasado']
    assert d['summary']['overdue_count'] == 0 and d['summary']['overdue_amount'] == D('0')
    assert d['summary']['next'] is None
    e = statement_data(canonica, today=HOY)
    assert e['cancelled'] is True
    assert not [u for u in e['upcoming'] if u['overdue']]


def test_impresos_de_venta_cancelada_llevan_la_marca(canonica, admin_user):
    cancel_sale(canonica, reason='Desistió', user=admin_user)
    canonica.refresh_from_db()
    for render in (render_balance, render_statement):
        textos = _parrafos(render, canonica, today=HOY, user=admin_user)
        assert any('VENTA CANCELADA' in t for t in textos), render.__name__
        assert any('Motivo: Desistió' in t for t in textos), render.__name__


def test_venta_viva_no_lleva_marca_de_cancelada(canonica, admin_user):
    for render in (render_balance, render_statement):
        textos = _parrafos(render, canonica, today=HOY, user=admin_user)
        assert not any('CANCELADA' in t for t in textos)
    assert balance_data(canonica, today=HOY)['cancelled'] is False


@pytest.fixture
def entregada(canonica, admin_user, cuentas):
    _pagar(canonica, admin_user, cuentas, '25414.30', date(2026, 4, 5))
    canonica.refresh_from_db()
    assert canonica.status == 'inicial_saldado'
    mark_delivered(canonica, admin_user)
    canonica.refresh_from_db()
    assert canonica.status == 'entregada'
    return canonica


def test_venta_entregada_no_suma_la_entrega_como_deuda(entregada):
    s = statement_data(entregada, today=HOY)
    assert s['delivered'] is True and s['cancelled'] is False
    assert s['summary']['pending'] == D('0.00')
    assert s['summary']['total_balance'] == D('0.00')  # sin los 100,420.50 de la entrega
    assert balance_data(entregada, today=HOY)['delivered'] is True


def test_estado_de_venta_entregada(entregada, admin_user):
    textos = _parrafos(render_statement, entregada, today=HOY, user=admin_user)
    assert 'UNIDAD ENTREGADA' in textos and 'SALDO TOTAL' not in textos
    assert any('US$ 100,420.50 · entregada' in t for t in textos)
    assert not any('Saldo total =' in t for t in textos)
    textos = _parrafos(render_balance, entregada, today=HOY, user=admin_user)
    assert any('US$ 100,420.50 · entregada' in t for t in textos)


def test_estado_de_venta_viva_explica_el_saldo_total(canonica, admin_user):
    textos = _parrafos(render_statement, canonica, today=HOY, user=admin_user)
    assert 'SALDO TOTAL' in textos
    assert any('Saldo total = lo que falta del inicial' in t for t in textos)
    assert not any('· entregada' in t for t in textos)


def test_errores_de_pdf_con_accept_pdf_salen_como_json(auth_client, canonica, user_factory):
    otro = uuid.uuid4()
    r = auth_client.get(f'{BASE}/sales/{otro}/balance.pdf', HTTP_ACCEPT='application/pdf')
    assert r.status_code == 404
    assert r['Content-Type'].startswith('application/json')
    assert 'detail' in r.json()
    viewer = _cliente(user_factory(role='viewer'))
    r = viewer.get(f'{BASE}/sales/{canonica.id}/statement.pdf', HTTP_ACCEPT='application/pdf')
    assert r.status_code == 403 and r['Content-Type'].startswith('application/json')
    assert r.json()['required_permission'] == 'constructora.sales.view'
    r = viewer.get(f'{BASE}/payments/{otro}/receipt.pdf', HTTP_ACCEPT='application/pdf')
    assert r.status_code == 403 and r['Content-Type'].startswith('application/json')


# ---------------------------------------------------------------------------
# Tickets de 80 mm
# ---------------------------------------------------------------------------
def _ticket_texto(pdf: bytes) -> str:
    from pypdf import PdfReader

    from apps.core.tests.printing_utils import pdf_text

    lector = PdfReader(BytesIO(pdf))
    assert len(lector.pages) == 1
    assert abs(float(lector.pages[0].mediabox.width) - 226.8) <= 1  # 80 mm
    return pdf_text(pdf)


def test_recibo_en_ticket_trae_las_cifras_del_recibo(canonica, admin_user):
    pago = SalePayment.objects.get(number='PV-2025-000004')
    texto = _ticket_texto(printouts.render_receipt_ticket(pago, user=admin_user))
    assert 'RECIBO DE PAGO' in texto.upper() and pago.number in texto
    assert 'US$ 3,011.84' in texto and 'US$ 26,949.82' in texto
    assert 'Cuota 2 / 40' in texto and 'US$ 511.84' in texto
    assert canonica.number in texto and canonica.customer.get_full_name() in texto
    assert 'Firma del cliente' in texto
    assert 'ANULADO' not in texto and 'None' not in texto and 'USD' not in texto


def test_recibo_en_ticket_con_conversion_y_anulado(canonica, admin_user):
    pago = SalePayment.objects.filter(amount_currency='DOP').get()
    texto = _ticket_texto(printouts.render_receipt_ticket(pago, user=admin_user))
    assert 'RD$ 31,990.00' in texto and 'Tasa aplicada: 62.5000' in texto

    void_payment(pago, user=admin_user, reason='Cheque devuelto', authorizer=admin_user)
    pago.refresh_from_db()
    texto = _ticket_texto(printouts.render_receipt_ticket(pago, user=admin_user))
    assert 'ANULADO' in texto and 'Cheque devuelto' in texto
    assert 'Falta del inicial' not in texto


def test_balance_en_ticket(canonica, admin_user):
    hoy = date(2026, 3, 10)
    resumen = balance_data(canonica, today=hoy)['summary']
    texto = _ticket_texto(printouts.render_balance_ticket(canonica, today=hoy, user=admin_user))
    assert 'CONSULTA DE BALANCE' in texto.upper() and canonica.number in texto
    assert printouts.fmt_money(resumen['paid'], 'USD') in texto
    assert printouts.fmt_money(resumen['pending'], 'USD') in texto
    assert 'PRÓXIMOS PAGOS' in texto and 'Este ticket no es un recibo' in texto
    assert 'None' not in texto and 'USD' not in texto


def test_formato_ticket_por_la_ruta(auth_client, canonica):
    pago = canonica.payments.first()
    for ruta in (f'{BASE}/sales/{canonica.id}/balance.pdf', f'{BASE}/payments/{pago.id}/receipt.pdf'):
        r = auth_client.get(f'{ruta}?formato=ticket')
        assert r.status_code == 200 and r['Content-Type'] == 'application/pdf'
        _ticket_texto(r.content)
        assert auth_client.get(f'{ruta}?formato=carta').status_code == 200
        assert auth_client.get(f'{ruta}?formato=a4').status_code == 400
