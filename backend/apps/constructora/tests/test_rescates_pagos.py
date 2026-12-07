"""Plan 3b, tarea 1: Zelle, comprobante adjunto del pago, monedas aceptadas y reglas de aplicación."""
from datetime import date
from decimal import Decimal as D

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from djmoney.money import Money
from rest_framework.test import APIClient

from apps.audit.models import AuditLog
from apps.cashbox.models import BankAccount, BankMovement, CashMovement
from apps.constructora.models import ConstructoraSettings, ExchangeRate, SalePayment
from apps.constructora.plan import build_plan
from apps.constructora.printouts import receipt_data, render_receipt
from apps.constructora.sales import create_sale
from apps.core.models import ReferenceRate
from tests.factories import BuildingFactory, CustomerFactory, ProjectFactory, UnitFactory

BASE = '/api/constructora'
HOST = 'tenant.test.localhost'
PDF = b'%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n'
PNG = b'\x89PNG\r\n\x1a\n' + b'0' * 64


def _hoy():
    return timezone.localdate()


def _nueva_venta(user, currency):
    lineas = build_plan(
        price=D('133894.00'), initial_pct=D('25'), reservation=D('1000'), signing=D('2000'),
        extras=[(date(2027, 6, 15), D('5000')), (date(2027, 12, 15), D('5000'))],
        installments=40, first_due=date(2026, 9, 30), reservation_date=date(2026, 6, 1),
        signing_date=date(2026, 8, 1), delivery_date=date(2029, 1, 31),
    )
    proyecto = ProjectFactory(currency=currency)
    unidad = UnitFactory(building=BuildingFactory(project=proyecto), list_price=D('133894.00'))
    return create_sale(
        customer=CustomerFactory(), unit=unidad, seller=user, agreed_price=D('133894.00'),
        initial_pct=D('25'), lines=lineas, reservation_date=date(2026, 6, 1), user=user,
    )


@pytest.fixture
def venta(constructora_on, tenant_schema, admin_user):
    """Venta en un proyecto en US$."""
    return _nueva_venta(admin_user, 'USD')


@pytest.fixture
def venta_rd(constructora_on, tenant_schema, admin_user):
    return _nueva_venta(admin_user, 'DOP')


@pytest.fixture
def cuenta_usd(tenant_schema):
    return BankAccount.objects.create(
        bank_name='Banco Popular', name='Operativa US$', number_last4='1234', currency='USD',
    )


@pytest.fixture
def cuenta_dop(tenant_schema):
    return BankAccount.objects.create(
        bank_name='Banco Popular', name='Operativa RD$', number_last4='9876', currency='DOP',
    )


@pytest.fixture
def tasa_bcrd(tenant_schema):
    return ReferenceRate.objects.create(date=_hoy(), buy=D('60.6460'), sell=D('61.1019'))


@pytest.fixture(autouse=True)
def media_temporal(settings, tmp_path):
    settings.MEDIA_ROOT = str(tmp_path / 'media')


def _zelle(cuenta, **extra):
    return {
        'amount': '500.00', 'currency': 'USD', 'method': 'zelle', 'destination': 'banco',
        'bank_account': str(cuenta.pk), 'date': _hoy().isoformat(), **extra,
    }


def _post(client, venta, cuerpo, **kwargs):
    return client.post(f'{BASE}/sales/{venta.pk}/payments/', cuerpo, **kwargs)


def _ajustes(**campos):
    obj, _ = ConstructoraSettings.objects.get_or_create(singleton=1)
    for campo, valor in campos.items():
        setattr(obj, campo, valor)
    obj.save()


def _pdf(nombre='comprobante.pdf', contenido=PDF):
    return SimpleUploadedFile(nombre, contenido, content_type='application/pdf')


# ---------------------------------------------------------------------------
# Zelle
# ---------------------------------------------------------------------------


