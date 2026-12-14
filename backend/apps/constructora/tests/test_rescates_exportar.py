"""Plan 3b, tarea 6: exportar ventas, prospectos y comisiones a CSV; crédito de la tasa opcional."""
import csv
import io
from datetime import date, timedelta
from decimal import Decimal as D

import pytest
from django.core.cache import cache
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.constructora import exports
from apps.constructora.models import (
    ConstructoraSettings,
    Lead,
    PlanItem,
    SalePayment,
    SellerProfile,
)
from apps.constructora.printouts import receipt_data, render_receipt
from apps.core.models import ReferenceRate
from tests.factories import CustomerFactory, LeadFactory, ProjectFactory

from .test_commissions import BASE, _cliente, _cuenta, _ganada, _hoy, _pagar, _venta
from .test_payments import _nueva_venta
from .test_rescates_ventas import _texto_pdf

CSV_TYPE = 'text/csv; charset=utf-8'


@pytest.fixture(autouse=True)
def _cache_limpia():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def admin(constructora_on, tenant_schema, admin_user):
    return admin_user


def _ajustes(**campos):
    obj, _ = ConstructoraSettings.objects.get_or_create(singleton=1)
    for campo, valor in campos.items():
        setattr(obj, campo, valor)
    obj.save()
    return obj


def _leer(respuesta):
    """Cuerpo CSV → lista de dicts por cabecera; comprueba tipo, BOM y nombre de archivo."""
    assert respuesta.status_code == 200, respuesta.content
    assert respuesta['Content-Type'] == CSV_TYPE
    texto = respuesta.content.decode('utf-8')
    assert texto.startswith('﻿')
    return list(csv.DictReader(io.StringIO(texto.lstrip('﻿'))))


def _nombre(respuesta, base):
    assert respuesta['Content-Disposition'] == f'attachment; filename="{base}-{timezone.localdate().isoformat()}.csv"'


# ---------------------------------------------------------------------------
# Ventas
# ---------------------------------------------------------------------------


def test_exportar_ventas_columnas_montos_y_moneda(auth_client, admin):
    venta = _venta(admin)
    r = auth_client.get(f'{BASE}/sales/export/')
    filas = _leer(r)
    _nombre(r, 'ventas')
    assert list(filas[0]) == exports.SALE_HEADERS
    fila = filas[0]
    assert fila['Número'] == venta.number and fila['Precio'] == '133894.00' and fila['Moneda'] == 'USD'
    assert fila['Estado'] == 'Separada' and fila['Fecha de separación'] == '2026-06-01'
    assert fila['Tipo de vendedor'] == 'De la oficina' and fila['Co-comprador'] == ''
    assert fila['Documento'] == venta.customer.id_number


def test_exportar_ventas_coincide_con_la_lista(auth_client, admin):
    """Pagado, pendiente, atraso, cuotas atrasadas y próxima fecha salen igual que en la lista."""
    venta = _venta(admin)
    _pagar(venta, admin, '1000.00')
    vencida = venta.items.filter(kind='cuota').order_by('order').first()
    PlanItem.objects.filter(pk=vencida.pk).update(due_date=_hoy() - timedelta(days=40))
    lista = auth_client.get(f'{BASE}/sales/').json()['results'][0]
    assert lista['overdue_count'] >= 1 and D(lista['paid_total']) > 0
    fila = _leer(auth_client.get(f'{BASE}/sales/export/'))[0]
    assert fila['Pagado'] == lista['paid_total']
    assert fila['Pendiente del inicial'] == lista['pending_total']
    assert fila['Atrasado'] == lista['overdue_amount']
    assert fila['Cuotas atrasadas'] == str(lista['overdue_count'])
    assert fila['Próxima fecha'] == (lista['next_due_date'] or '')


def test_exportar_ventas_respeta_filtros_y_busqueda(auth_client, admin):
    a, b = _venta(admin), _venta(admin)
    b.status = 'cancelada'
    b.save(update_fields=['status'])
    assert {f['Número'] for f in _leer(auth_client.get(f'{BASE}/sales/export/'))} == {a.number, b.number}
    assert [f['Número'] for f in _leer(auth_client.get(f'{BASE}/sales/export/?status=cancelada'))] == [b.number]
    proyecto = a.unit.building.project_id
    assert [f['Número'] for f in _leer(auth_client.get(f'{BASE}/sales/export/?unit__building__project={proyecto}'))] == [a.number]
    assert [f['Número'] for f in _leer(auth_client.get(f'{BASE}/sales/export/?search={a.number}'))] == [a.number]
    assert _leer(auth_client.get(f'{BASE}/sales/export/?hold=expired')) == []
    assert auth_client.get(f'{BASE}/sales/export/?hold=raro').status_code == 400


