"""F3b-2 · Task 3: endpoints del dashboard (`views_dashboard.py`).

`GET /api/loans/dashboard/manager/` (Gerencia) y `GET /api/loans/dashboard/collections/`
(Cobranza). Las cifras salen de `services/portfolio.py` y `services/collections_desk.py`
(probadas aparte); aquí se prueba el armado: qué bloques ve cada permiso, el formato del
JSON (dinero como string con 2 decimales, porcentajes con 1 decimal o null, fechas ISO),
el periodo y que el número de consultas no crece con los préstamos.

Usa el escenario `mesa` de `test_collections_desk_service` (préstamos A–H y W).
"""

from datetime import timedelta
from decimal import Decimal

import pytest
from dateutil.relativedelta import relativedelta
from django.utils import timezone
from moneyed import Money

from apps.loans.tests.test_collections_desk_service import _gestion, mesa  # noqa: F401 (fixture)
from apps.loans.tests.test_portfolio_service import _pago, prestamo  # noqa: F401 (fixture)

D = Decimal
MANAGER = '/api/loans/dashboard/manager/'
COLLECTIONS = '/api/loans/dashboard/collections/'

BLOQUES_GERENCIA = {
    'cartera', 'antiguedad', 'par', 'eficiencia', 'clientes', 'solicitudes', 'mora_sin_gestion',
    'promesas', 'cuotas_hoy', 'programado_vs_cobrado', 'por_tipo', 'recaudado_vs_desembolsado',
}
SOLO_PRESTAMOS = {'cartera', 'antiguedad', 'par', 'clientes', 'por_tipo'}
LLAVES_COBRANZA = {
    'periodo', 'generado', 'moneda', 'monedas', 'vencido', 'eficiencia', 'eficiencia_financiera', 'promesas_cumplidas',
    'prestamos_en_gestion', 'alertas', 'cola', 'cuotas_hoy', 'mora_por_tramo', 'gestiones_semana',
    'promesas_por_semana',
}


def _cliente(api_client, user):
    api_client.force_authenticate(user=user)
    return api_client


def _rol(tenant, key, permisos):
    from apps.users.models import Role

    return Role.objects.create(tenant=tenant, key=key, name=key.title(), permissions=permisos)


def _dinero(valor):
    return f'{D(valor):.2f}'


@pytest.fixture
def solicitudes(loan_factory, user_factory):
    """Dos préstamos por aprobar (50,000 de hace 10 días y 30,000 de hace 2) y uno rechazado."""
    from apps.loans.models import Loan

    hoy = timezone.localdate()
    oficial = user_factory(role='loan_officer', first_name='Rosa', last_name='Díaz')
    vieja = loan_factory(status='pending', principal_amount=Money(D('50000.00'), 'DOP'), loan_officer=oficial)
    nueva = loan_factory(status='pending', principal_amount=Money(D('30000.00'), 'DOP'), loan_type='business')
    rechazada = loan_factory(status='rejected', principal_amount=Money(D('99000.00'), 'DOP'))
    for loan, dias in ((vieja, 10), (nueva, 2), (rechazada, 20)):
        Loan.objects.filter(pk=loan.pk).update(created_at=timezone.now() - timedelta(days=dias))
    return {'hoy': hoy, 'vieja': vieja, 'nueva': nueva, 'oficial': oficial}


