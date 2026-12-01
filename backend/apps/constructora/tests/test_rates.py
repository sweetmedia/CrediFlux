"""Tasa de cambio: tarea de divisa.do, tasa manual, resolución por día y conversión."""
from datetime import date, timedelta
from decimal import Decimal as D

import pytest
import requests
from django.utils import timezone

from apps.audit.models import AuditLog
from apps.constructora import rates
from apps.constructora.models import ExchangeRate
from apps.constructora.rates import convert, fetch_divisa, rate_for
from apps.constructora.tasks import fetch_reference_rate
from apps.core.models import ReferenceRate

BASE = '/api/constructora'
OK = {'buy': '60.6460', 'sell': '61.1019', 'effectiveDate': '2026-11-27', 'stale': False,
      'lastCheckedAt': '2026-11-27T12:00:00Z'}


class FakeResponse:
    def __init__(self, payload=None, status=200, bad_json=False):
        self._payload, self.status_code, self._bad_json = payload, status, bad_json

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f'{self.status_code}')

    def json(self):
        if self._bad_json:
            raise ValueError('no es JSON')
        return self._payload


@pytest.fixture
def con_key(settings):
    settings.DIVISA_API_KEY = 'clave-de-prueba'
    settings.DIVISA_BASE_URL = 'https://api.divisa.test'


def _responde(monkeypatch, respuesta=None, error=None):
    llamadas = []

    def fake_get(url, **kwargs):
        llamadas.append((url, kwargs))
        if error:
            raise error
        return respuesta

    monkeypatch.setattr(requests, 'get', fake_get)
    return llamadas


def test_tarea_guarda_la_tasa_por_effective_date(monkeypatch, public_schema, con_key):
    llamadas = _responde(monkeypatch, FakeResponse(OK))
    fetch_reference_rate()
    fila = ReferenceRate.objects.get()
    assert fila.date == date(2026, 11, 27)
    assert (fila.buy, fila.sell, fila.stale) == (D('60.6460'), D('61.1019'), False)
    assert (fila.pair, fila.source) == ('USD/DOP', 'bcrd')
    url, kwargs = llamadas[0]
    assert url == 'https://api.divisa.test/v1/rates'
    assert kwargs['params'] == {'currency': 'USD', 'entity': 'bcrd'}
    assert kwargs['headers'] == {'Authorization': 'Bearer clave-de-prueba'}
    assert kwargs['timeout'] == 10


def test_tarea_corre_en_public_aunque_se_invoque_desde_un_tenant(monkeypatch, tenant_schema, con_key):
    _responde(monkeypatch, FakeResponse(OK))
    fetch_reference_rate()
    from django.db import connection
    assert connection.schema_name == tenant_schema.schema_name  # no deja el esquema cambiado
    assert ReferenceRate.objects.filter(date=date(2026, 11, 27)).count() == 1


def test_tarea_dos_veces_no_duplica(monkeypatch, public_schema, con_key):
    _responde(monkeypatch, FakeResponse(OK))
    fetch_reference_rate()
    _responde(monkeypatch, FakeResponse({**OK, 'buy': '60.7000', 'stale': True}))
    fetch_reference_rate()
    fila = ReferenceRate.objects.get()
    assert (fila.buy, fila.stale) == (D('60.7000'), True)


@pytest.mark.parametrize('caso', ['500', 'timeout', 'sin_buy', 'json_roto', 'cero'])
def test_respuesta_con_error_no_borra_ni_lanza(monkeypatch, public_schema, con_key, caplog, caso):
    previa = ReferenceRate.objects.create(date=date(2026, 11, 26), buy=D('60.0000'), sell=D('60.5000'))
    if caso == '500':
        _responde(monkeypatch, FakeResponse(status=500))
    elif caso == 'timeout':
        _responde(monkeypatch, error=requests.Timeout('lento'))
    elif caso == 'sin_buy':
        _responde(monkeypatch, FakeResponse({'sell': '61.1', 'effectiveDate': '2026-11-27'}))
    elif caso == 'json_roto':
        _responde(monkeypatch, FakeResponse(bad_json=True))
    else:
        _responde(monkeypatch, FakeResponse({**OK, 'buy': '0'}))
    with caplog.at_level('WARNING'):
        fetch_reference_rate()  # no lanza
    assert list(ReferenceRate.objects.all()) == [previa]
    assert 'clave-de-prueba' not in caplog.text
    assert any(r.levelname == 'WARNING' for r in caplog.records)


def test_acepta_la_respuesta_envuelta_en_data_o_lista(monkeypatch, con_key):
    _responde(monkeypatch, FakeResponse({'data': [OK]}))
    assert fetch_divisa() == {'buy': D('60.6460'), 'sell': D('61.1019'), 'date': date(2026, 11, 27), 'stale': False}
    _responde(monkeypatch, FakeResponse([OK]))
    assert fetch_divisa()['sell'] == D('61.1019')