def test_exportar_ventas_tipo_de_vendedor_externo_y_cocomprador(auth_client, admin, user_factory):
    externo = user_factory(role='manager')
    SellerProfile.objects.create(user=externo, kind='externo')
    venta = _venta(admin, seller=externo)
    venta.co_buyer = CustomerFactory(first_name='Luis', last_name='Gómez')
    venta.save(update_fields=['co_buyer'])
    fila = _leer(auth_client.get(f'{BASE}/sales/export/'))[0]
    assert fila['Tipo de vendedor'] == 'Externo' and fila['Co-comprador'] == 'Luis Gómez'


def test_exportar_ventas_sin_permiso(constructora_on, tenant_schema, user_factory):
    sin_permiso = _cliente(user_factory(role='collector'))
    assert sin_permiso.get(f'{BASE}/sales/export/').status_code == 403


def test_formulas_se_prefijan(auth_client, admin):
    venta = _venta(admin)
    venta.customer.first_name = '=HYPERLINK("http://x.do","clic")'
    venta.customer.save()
    fila = _leer(auth_client.get(f'{BASE}/sales/export/'))[0]
    assert fila['Comprador'].startswith("'=HYPERLINK(")


@pytest.mark.parametrize('valor', ['=1+1', '+5', '-2', '@x', '\tx', '\rx'])
def test_celda_prefija_todas_las_formulas(valor):
    assert exports._cell(valor) == f"'{valor}"
    assert exports._cell('normal') == 'normal' and exports._cell(None) == '' and exports._cell(D('5')) == '5.00'


def test_tope_de_filas(auth_client, admin, monkeypatch):
    _venta(admin), _venta(admin), _venta(admin)
    monkeypatch.setattr(exports, 'MAX_ROWS', 2)
    r = auth_client.get(f'{BASE}/sales/export/')
    assert r.status_code == 400 and r.json()['code'] == 'demasiadas_filas'
    assert 'filtra para exportar' in r.json()['detail']
    monkeypatch.setattr(exports, 'MAX_ROWS', 3)
    assert len(_leer(auth_client.get(f'{BASE}/sales/export/'))) == 3


def _consultas(client, url):
    with CaptureQueriesContext(connection) as ctx:
        assert client.get(url).status_code == 200
    return len(ctx)


def test_ventas_sin_consultas_por_fila(auth_client, admin):
    _venta(admin)
    uno = _consultas(auth_client, f'{BASE}/sales/export/')
    _venta(admin), _venta(admin)
    assert _consultas(auth_client, f'{BASE}/sales/export/') == uno


# ---------------------------------------------------------------------------
# Prospectos
# ---------------------------------------------------------------------------


def test_exportar_prospectos(auth_client, admin):
    proyecto = ProjectFactory(name='Gabriela III')
    LeadFactory(project=proyecto, name='=cmd|calc', phone='+18295550142', status=Lead.Status.NUEVO)
    otro = LeadFactory(project=proyecto, name='Ana Pérez', status=Lead.Status.DESCARTADO, discard_reason='No contesta',
                       assigned_to=admin)
    r = auth_client.get(f'{BASE}/leads/export/')
    filas = _leer(r)
    _nombre(r, 'prospectos')
    assert list(filas[0]) == exports.LEAD_HEADERS and len(filas) == 2
    por_nombre = {f['Nombre']: f for f in filas}
    assert "'=cmd|calc" in por_nombre
    ana = por_nombre['Ana Pérez']
    assert ana['Estado'] == 'Descartado' and ana['Motivo de descarte'] == 'No contesta'
    assert ana['Proyecto'] == 'Gabriela III' and ana['Lo atiende'] == admin.get_full_name()
    assert ana['Llegó'] == timezone.localtime(otro.created_at).date().isoformat()
    filtrado = _leer(auth_client.get(f'{BASE}/leads/export/?status=descartado'))
    assert [f['Nombre'] for f in filtrado] == ['Ana Pérez']
    assert [f['Nombre'] for f in _leer(auth_client.get(f'{BASE}/leads/export/?search=Ana'))] == ['Ana Pérez']