def test_manager_completo_para_gerente(mesa, solicitudes, api_client, user_factory):  # noqa: F811
    from apps.loans.services import collections_desk, portfolio

    m = mesa
    hoy = m['hoy']
    gerente = user_factory(role='manager')

    resp = _cliente(api_client, gerente).get(MANAGER, {'period': 'month'})

    assert resp.status_code == 200, resp.content
    data = resp.json()
    assert set(data) == {'periodo', 'generado', 'moneda', 'monedas'} | BLOQUES_GERENCIA
    inicio = hoy.replace(day=1)
    fin = inicio + relativedelta(months=1) - timedelta(days=1)
    assert data['periodo'] == {'clave': 'month', 'inicio': inicio.isoformat(), 'fin': fin.isoformat()}
    assert isinstance(data['generado'], str) and data['generado'].startswith(hoy.isoformat()[:4])

    cartera = portfolio.cartera(hoy)
    assert data['cartera'] == {
        'bruta': {m: _dinero(v) for m, v in cartera['bruta'].items()}, 'prestamos': cartera['prestamos'], 'clientes': cartera['clientes'],
    }
    assert data['clientes'] == {'activos': cartera['clientes'], 'nuevos_mes': cartera['nuevos_clientes_mes']}
    assert [t['tramo'] for t in data['antiguedad']] == ['al_dia', '1_30', '31_60', '61_90', '90_mas']
    assert data['antiguedad'][0] == {
        k: (str(v) if isinstance(v, Decimal) else v) for k, v in portfolio.antiguedad(hoy, 'DOP')[0].items()
    }
    assert set(data['par']) == {'30', '60', '90'}
    par30 = portfolio.par(hoy, 'DOP')[30]
    assert data['par']['30'] == {
        'pct': str(par30['pct']), 'saldo': _dinero(par30['saldo']),
        'prestamos': par30['prestamos'], 'clientes': par30['clientes'],
    }
    efi = portfolio.eficiencia(inicio, fin, hoy, moneda='DOP')
    assert data['eficiencia'] == {
        'exigible': _dinero(efi['exigible']), 'cobrado': _dinero(efi['cobrado']),
        'pct': None if efi['pct'] is None else str(efi['pct']),
    }
    assert len(data['programado_vs_cobrado']) == 12
    assert data['programado_vs_cobrado'][-1]['mes'] == hoy.strftime('%Y-%m')
    assert data['programado_vs_cobrado'][-1]['parcial'] is True
    assert data['por_tipo'] == [{'tipo': 'personal', 'etiqueta': 'Personal', 'prestamos': 8, 'saldo': _dinero(
        portfolio.por_tipo(hoy, 'DOP')[0]['saldo'])}]
    rvd = portfolio.recaudado_vs_desembolsado(inicio, hoy, 'DOP')
    assert data['recaudado_vs_desembolsado'] == {
        'recaudado': _dinero(rvd['recaudado']), 'desembolsado': _dinero(rvd['desembolsado']),
        'prestamos_nuevos': rvd['prestamos_nuevos'], 'neto': _dinero(rvd['neto']),
    }

    s = solicitudes
    vieja, nueva = s['vieja'], s['nueva']
    assert data['solicitudes'] == {
        'cantidad': 2,
        'monto': {'DOP': '80000.00'},
        'mas_antigua_dias': 10,
        'filas': [
            {'loan_id': str(vieja.id), 'numero': vieja.loan_number, 'tipo': 'Personal',
             'cliente': vieja.customer.get_full_name(), 'oficial': 'Rosa Díaz', 'monto': '50000.00', 'moneda': 'DOP', 'espera': 10},
            {'loan_id': str(nueva.id), 'numero': nueva.loan_number, 'tipo': 'Negocio',
             'cliente': nueva.customer.get_full_name(), 'oficial': None, 'monto': '30000.00', 'moneda': 'DOP', 'espera': 2},
        ],
    }

    # Sin gestión en 7 días con más de 30 de atraso: F (100 días, el peor) y G.
    assert data['mora_sin_gestion'] == {
        'cantidad': 2,
        'de_clientes': 2,
        'peor': {'loan_id': str(m['F'].id), 'numero': m['F'].loan_number,
                 'cliente': m['F'].customer.get_full_name(), 'dias_atraso': 100, 'vencido': '4960.00', 'moneda': 'DOP'},
    }
    assert data['promesas'] == {'hoy': 1, 'rotas_ayer': 1}

    cuotas = collections_desk.cuotas_hoy(hoy, moneda='DOP')
    assert data['cuotas_hoy']['total'] == _dinero(cuotas['total'])
    assert data['cuotas_hoy']['cuotas'] == cuotas['cuotas'] == 2
    assert data['cuotas_hoy']['cobradas'] == 1
    cobrada = [f for f in data['cuotas_hoy']['filas'] if f['loan_id'] == str(m['E'].id)][0]
    assert isinstance(cobrada['cobrada_a'], str) and len(cobrada['cobrada_a']) == 8  # HH:MM:SS