def test_sin_api_key_no_llama_a_la_red(monkeypatch, public_schema, settings):
    settings.DIVISA_API_KEY = ''
    llamadas = _responde(monkeypatch, FakeResponse(OK))
    assert fetch_divisa() is None
    fetch_reference_rate()
    assert llamadas == []
    assert ReferenceRate.objects.count() == 0


def _manual(dia, buy='62.0000', sell='62.5000'):
    return ExchangeRate.objects.create(date=dia, buy=D(buy), sell=D(sell))


def test_manual_gana_sobre_bcrd(tenant_schema):
    ReferenceRate.objects.create(date=date(2026, 11, 27), buy=D('60.6460'), sell=D('61.1019'))
    _manual(date(2026, 11, 27))
    r = rate_for(date(2026, 11, 27))
    assert (r.source, r.buy, r.sell, r.is_fallback) == ('manual', D('62.0000'), D('62.5000'), False)


def test_sin_tasa_del_dia_usa_la_ultima(tenant_schema):
    ReferenceRate.objects.create(date=date(2026, 11, 27), buy=D('60.6460'), sell=D('61.1019'))  # viernes
    ReferenceRate.objects.create(date=date(2026, 11, 20), buy=D('59.0000'), sell=D('59.5000'))
    r = rate_for(date(2026, 11, 30))  # lunes
    assert (r.source, r.date, r.buy, r.is_fallback) == ('bcrd', date(2026, 11, 27), D('60.6460'), False)
    # Una tasa posterior al día pedido no cuenta.
    assert rate_for(date(2026, 11, 25)).date == date(2026, 11, 20)


def test_tasa_vieja_marca_fallback(tenant_schema):
    ReferenceRate.objects.create(date=date(2026, 11, 20), buy=D('60.0000'), sell=D('60.5000'))
    assert rate_for(date(2026, 11, 24)).is_fallback is False  # 4 días
    assert rate_for(date(2026, 11, 25)).is_fallback is True  # 5 días
    assert rate_for(date(2026, 11, 30)).is_fallback is True  # 10 días


def test_sin_ninguna_tasa_devuelve_none(auth_client, constructora_on):
    assert rate_for(date(2026, 11, 30)) is None
    r = auth_client.get(f'{BASE}/exchange-rates/today/')
    assert r.status_code == 200
    assert r.json() == {'rate': None}


def test_today_devuelve_credito_si_es_bcrd_y_no_si_es_manual(auth_client, constructora_on):
    hoy = timezone.localdate()
    ReferenceRate.objects.create(date=hoy, buy=D('60.6460'), sell=D('61.1019'))
    data = auth_client.get(f'{BASE}/exchange-rates/today/').json()['rate']
    assert data == {
        'buy': '60.6460', 'sell': '61.1019', 'date': hoy.isoformat(), 'source': 'bcrd',
        'is_fallback': False, 'credit': {'label': 'Tasa: Divisa', 'url': 'https://divisa.do'},
    }
    _manual(hoy)
    data = auth_client.get(f'{BASE}/exchange-rates/today/').json()['rate']
    assert data['source'] == 'manual'
    assert 'credit' not in data


def test_today_exige_modulo_y_permiso(api_client, user_factory, constructora_on):
    sin_permiso = user_factory(role='collector')
    api_client.force_authenticate(user=sin_permiso)
    assert api_client.get(f'{BASE}/exchange-rates/today/').status_code == 403


def test_convert():
    assert convert(D('31000.00'), 'DOP', 'USD', D('61.1019')) == D('507.35')
    assert convert(D('500.00'), 'USD', 'DOP', D('60.6460')) == D('30323.00')
    assert convert(D('500.00'), 'USD', 'USD', D('1')) == D('500.00')


def test_convert_redondea_half_up_y_rechaza_lo_invalido():
    assert convert(D('0.05'), 'USD', 'DOP', D('0.1')) == D('0.01')  # 0.005 -> 0.01
    with pytest.raises(ValueError):
        convert(D('1'), 'EUR', 'DOP', D('60'))
    with pytest.raises(ValueError):
        convert(D('1'), 'USD', 'DOP', D('0'))
    with pytest.raises(ValueError):
        convert(D('1'), 'DOP', 'USD', D('-1'))


def test_poner_tasa_manual_exige_constructora_settings(api_client, user_factory, constructora_on):
    cuerpo = {'buy': '60.5000', 'sell': '61.0000'}
    gerente = user_factory(role='manager')
    api_client.force_authenticate(user=gerente)
    assert api_client.post(f'{BASE}/exchange-rates/', cuerpo, format='json').status_code == 403
    assert ExchangeRate.objects.count() == 0
    admin = user_factory(role='admin', is_tenant_owner=True)
    api_client.force_authenticate(user=admin)
    r = api_client.post(f'{BASE}/exchange-rates/', cuerpo, format='json')
    assert r.status_code == 201, r.json()
    assert r.json()['buy'] == '60.5000'
    assert r.json()['date'] == timezone.localdate().isoformat()
    assert ExchangeRate.objects.get().set_by == admin