def test_zelle_al_banco_crea_movimiento_y_queda_por_confirmar(auth_client, venta, cuenta_usd):
    r = _post(auth_client, venta, _zelle(cuenta_usd, reference='ZEL-77'), format='json')
    assert r.status_code == 201, r.json()
    assert r.json()['method'] == 'zelle'
    pago = SalePayment.objects.get(pk=r.json()['id'])
    assert pago.deposit_confirmed is False
    mov = pago.bank_movement
    assert (mov.account, mov.movement_type, mov.confirmed) == (cuenta_usd, 'inflow', False)
    assert mov.amount == Money(D('500.00'), 'USD')
    assert not CashMovement.objects.exists()
    auth_client.post(f'{BASE}/payments/{pago.pk}/confirm-deposit/', format='json')
    pago.refresh_from_db()
    assert pago.deposit_confirmed is True


def test_zelle_a_caja_da_400_y_no_crea_nada(auth_client, venta_rd):
    r = _post(
        auth_client, venta_rd,
        {'amount': '500.00', 'currency': 'DOP', 'method': 'zelle', 'destination': 'caja'}, format='json',
    )
    assert r.status_code == 400
    assert r.json()['code'] == 'zelle_destino'
    assert not SalePayment.objects.exists() and not CashMovement.objects.exists()


def test_recibo_de_un_pago_zelle_dice_zelle(auth_client, venta, cuenta_usd, admin_user):
    r = _post(auth_client, venta, _zelle(cuenta_usd), format='json')
    pago = SalePayment.objects.get(pk=r.json()['id'])
    assert 'Zelle' in receipt_data(pago)['method']
    assert render_receipt(pago, user=admin_user).startswith(b'%PDF')
    resp = auth_client.get(f'{BASE}/payments/{pago.pk}/receipt.pdf')
    assert resp.status_code == 200


# ---------------------------------------------------------------------------
# Comprobante
# ---------------------------------------------------------------------------


def test_alta_multipart_con_comprobante_pdf_lo_guarda(auth_client, venta, cuenta_usd):
    r = _post(auth_client, venta, {**_zelle(cuenta_usd), 'voucher': _pdf()}, format='multipart')
    assert r.status_code == 201, r.json()
    data = r.json()
    assert data['has_voucher'] is True
    assert data['voucher_name'] == 'comprobante.pdf'
    assert 'voucher' not in data and 'media' not in str(data)  # nunca la URL del medio
    pago = SalePayment.objects.get(pk=data['id'])
    assert pago.voucher and pago.voucher.name.endswith('/comprobante.pdf')
    log = AuditLog.objects.get(model_name='SalePayment', object_id=str(pago.pk), action='create')
    assert log.extra_data['has_voucher'] is True


def test_alta_multipart_como_la_manda_el_frontend_decimales_texto_e_item_ids_repetido(auth_client, venta, cuenta_usd):
    """El formulario manda todo como texto de formulario: tasa con 4 decimales, `item_ids` repetido en el orden
    elegido (primero lo elegido, luego lo demás por fecha) y el comprobante. El monto abarca las dos cuotas
    elegidas: el reparto prueba que se leyeron las dos claves y en ese orden."""
    cuotas = [i for i in venta.items.order_by('due_date', 'order') if i.kind == 'cuota'][:3]
    ids = [str(i.pk) for i in cuotas]
    ExchangeRate.objects.create(date=_hoy(), pair='USD/DOP', buy=D('61.1000'), sell=D('62.8500'))
    cuenta_dop = BankAccount.objects.create(bank_name='Banco Popular', name='Operativa RD$', number_last4='4471', currency='DOP')
    primera, segunda = cuotas[2].pending.amount, cuotas[0].pending.amount
    pesos = ((primera + segunda / 2) * D('62.85')).quantize(D('0.01'))
    cuerpo = {
        'amount': str(pesos), 'currency': 'DOP', 'rate': '62.8500', 'method': 'transfer', 'destination': 'banco',
        'bank_account': str(cuenta_dop.pk), 'reference': 'TRF 1', 'item_ids': [ids[2], ids[0]], 'voucher': _pdf(),
    }
    r = _post(auth_client, venta, cuerpo, format='multipart')
    assert r.status_code == 201, r.json()
    data = r.json()
    assert D(data['rate']) == D('62.85') and data['converted_currency'] == 'USD'
    aplicado = D(data['converted_amount'])
    assert [(a['item'], D(a['amount'])) for a in data['allocations']] == [
        (ids[2], primera), (ids[0], aplicado - primera),
    ]
    assert 0 < aplicado - primera < segunda
    assert data['has_voucher'] is True