def test_solicitudes_muestra_cinco_filas_y_cuenta_todas(loan_factory, api_client, user_factory):
    from apps.loans.models import Loan

    for dias in range(7):
        loan = loan_factory(status='pending', principal_amount=Money(D('1000.00'), 'DOP'))
        Loan.objects.filter(pk=loan.pk).update(created_at=timezone.now() - timedelta(days=dias))

    data = _cliente(api_client, user_factory(role='loan_officer')).get(MANAGER).json()

    assert data['solicitudes']['cantidad'] == 7
    assert data['solicitudes']['monto'] == {'DOP': '7000.00'}
    assert data['solicitudes']['mas_antigua_dias'] == 6
    assert [f['espera'] for f in data['solicitudes']['filas']] == [6, 5, 4, 3, 2]


def test_gerencia_recortada_por_permisos(mesa, solicitudes, api_client, user_factory, tenant_schema):  # noqa: F811
    cajero = user_factory(role='cashier')
    data = _cliente(api_client, cajero).get(MANAGER).json()
    assert set(data) == {'periodo', 'generado', 'moneda', 'monedas'} | (BLOQUES_GERENCIA - {'solicitudes'})

    _rol(tenant_schema, 'solo-prestamos', ['loans.view'])
    data = _cliente(api_client, user_factory(role='solo-prestamos')).get(MANAGER).json()
    assert set(data) == {'periodo', 'generado', 'moneda', 'monedas'} | SOLO_PRESTAMOS

    # payments.view sin loans.view no da los bloques de cobro.
    _rol(tenant_schema, 'solo-pagos', ['payments.view'])
    data = _cliente(api_client, user_factory(role='solo-pagos')).get(MANAGER).json()
    assert set(data) == {'periodo', 'generado', 'moneda', 'monedas'}

    _rol(tenant_schema, 'solo-cobros', ['collections.view'])
    data = _cliente(api_client, user_factory(role='solo-cobros')).get(MANAGER).json()
    assert set(data) == {'periodo', 'generado', 'moneda', 'monedas', 'mora_sin_gestion', 'promesas'}

    _rol(tenant_schema, 'aprueba', ['loans.approve'])
    data = _cliente(api_client, user_factory(role='aprueba')).get(MANAGER).json()
    assert set(data) == {'periodo', 'generado', 'moneda', 'monedas', 'solicitudes'}


def test_gerencia_requiere_sesion(api_client):
    assert api_client.get(MANAGER).status_code in (401, 403)
    assert api_client.get(COLLECTIONS).status_code in (401, 403)


def test_collections_requiere_collections_view(mesa, api_client, user_factory, tenant_schema):  # noqa: F811
    _rol(tenant_schema, 'sin-cobros', ['loans.view', 'payments.view'])
    resp = _cliente(api_client, user_factory(role='sin-cobros')).get(COLLECTIONS)
    assert resp.status_code == 403
    assert resp.json()['required_permission'] == 'collections.view'

    resp = _cliente(api_client, user_factory(role='collector')).get(COLLECTIONS)
    assert resp.status_code == 200, resp.content
    assert set(resp.json()) == LLAVES_COBRANZA


COBRO_SIN_PAGOS = {'eficiencia', 'eficiencia_financiera', 'cuotas_hoy'}


def test_collections_sin_payments_view_omite_eficiencia_y_cuotas_de_hoy(mesa, api_client, user_factory, tenant_schema):  # noqa: F811
    _rol(tenant_schema, 'solo-cobranza', ['collections.view'])
    resp = _cliente(api_client, user_factory(role='solo-cobranza')).get(COLLECTIONS)
    assert resp.status_code == 200, resp.content
    assert set(resp.json()) == LLAVES_COBRANZA - COBRO_SIN_PAGOS

    _rol(tenant_schema, 'cobranza-y-pagos', ['collections.view', 'payments.view'])
    resp = _cliente(api_client, user_factory(role='cobranza-y-pagos')).get(COLLECTIONS)
    assert set(resp.json()) == LLAVES_COBRANZA