def test_exportar_prospectos_con_varios_estados(auth_client, admin):
    proyecto = ProjectFactory()
    LeadFactory(project=proyecto, name='Nuevo Uno', status=Lead.Status.NUEVO)
    LeadFactory(project=proyecto, name='Contactado Dos', status=Lead.Status.CONTACTADO)
    LeadFactory(project=proyecto, name='Descartado Tres', status=Lead.Status.DESCARTADO, discard_reason='x')
    abiertos = _leer(auth_client.get(f'{BASE}/leads/export/?status=nuevo,contactado'))
    assert sorted(f['Nombre'] for f in abiertos) == ['Contactado Dos', 'Nuevo Uno']
    lista = auth_client.get(f'{BASE}/leads/?status=nuevo,contactado').json()
    assert lista['count'] == 2
    assert auth_client.get(f'{BASE}/leads/?status=nuevo').json()['count'] == 1


def test_prospectos_sin_permiso_y_sin_consultas_por_fila(auth_client, admin, user_factory):
    assert _cliente(user_factory(role='cashier')).get(f'{BASE}/leads/export/').status_code == 403
    proyecto = ProjectFactory()
    LeadFactory(project=proyecto, assigned_to=admin)
    uno = _consultas(auth_client, f'{BASE}/leads/export/')
    for _ in range(2):
        LeadFactory(project=proyecto, assigned_to=admin)
    assert _consultas(auth_client, f'{BASE}/leads/export/') == uno


# ---------------------------------------------------------------------------
# Comisiones
# ---------------------------------------------------------------------------


def test_exportar_comisiones(auth_client, admin, user_factory):
    externo = user_factory(role='manager')
    SellerProfile.objects.create(user=externo, kind='externo')
    venta = _venta(admin, seller=externo)
    r = auth_client.get(f'{BASE}/commissions/export/')
    filas = _leer(r)
    _nombre(r, 'comisiones')
    assert list(filas[0]) == exports.COMMISSION_HEADERS and len(filas) == 1
    fila = filas[0]
    assert fila['Venta'] == venta.number and fila['Tipo de vendedor'] == 'Externo'
    assert fila['Moneda'] == 'USD' and fila['Precio'] == '133894.00' and fila['Comisión'] == '2677.88'
    assert fila['Regla'] == '2.00 % del precio' and fila['Estado'] == 'Pendiente'
    assert fila['Ganada el'] == '' and fila['Pagada el'] == ''


def test_comisiones_filtros_de_la_lista(auth_client, admin, user_factory):
    externo = user_factory(role='manager')
    SellerProfile.objects.create(user=externo, kind='externo')
    ext = _venta(admin, seller=externo, reservation_date=date(2026, 3, 1))
    ofi = _venta(admin, reservation_date=date(2026, 6, 1))
    url = f'{BASE}/commissions/export/'
    assert [f['Venta'] for f in _leer(auth_client.get(f'{url}?seller_kind=externo'))] == [ext.number]
    assert [f['Venta'] for f in _leer(auth_client.get(f'{url}?seller_kind=oficina'))] == [ofi.number]
    assert [f['Venta'] for f in _leer(auth_client.get(f'{url}?from=2026-05-01'))] == [ofi.number]
    assert [f['Venta'] for f in _leer(auth_client.get(f'{url}?to=2026-04-01'))] == [ext.number]
    proyecto = ofi.unit.building.project_id
    assert [f['Venta'] for f in _leer(auth_client.get(f'{url}?project={proyecto}'))] == [ofi.number]
    assert [f['Venta'] for f in _leer(auth_client.get(f'{url}?seller={ext.seller_id}'))] == [ext.number]
    assert auth_client.get(f'{url}?seller_kind=raro').status_code == 400


def test_comisiones_sin_commissions_view_403_y_sin_consultas_por_fila(auth_client, admin, user_factory):
    assert _cliente(user_factory(role='cashier')).get(f'{BASE}/commissions/export/').status_code == 403
    _venta(admin)
    uno = _consultas(auth_client, f'{BASE}/commissions/export/')
    _venta(admin), _venta(admin)
    assert _consultas(auth_client, f'{BASE}/commissions/export/') == uno


def test_comision_ganada_y_pagada_salen_con_fechas(auth_client, admin):
    venta = _venta(admin)
    comision = _ganada(venta, admin)
    fila = _leer(auth_client.get(f'{BASE}/commissions/export/'))[0]
    assert fila['Estado'] == 'Ganada'
    assert fila['Ganada el'] == timezone.localtime(comision.earned_at).date().isoformat()