def test_alta_json_sigue_igual_y_sin_comprobante(auth_client, venta, cuenta_usd):
    r = _post(auth_client, venta, _zelle(cuenta_usd), format='json')
    assert r.status_code == 201
    assert (r.json()['has_voucher'], r.json()['voucher_name']) == (False, None)


@pytest.mark.parametrize('archivo', [
    SimpleUploadedFile('virus.exe', b'MZ' + b'0' * 50),
    SimpleUploadedFile('falso.pdf', b'esto no es un pdf'),
    SimpleUploadedFile('enorme.pdf', PDF + b'0' * (10 * 1024 * 1024 + 1)),
], ids=['exe', 'pdf-sin-firma', 'mas-de-10-mb'])
def test_comprobante_invalido_da_400_y_no_crea_el_pago(auth_client, venta, cuenta_usd, archivo):
    r = _post(auth_client, venta, {**_zelle(cuenta_usd), 'voucher': archivo}, format='multipart')
    assert r.status_code == 400
    assert r.json()['code'] == 'comprobante_invalido'
    assert not SalePayment.objects.exists() and not BankMovement.objects.exists()


@pytest.fixture
def pago_con_comprobante(auth_client, venta, cuenta_usd):
    r = _post(auth_client, venta, {**_zelle(cuenta_usd), 'voucher': _pdf()}, format='multipart')
    return SalePayment.objects.get(pk=r.json()['id'])


def test_descargar_comprobante_exige_sesion_y_permiso(
    pago_con_comprobante, auth_client, user_factory,
):
    url = f'{BASE}/payments/{pago_con_comprobante.pk}/voucher/'
    anonimo = APIClient(HTTP_HOST=HOST)
    assert anonimo.get(url).status_code == 401
    sin_permiso = APIClient(HTTP_HOST=HOST)
    sin_permiso.force_authenticate(user=user_factory(role='collector'))
    assert sin_permiso.get(url).status_code == 403
    r = auth_client.get(url)
    assert r.status_code == 200
    assert b''.join(r.streaming_content) == PDF
    assert r['Content-Type'] == 'application/pdf'
    assert r['Content-Disposition'].startswith('inline;')
    assert r['X-Content-Type-Options'] == 'nosniff'


def test_pago_sin_comprobante_da_404(auth_client, venta, cuenta_usd):
    r = _post(auth_client, venta, _zelle(cuenta_usd), format='json')
    resp = auth_client.get(f"{BASE}/payments/{r.json()['id']}/voucher/")
    assert resp.status_code == 404 and resp.json()['code'] == 'sin_comprobante'


def test_reemplazar_y_borrar_el_comprobante(pago_con_comprobante, auth_client, django_capture_on_commit_callbacks):
    pago = pago_con_comprobante
    url = f'{BASE}/payments/{pago.pk}/voucher/'
    viejo = pago.voucher.name
    nuevo = SimpleUploadedFile('captura.png', PNG, content_type='image/png')
    with django_capture_on_commit_callbacks(execute=True):
        r = auth_client.post(url, {'voucher': nuevo}, format='multipart')
    assert r.status_code == 200, r.json()
    assert r.json()['voucher_name'] == 'captura.png'
    pago.refresh_from_db()
    assert pago.voucher.name != viejo and not pago.voucher.storage.exists(viejo)
    assert b''.join(auth_client.get(url).streaming_content) == PNG
    assert AuditLog.objects.filter(model_name='SalePayment', object_id=str(pago.pk), action='update').exists()

    with django_capture_on_commit_callbacks(execute=True):
        r = auth_client.delete(url)
    assert r.status_code == 200
    assert (r.json()['has_voucher'], r.json()['voucher_name']) == (False, None)
    pago.refresh_from_db()
    assert not pago.voucher
    assert auth_client.get(url).status_code == 404
    assert auth_client.delete(url).status_code == 400


def test_subir_un_comprobante_invalido_conserva_el_anterior(pago_con_comprobante, auth_client):
    url = f'{BASE}/payments/{pago_con_comprobante.pk}/voucher/'
    r = auth_client.post(url, {'voucher': SimpleUploadedFile('a.exe', b'MZ')}, format='multipart')
    assert r.status_code == 400 and r.json()['code'] == 'comprobante_invalido'
    assert b''.join(auth_client.get(url).streaming_content) == PDF