def test_collections_completo(mesa, api_client, user_factory):  # noqa: F811
    from apps.loans.services import collections_desk, portfolio

    m = mesa
    hoy = m['hoy']
    data = _cliente(api_client, user_factory(role='collection_supervisor')).get(
        COLLECTIONS, {'period': 'week'},
    ).json()

    lunes = hoy - timedelta(days=hoy.weekday())
    assert data['periodo'] == {
        'clave': 'week', 'inicio': lunes.isoformat(), 'fin': (lunes + timedelta(days=6)).isoformat(),
    }
    assert data['vencido'] == {'monto': {'DOP': '14480.00'}, 'cuotas': 12, 'prestamos': 6, 'prestamos_30': 4}
    efi = portfolio.eficiencia(lunes, lunes + timedelta(days=6), hoy, moneda='DOP')
    esperado = {
        'exigible': _dinero(efi['exigible']), 'cobrado': _dinero(efi['cobrado']),
        'pct': None if efi['pct'] is None else str(efi['pct']),
    }
    assert data['eficiencia'] == data['eficiencia_financiera'] == esperado
    assert data['promesas_cumplidas'] == {'cumplidas': 0, 'vencidas': 1, 'pct': '0.0', 'rotas_ayer': 1}
    assert data['prestamos_en_gestion'] == {'prestamos': 7, 'clientes': 7}

    alertas = data['alertas']
    assert set(alertas) == {'sin_gestion', 'escalados', 'promesas_hoy', 'rotas_ayer'}
    assert alertas['sin_gestion']['cantidad'] == 2
    assert alertas['sin_gestion']['vencido'] == {'DOP': '7440.00'}
    assert [f['loan_id'] for f in alertas['sin_gestion']['filas']] == [str(m['F'].id), str(m['G'].id)]
    assert alertas['escalados']['cantidad'] == 1
    escalado = alertas['escalados']['filas'][0]
    assert escalado['loan_id'] == str(m['B'].id)
    assert escalado['fecha'] == (hoy - timedelta(days=5)).isoformat()
    assert escalado['visita_fallida'] == {'fecha': hoy.isoformat(), 'resultado': 'not_reachable'}
    assert alertas['promesas_hoy'] == {
        'cantidad': 1, 'vencido': {'DOP': '1340.00'},
        'filas': [{'loan_id': str(m['A'].id), 'numero': m['A'].loan_number,
                   'cliente': m['A'].customer.get_full_name(), 'moneda': 'DOP', 'vencido': '1340.00'}],
    }
    assert alertas['rotas_ayer']['cantidad'] == 1

    cola = collections_desk.cola(hoy, 'DOP')
    assert data['cola']['total'] == cola['total']
    assert data['cola']['en_juego'] == cola['en_juego']
    assert data['cola']['filas'][0] == {
        **{k: v for k, v in cola['filas'][0].items()},
        'loan_id': str(cola['filas'][0]['loan_id']),
        'vencido': _dinero(cola['filas'][0]['vencido']),
    }
    assert [t['tramo'] for t in data['mora_por_tramo']] == ['1_30', '31_60', '61_90', '90_mas']
    assert data['mora_por_tramo'][0] == {'tramo': '1_30', 'cuotas': 6, 'monto': '7540.00', 'pct': '52.1'}
    assert len(data['gestiones_semana']['dias']) == 5
    assert data['gestiones_semana']['dias'][0]['dia'] == lunes.isoformat()
    assert len(data['promesas_por_semana']['semanas']) == 4
    assert data['cuotas_hoy']['cuotas'] == 2


def test_alertas_muestran_cinco_filas_y_cuentan_todas(prestamo, api_client, user_factory):  # noqa: F811
    hoy = timezone.localdate()
    for n in range(7):
        loan = prestamo(hoy - timedelta(days=40 + n))
        _gestion(loan, hoy - timedelta(days=2), resultado='promise_to_pay', promise_date=hoy)

    data = _cliente(api_client, user_factory(role='collector')).get(COLLECTIONS).json()

    assert data['alertas']['promesas_hoy']['cantidad'] == 7
    assert len(data['alertas']['promesas_hoy']['filas']) == 5
    assert data['alertas']['sin_gestion']['cantidad'] == 0


def test_periodo_invalido_400(api_client, user_factory):
    cliente = _cliente(api_client, user_factory(role='manager'))

    resp = cliente.get(MANAGER, {'period': 'week'})
    assert resp.status_code == 400
    assert resp.json() == {'period': ['Usa today, month o quarter.']}

    resp = cliente.get(COLLECTIONS, {'period': 'quarter'})
    assert resp.status_code == 400
    assert resp.json() == {'period': ['Usa today, week o month.']}