# ---------------------------------------------------------------------------
# Crédito de la tasa
# ---------------------------------------------------------------------------


def _pago_dop(venta, admin, *, tasa_referencia='62.5000', tasa=None):
    """Pago en RD$ a una venta en US$: con la de referencia, o con `tasa` escrita a mano."""
    from djmoney.money import Money

    from apps.constructora.payments import register_payment

    ReferenceRate.objects.get_or_create(date=_hoy(), defaults={'buy': D('62.0000'), 'sell': D(tasa_referencia)})
    return register_payment(
        sale=venta, amount=Money(D('6250.00'), 'DOP'), date=_hoy(), method='transfer', destination='banco',
        bank_account=_cuenta('DOP'), reference='', rate=D(tasa or tasa_referencia), item_ids=None, user=admin,
    )


def _texto_recibo(pago, admin):
    return _texto_pdf(render_receipt(pago, user=admin))


def test_recibo_con_tasa_de_referencia_lleva_el_credito_por_defecto(admin):
    pago = _pago_dop(_nueva_venta(admin), admin)
    assert (pago.rate_source, pago.rate_edited) == ('bcrd', False)
    assert 'Tasa: Divisa' in _texto_recibo(pago, admin)
    assert receipt_data(pago)['credit_line']


@pytest.mark.parametrize('encendido', [True, False])
def test_recibo_con_tasa_puesta_a_mano_nunca_lleva_el_credito(admin, encendido):
    """Una tasa escrita a mano no se atribuye a Divisa, diga lo que diga el ajuste viejo."""
    pago = _pago_dop(_nueva_venta(admin), admin, tasa='63.0000')
    _ajustes(show_rate_credit=encendido)
    assert pago.rate_edited is True
    assert 'Tasa: Divisa' not in _texto_recibo(pago, admin)
    assert receipt_data(pago)['credit_line'] is None


@pytest.mark.parametrize('encendido', [True, False])
def test_recibo_y_today_con_tasa_de_divisa_siempre_llevan_el_credito(admin, auth_client, encendido):
    pago = _pago_dop(_nueva_venta(admin), admin)
    _ajustes(show_rate_credit=encendido)
    assert 'Tasa: Divisa' in _texto_recibo(pago, admin)
    hoy = auth_client.get(f'{BASE}/exchange-rates/today/').json()['rate']
    assert hoy['credit'] == {'label': 'Tasa: Divisa', 'url': 'https://divisa.do'}


@pytest.mark.parametrize('encendido', [True, False])
def test_today_con_la_tasa_manual_del_dia_no_lleva_el_credito(admin, auth_client, encendido):
    from apps.constructora.models import ExchangeRate

    _ajustes(show_rate_credit=encendido)
    ExchangeRate.objects.create(date=_hoy(), pair='USD/DOP', buy=D('62'), sell=D('63'))
    hoy = auth_client.get(f'{BASE}/exchange-rates/today/').json()['rate']
    assert hoy['source'] == 'manual' and 'credit' not in hoy


def test_pago_sin_conversion_nunca_muestra_credito(admin):
    venta = _nueva_venta(admin, currency='USD')
    pago = _pagar(venta, admin, '1000.00')
    assert pago.rate_source == SalePayment.RateSource.NONE
    assert receipt_data(pago)['credit_line'] is None
    assert 'Tasa: Divisa' not in _texto_recibo(pago, admin)


def test_credit_visible_regla():
    """Sólo la tasa que vino de Divisa sin tocar; `show_rate_credit` ya no decide nada."""
    from apps.constructora.rates import credit_visible

    assert credit_visible('bcrd', False)
    assert not credit_visible('bcrd', True)
    assert not credit_visible('manual', True) and not credit_visible('manual', False)
    assert not credit_visible('none', False)


def test_ajuste_show_rate_credit_se_guarda_y_se_audita(admin, auth_client):
    from apps.audit.models import AuditLog

    r = auth_client.get(f'{BASE}/settings/')
    assert r.json()['show_rate_credit'] is True
    r = auth_client.patch(f'{BASE}/settings/', {'show_rate_credit': False}, format='json')
    assert r.status_code == 200 and r.json()['show_rate_credit'] is False
    log = AuditLog.objects.filter(action='config_change', model_name='ConstructoraSettings').latest('timestamp')
    assert 'show_rate_credit' in log.changes