def test_pago_anulado_no_admite_subir_ni_quitar(pago_con_comprobante, auth_client):
    SalePayment.objects.filter(pk=pago_con_comprobante.pk).update(status='anulado')
    url = f'{BASE}/payments/{pago_con_comprobante.pk}/voucher/'
    r = auth_client.post(url, {'voucher': _pdf('otro.pdf')}, format='multipart')
    assert r.status_code == 400 and r.json()['code'] == 'ya_anulado'
    r = auth_client.delete(url)
    assert r.status_code == 400 and r.json()['code'] == 'ya_anulado'
    assert auth_client.get(url).status_code == 200  # verlo sí


# ---------------------------------------------------------------------------
# Monedas aceptadas
# ---------------------------------------------------------------------------


def test_moneda_no_aceptada_se_rechaza_pero_la_de_la_venta_siempre_pasa(
    auth_client, venta, venta_rd, cuenta_usd, cuenta_dop, tasa_bcrd,
):
    _ajustes(accepted_currencies=['USD'])
    # Pago en RD$ a una venta en US$: no aceptada.
    r = _post(
        auth_client, venta,
        {'amount': '61101.90', 'currency': 'DOP', 'method': 'transfer', 'destination': 'banco',
         'bank_account': str(cuenta_dop.pk), 'rate': '61.1019'}, format='json',
    )
    assert r.status_code == 400 and r.json()['code'] == 'moneda_no_aceptada'
    assert 'US$' in r.json()['detail'] and 'USD' not in r.json()['detail']
    assert not SalePayment.objects.exists()
    # RD$ a una venta en RD$: es la moneda de la venta, pasa.
    r = _post(
        auth_client, venta_rd,
        {'amount': '1000.00', 'currency': 'DOP', 'method': 'transfer', 'destination': 'banco',
         'bank_account': str(cuenta_dop.pk)}, format='json',
    )
    assert r.status_code == 201, r.json()
    # US$ a la venta en US$ sigue pasando.
    r = _post(auth_client, venta, _zelle(cuenta_usd), format='json')
    assert r.status_code == 201, r.json()


def test_moneda_aceptada_por_defecto_incluye_las_dos(auth_client, venta, cuenta_dop, tasa_bcrd):
    r = _post(
        auth_client, venta,
        {'amount': '61101.90', 'currency': 'DOP', 'method': 'transfer', 'destination': 'banco',
         'bank_account': str(cuenta_dop.pk), 'rate': '61.1019'}, format='json',
    )
    assert r.status_code == 201, r.json()


def test_ajustes_exponen_y_validan_los_tres_campos(auth_client, constructora_on):
    url = f'{BASE}/settings/'
    data = auth_client.get(url).json()
    assert data['accepted_currencies'] == ['DOP', 'USD']
    assert data['allocate_oldest_first'] is True
    assert data['rate_side'] == 'auto'
    r = auth_client.patch(
        url, {'accepted_currencies': ['USD', 'USD'], 'allocate_oldest_first': False, 'rate_side': 'buy'},
        format='json',
    )
    assert r.status_code == 200, r.json()
    assert r.json()['accepted_currencies'] == ['USD']
    assert r.json()['allocate_oldest_first'] is False and r.json()['rate_side'] == 'buy'
    log = AuditLog.objects.filter(model_name='ConstructoraSettings', action='config_change').latest('timestamp')
    assert log.changes['rate_side'] == {'old': 'auto', 'new': 'buy'}
    for malo in ({'accepted_currencies': ['EUR']}, {'accepted_currencies': []}, {'rate_side': 'otro'}):
        assert auth_client.patch(url, malo, format='json').status_code == 400, malo


# ---------------------------------------------------------------------------
# Regla de aplicación
# ---------------------------------------------------------------------------