def test_periodo_por_defecto(api_client, user_factory):
    hoy = timezone.localdate()
    cliente = _cliente(api_client, user_factory(role='manager'))

    assert cliente.get(MANAGER).json()['periodo']['clave'] == 'month'
    assert cliente.get(COLLECTIONS).json()['periodo'] == {
        'clave': 'today', 'inicio': hoy.isoformat(), 'fin': hoy.isoformat(),
    }


def test_dashboard_vacio(api_client, user_factory):
    cliente = _cliente(api_client, user_factory(role='manager'))

    resp = cliente.get(MANAGER, {'period': 'quarter'})
    assert resp.status_code == 200, resp.content
    data = resp.json()
    assert set(data) == {'periodo', 'generado', 'moneda', 'monedas'} | BLOQUES_GERENCIA
    assert data['cartera'] == {'bruta': {}, 'prestamos': 0, 'clientes': 0}
    assert data['clientes'] == {'activos': 0, 'nuevos_mes': 0}
    assert all(t['saldo'] == '0.00' and t['pct'] is None for t in data['antiguedad'])
    assert data['par']['30'] == {'pct': None, 'saldo': '0.00', 'prestamos': 0, 'clientes': 0}
    assert data['eficiencia'] == {'exigible': '0.00', 'cobrado': '0.00', 'pct': None}
    assert data['solicitudes'] == {'cantidad': 0, 'monto': {}, 'mas_antigua_dias': None, 'filas': []}
    assert data['mora_sin_gestion'] == {'cantidad': 0, 'de_clientes': 0, 'peor': None}
    assert data['promesas'] == {'hoy': 0, 'rotas_ayer': 0}
    assert data['cuotas_hoy'] == {'total': '0.00', 'cobrado': '0.00', 'cuotas': 0, 'cobradas': 0, 'filas': []}
    assert data['por_tipo'] == []
    assert data['recaudado_vs_desembolsado'] == {
        'recaudado': '0.00', 'desembolsado': '0.00', 'prestamos_nuevos': 0, 'neto': '0.00',
    }
    assert all(f['programado'] == '0.00' and f['pct'] is None for f in data['programado_vs_cobrado'])

    resp = cliente.get(COLLECTIONS)
    assert resp.status_code == 200, resp.content
    data = resp.json()
    assert data['vencido'] == {'monto': {}, 'cuotas': 0, 'prestamos': 0, 'prestamos_30': 0}
    assert data['eficiencia'] == {'exigible': '0.00', 'cobrado': '0.00', 'pct': None}
    assert data['prestamos_en_gestion'] == {'prestamos': 0, 'clientes': 0}
    assert data['promesas_cumplidas'] == {'cumplidas': 0, 'vencidas': 0, 'pct': None, 'rotas_ayer': 0}
    assert data['alertas'] == {
        clave: {'cantidad': 0, 'vencido': {}, 'filas': []}
        for clave in ('sin_gestion', 'escalados', 'promesas_hoy', 'rotas_ayer')
    }
    assert data['cola'] == {'total': 0, 'en_juego': {}, 'filas': []}
    assert data['gestiones_semana']['tasa_contacto'] is None
    assert data['promesas_por_semana']['cumplimiento'] is None


@pytest.fixture
def treinta_prestamos(prestamo, auth_client, policy, loan_factory):  # noqa: F811
    hoy = timezone.localdate()
    for n in range(30):
        loan = prestamo(hoy - timedelta(days=5 + 4 * n), loan_type=('personal', 'business', 'auto')[n % 3])
        if n % 3 == 0:
            _pago(auth_client, loan, '1240.00', hoy - timedelta(days=4 * n))
        if n % 4 == 0:
            _gestion(loan, hoy - timedelta(days=1), resultado='promise_to_pay', promise_date=hoy)
        if n % 5 == 0:
            _gestion(loan, hoy - timedelta(days=3), resultado='no_answer', requires_escalation=True)
    for _ in range(6):
        loan_factory(status='pending')


@pytest.mark.parametrize('ruta', [MANAGER, COLLECTIONS])
def test_consultas_acotadas(treinta_prestamos, ruta, api_client, user_factory, django_assert_max_num_queries):
    cliente = _cliente(api_client, user_factory(role='manager'))
    # Número fijo (no crece con los préstamos); Gerencia suma las consultas por moneda.
    with django_assert_max_num_queries(47):
        resp = cliente.get(ruta)
    assert resp.status_code == 200, resp.content