def test_tasa_manual_repetida_actualiza_y_audita(auth_client, constructora_on):
    dia = '2026-11-30'
    r1 = auth_client.post(f'{BASE}/exchange-rates/', {'date': dia, 'buy': '60.5000', 'sell': '61.0000'}, format='json')
    r2 = auth_client.post(f'{BASE}/exchange-rates/', {'date': dia, 'buy': '60.9000', 'sell': '61.4000'}, format='json')
    assert (r1.status_code, r2.status_code) == (201, 200)
    fila = ExchangeRate.objects.get()
    assert (fila.buy, fila.sell) == (D('60.9000'), D('61.4000'))
    logs = AuditLog.objects.filter(model_name='ExchangeRate', object_id=str(fila.pk)).order_by('timestamp')
    assert [log.action for log in logs] == ['create', 'update']
    assert logs[1].changes['buy'] == {'old': '60.5000', 'new': '60.9000'}
    listado = auth_client.get(f'{BASE}/exchange-rates/').json()
    assert [x['buy'] for x in listado] == ['60.9000']


@pytest.mark.parametrize('buy,sell', [('0', '61.0000'), ('60.5000', '-1'), ('60.5000', '0.0000')])
def test_tasa_manual_cero_o_negativa_da_400(auth_client, constructora_on, buy, sell):
    r = auth_client.post(f'{BASE}/exchange-rates/', {'buy': buy, 'sell': sell}, format='json')
    assert r.status_code == 400
    assert ExchangeRate.objects.count() == 0


@pytest.mark.parametrize('cambio', [
    {'buy': 'Infinity'}, {'sell': '-Infinity'}, {'buy': 'NaN'}, {'sell': 'sNaN'},
    {'buy': float('inf')}, {'buy': '123456789012'}, {'sell': '100000000'},
])
def test_tasa_no_finita_o_fuera_de_rango_se_descarta(monkeypatch, public_schema, con_key, caplog, cambio):
    previa = ReferenceRate.objects.create(date=date(2026, 11, 26), buy=D('60.0000'), sell=D('60.5000'))
    _responde(monkeypatch, FakeResponse({**OK, **cambio}))
    assert fetch_divisa() is None
    with caplog.at_level('WARNING'):
        assert fetch_reference_rate() is None  # no lanza
    assert list(ReferenceRate.objects.all()) == [previa]
    assert 'clave-de-prueba' not in caplog.text


def test_tasa_en_el_limite_se_guarda(monkeypatch, public_schema, con_key):
    _responde(monkeypatch, FakeResponse({**OK, 'buy': '99999999.9999', 'sell': '61.10194'}))
    assert fetch_reference_rate() == '2026-11-27'
    fila = ReferenceRate.objects.get()
    assert (fila.buy, fila.sell) == (D('99999999.9999'), D('61.1019'))


def test_fallo_al_guardar_la_tasa_se_registra_y_no_lanza(monkeypatch, public_schema, con_key, caplog):
    from django.db import DatabaseError

    _responde(monkeypatch, FakeResponse(OK))

    def revienta(*args, **kwargs):
        raise DatabaseError('fallo con clave-de-prueba en el mensaje')

    monkeypatch.setattr(ReferenceRate.objects, 'update_or_create', revienta)
    with caplog.at_level('WARNING'):
        assert fetch_reference_rate() is None
    assert 'DatabaseError' in caplog.text
    assert 'clave-de-prueba' not in caplog.text


def test_primera_tasa_manual_del_dia_concurrente_no_da_500(auth_client, constructora_on, monkeypatch):
    """Otro POST creó la fila del día entre la lectura con candado y el INSERT: se actualiza esa fila.

    Se simula sin hilos: la primera lectura no ve la fila (aún sin confirmar en la otra transacción)
    y el INSERT choca con la restricción única.
    """
    from apps.constructora import views

    dia = date(2026, 11, 30)
    ExchangeRate.objects.create(date=dia, buy=D('60.5000'), sell=D('61.0000'))
    real = views._locked_manual_rate
    lecturas = []

    def primera_no_la_ve(day):
        lecturas.append(day)
        return None if len(lecturas) == 1 else real(day)

    monkeypatch.setattr(views, '_locked_manual_rate', primera_no_la_ve)
    r = auth_client.post(f'{BASE}/exchange-rates/', {'date': dia.isoformat(), 'buy': '60.9000', 'sell': '61.4000'},
                         format='json')
    assert r.status_code == 200, r.json()
    assert len(lecturas) == 2
    fila = ExchangeRate.objects.get()
    assert (fila.buy, fila.sell) == (D('60.9000'), D('61.4000'))
    log = AuditLog.objects.get(model_name='ExchangeRate', object_id=str(fila.pk))
    assert log.action == 'update'
    assert log.changes['buy'] == {'old': '60.5000', 'new': '60.9000'}