def test_sin_aplicar_al_mas_viejo_exige_elegir_cuotas(auth_client, venta, cuenta_usd):
    _ajustes(allocate_oldest_first=False)
    r = _post(auth_client, venta, _zelle(cuenta_usd), format='json')
    assert r.status_code == 400 and r.json()['code'] == 'elige_cuotas'
    assert not SalePayment.objects.exists()
    r = _post(auth_client, venta, {**_zelle(cuenta_usd), 'item_ids': []}, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'elige_cuotas'
    item = venta.items.get(order=1)
    r = _post(auth_client, venta, {**_zelle(cuenta_usd), 'item_ids': [str(item.pk)]}, format='json')
    assert r.status_code == 201, r.json()
    assert r.json()['allocations'][0]['item'] == str(item.pk)


# ---------------------------------------------------------------------------
# Lado de la tasa
# ---------------------------------------------------------------------------


def test_today_devuelve_el_lado_fijado(auth_client, constructora_on, tasa_bcrd):
    url = f'{BASE}/exchange-rates/today/'
    assert 'side' not in auth_client.get(url).json()['rate']  # auto: igual que antes
    _ajustes(rate_side='buy')
    data = auth_client.get(url).json()['rate']
    assert data['side'] == 'buy' and data['buy'] == '60.6460'
    _ajustes(rate_side='sell')
    assert auth_client.get(url).json()['rate']['side'] == 'sell'


def test_today_en_manual_ignora_la_de_referencia(auth_client, constructora_on, tasa_bcrd):
    _ajustes(rate_side='manual')
    assert auth_client.get(f'{BASE}/exchange-rates/today/').json() == {'rate': None}
    ExchangeRate.objects.create(date=_hoy(), buy=D('62.0000'), sell=D('62.5000'))
    data = auth_client.get(f'{BASE}/exchange-rates/today/').json()['rate']
    assert (data['source'], data['side'], data['sell']) == ('manual', 'manual', '62.5000')


def test_lado_compra_fijo_vale_como_la_precargada(auth_client, venta, cuenta_dop, tasa_bcrd):
    cuerpo = {
        'amount': '60646.00', 'currency': 'DOP', 'method': 'transfer', 'destination': 'banco',
        'bank_account': str(cuenta_dop.pk),
    }
    # Auto: RD$ usa la venta; 60.6460 (compra) sería una edición y el admin la acepta, pero marcada.
    r = _post(auth_client, venta, {**cuerpo, 'rate': '60.6460'}, format='json')
    assert r.status_code == 201 and r.json()['rate_edited'] is True
    _ajustes(rate_side='buy')
    r = _post(auth_client, venta, {**cuerpo, 'rate': '60.6460'}, format='json')
    assert r.status_code == 201, r.json()
    assert (r.json()['rate'], r.json()['rate_edited'], r.json()['rate_source']) == ('60.6460', False, 'bcrd')


def test_manual_sin_tasa_manual_del_dia_da_sin_tasa(auth_client, venta, cuenta_dop, tasa_bcrd):
    _ajustes(rate_side='manual')
    cuerpo = {
        'amount': '61101.90', 'currency': 'DOP', 'method': 'transfer', 'destination': 'banco',
        'bank_account': str(cuenta_dop.pk), 'rate': '61.1019',
    }
    r = _post(auth_client, venta, cuerpo, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'sin_tasa'
    assert not SalePayment.objects.exists()
    ExchangeRate.objects.create(date=_hoy(), buy=D('62.0000'), sell=D('62.5000'))
    r = _post(auth_client, venta, {**cuerpo, 'rate': '62.5000'}, format='json')
    assert r.status_code == 201, r.json()
    assert (r.json()['rate'], r.json()['rate_source'], r.json()['rate_edited']) == ('62.5000', 'manual', False)


# ---------------------------------------------------------------------------
# Tasa precargada por fecha (`today/?date=`)
# ---------------------------------------------------------------------------


def _ayer():
    return _hoy() - timezone.timedelta(days=1)


@pytest.fixture
def cajero_client(tenant_schema, user_factory):
    """Cajero: puede registrar pagos pero no cambiar la tasa (`constructora.rate.override`)."""
    client = APIClient(HTTP_HOST=HOST)
    client.force_authenticate(user=user_factory(role='cashier'))
    return client


def test_today_sin_fecha_no_cambia(auth_client, constructora_on, tasa_bcrd):
    r = auth_client.get(f'{BASE}/exchange-rates/today/')
    assert r.json()['rate']['date'] == _hoy().isoformat()
    assert r.json()['rate']['sell'] == '61.1019'


def test_today_con_fecha_devuelve_la_tasa_de_esa_fecha_no_la_de_hoy(auth_client, constructora_on, tasa_bcrd):
    ReferenceRate.objects.create(date=_ayer(), buy=D('59.0000'), sell=D('60.0000'))
    data = auth_client.get(f'{BASE}/exchange-rates/today/', {'date': _ayer().isoformat()}).json()['rate']
    assert (data['date'], data['sell'], data['buy']) == (_ayer().isoformat(), '60.0000', '59.0000')
    hoy = auth_client.get(f'{BASE}/exchange-rates/today/', {'date': _hoy().isoformat()}).json()['rate']
    assert hoy['sell'] == '61.1019'


def test_today_con_fecha_sin_fila_propia_usa_la_regla_de_respaldo_de_rate_for(auth_client, constructora_on):
    from apps.constructora.rates import rate_for
    anterior = _hoy() - timezone.timedelta(days=10)
    ReferenceRate.objects.create(date=anterior, buy=D('58.0000'), sell=D('59.5000'))
    dia = _hoy() - timezone.timedelta(days=2)
    data = auth_client.get(f'{BASE}/exchange-rates/today/', {'date': dia.isoformat()}).json()['rate']
    esperada = rate_for(dia)
    assert data['date'] == anterior.isoformat() == esperada.date.isoformat()
    assert data['is_fallback'] is esperada.is_fallback is True


def test_today_con_fecha_en_modo_manual_ignora_la_de_referencia(auth_client, constructora_on, tasa_bcrd):
    _ajustes(rate_side='manual')
    ReferenceRate.objects.create(date=_ayer(), buy=D('59.0000'), sell=D('60.0000'))
    url = f'{BASE}/exchange-rates/today/'
    assert auth_client.get(url, {'date': _ayer().isoformat()}).json() == {'rate': None}
    ExchangeRate.objects.create(date=_ayer(), buy=D('59.5000'), sell=D('60.5000'))
    data = auth_client.get(url, {'date': _ayer().isoformat()}).json()['rate']
    assert (data['source'], data['side'], data['sell']) == ('manual', 'manual', '60.5000')


@pytest.mark.parametrize('valor', ['ayer', '2026-13-40', '2026-1-5', '20260105', ''])
def test_today_con_fecha_invalida_da_400(auth_client, constructora_on, valor):
    r = auth_client.get(f'{BASE}/exchange-rates/today/', {'date': valor})
    assert r.status_code == 400 and 'date' in r.json()


def test_today_con_fecha_futura_o_anterior_al_minimo_da_400(auth_client, constructora_on):
    manana = (_hoy() + timezone.timedelta(days=1)).isoformat()
    assert auth_client.get(f'{BASE}/exchange-rates/today/', {'date': manana}).status_code == 400
    r = auth_client.get(f'{BASE}/exchange-rates/today/', {'date': '1999-12-31'})
    assert r.status_code == 400 and 'date' in r.json()


def test_pago_con_fecha_de_ayer_y_la_tasa_de_today_con_fecha_no_se_toma_por_editada(
    cajero_client, auth_client, venta, cuenta_dop, tasa_bcrd,
):
    ReferenceRate.objects.create(date=_ayer(), buy=D('59.0000'), sell=D('60.0000'))
    ref = auth_client.get(f'{BASE}/exchange-rates/today/', {'date': _ayer().isoformat()}).json()['rate']
    cuerpo = {
        'amount': '600.00', 'currency': 'DOP', 'method': 'transfer', 'destination': 'banco',
        'bank_account': str(cuenta_dop.pk), 'date': _ayer().isoformat(), 'rate': ref['sell'],
    }
    # La de hoy no vale para un pago de ayer sin permiso: ése era el fallo.
    r = cajero_client.post(f'{BASE}/sales/{venta.pk}/payments/', {**cuerpo, 'rate': '61.1019'}, format='json')
    assert r.status_code == 403 and r.json()['code'] == 'tasa_sin_permiso'
    r = cajero_client.post(f'{BASE}/sales/{venta.pk}/payments/', cuerpo, format='json')
    assert r.status_code == 201, r.json()
    assert r.json()['rate_edited'] is False
