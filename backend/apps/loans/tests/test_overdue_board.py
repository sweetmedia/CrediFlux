"""F4a · Task 2: tablero de mora por préstamo (`services/overdue_board.py` + `GET /api/loans/overdue-board/`).

Préstamos flat de 12,000 al 2 % mensual en 12 cuotas de 1,240 (como `test_portfolio_service`).
Escenario `tablero` (cada préstamo con su propio cliente; «hoy» = fecha local de la financiera):

- A: 1ª cuota hace 10 días con 100 de mora (vencido 1,340, 1 cuota). Cobrador Carlos. Gestión
  hace 3 días con promesa abierta de 500 para dentro de 2 días. Cliente con teléfono 809-555-1234.
- B: 1ª cuota hace 40 días (2 cuotas vencidas = 2,480). Nunca gestionado y su cliente no tiene teléfono.
- C: 1ª cuota hace 70 días (3 cuotas = 3,720). Última gestión hace 10 días con una promesa que
  venció ayer sin marcar (ya no cuenta).
- D: 1ª cuota hace 100 días (4 cuotas = 4,960). Gestión ayer con promesa futura ya cumplida.
- E: al día (1ª cuota dentro de 5 días). P: pagó su cuota de hace 20 días, al día. No aparecen.
"""

from datetime import datetime, time, timedelta
from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money

from apps.loans.tests.test_portfolio_service import _pago, prestamo  # noqa: F401 (fixture)

D = Decimal
URL = '/api/loans/overdue-board/'


def _momento(dia, hora=10):
    return timezone.make_aware(datetime.combine(dia, time(hora, 0)))


def _gestion(loan, dia, *, tipo='phone_call', resultado='answered', **extra):
    from apps.loans.models import CollectionContact

    return CollectionContact.objects.create(
        loan=loan, customer=loan.customer, contact_date=_momento(dia),
        contact_type=tipo, outcome=resultado, notes='Prueba', **extra,
    )


@pytest.fixture
def tablero(prestamo, auth_client, policy, customer_factory, user_factory):  # noqa: F811
    hoy = timezone.localdate()
    dia = lambda n: hoy - timedelta(days=n)  # noqa: E731
    carlos = user_factory(role='collector', first_name='Carlos', last_name='Mejía')

    a = prestamo(dia(10), customer=customer_factory(phone='+18095551234'))
    a.payment_schedules.filter(installment_number=1).update(late_fee_amount=Money(D('100.00'), 'DOP'))
    a.collector = carlos
    a.save(update_fields=['collector'])
    _gestion(a, dia(3), resultado='promise_to_pay', promise_date=hoy + timedelta(days=2),
             promise_amount=Money(D('500.00'), 'DOP'))

    b = prestamo(dia(40), customer=customer_factory(phone=''))

    c = prestamo(dia(70))
    _gestion(c, dia(10), resultado='promise_to_pay', promise_date=dia(1))

    d = prestamo(dia(100))
    _gestion(d, dia(1), resultado='promise_to_pay', promise_date=hoy + timedelta(days=3),
             promise_amount=Money(D('900.00'), 'DOP'), promise_kept=True)

    e = prestamo(hoy + timedelta(days=5))
    p = prestamo(dia(20))
    _pago(auth_client, p, '1240.00', dia(20))

    return {'hoy': hoy, 'A': a, 'B': b, 'C': c, 'D': d, 'E': e, 'P': p, 'carlos': carlos}


def _get(client, **params):
    resp = client.get(URL, params)
    assert resp.status_code == 200, resp.content
    return resp.json()


def _numeros(data):
    return [f['numero'] for f in data['results']]


def test_fila_trae_vencido_cuotas_mora_dias_y_cobrador(tablero, auth_client):
    t = tablero

    data = _get(auth_client)

    assert set(data) == {'count', 'next', 'previous', 'resumen', 'conteos', 'results'}
    fila = next(f for f in data['results'] if f['id'] == str(t['A'].id))
    assert fila == {
        'id': str(t['A'].id), 'numero': t['A'].loan_number,
        'cliente': t['A'].customer.get_full_name(), 'customer_id': str(t['A'].customer_id),
        'telefono': '+18095551234', 'moneda': 'DOP',
        'collector': t['carlos'].pk, 'collector_name': 'Carlos Mejía', 'collector_elegible': True,
        'vencido': '1340.00', 'cuotas_vencidas': 1, 'mora': '100.00', 'dias': 10,
        'ultima_gestion': {'fecha': (t['hoy'] - timedelta(days=3)).isoformat(), 'tipo': 'phone_call',
                           'tipo_label': 'Llamada Telefónica', 'resultado_label': 'Promesa de Pago'},
        'promesa': {'fecha': (t['hoy'] + timedelta(days=2)).isoformat(), 'monto': '500.00'},
    }
    por_id = {f['id']: f for f in data['results']}
    assert (por_id[str(t['B'].id)]['vencido'], por_id[str(t['B'].id)]['cuotas_vencidas'],
            por_id[str(t['B'].id)]['dias']) == ('2480.00', 2, 40)
    assert (por_id[str(t['C'].id)]['vencido'], por_id[str(t['C'].id)]['cuotas_vencidas']) == ('3720.00', 3)
    assert (por_id[str(t['D'].id)]['vencido'], por_id[str(t['D'].id)]['cuotas_vencidas']) == ('4960.00', 4)
    assert por_id[str(t['B'].id)]['collector'] is None and por_id[str(t['B'].id)]['collector_name'] is None
    assert por_id[str(t['B'].id)]['collector_elegible'] is None
    assert data['count'] == 4
    assert _numeros(data) == [t[k].loan_number for k in 'DCBA']  # -dias por defecto


def test_prestamo_al_dia_no_aparece(tablero, auth_client):
    t = tablero

    numeros = _numeros(_get(auth_client))

    assert t['E'].loan_number not in numeros
    assert t['P'].loan_number not in numeros


def test_sin_telefono_sin_gestion_y_promesa_vencida_salen_null(tablero, auth_client):
    t = tablero

    por_id = {f['id']: f for f in _get(auth_client)['results']}

    b = por_id[str(t['B'].id)]
    assert b['telefono'] is None and b['ultima_gestion'] is None and b['promesa'] is None
    c = por_id[str(t['C'].id)]
    assert c['ultima_gestion']['fecha'] == (t['hoy'] - timedelta(days=10)).isoformat()
    assert c['promesa'] is None  # la promesa venció ayer sin marcar


def test_promesa_cumplida_no_cuenta(tablero, auth_client):
    t = tablero
    assert _get(auth_client, con_promesa=1)['count'] == 1  # sólo A (la de D está cumplida)

    from apps.loans.models import CollectionContact
    CollectionContact.objects.filter(loan=t['A']).update(promise_kept=True)

    data = _get(auth_client)
    assert next(f for f in data['results'] if f['id'] == str(t['A'].id))['promesa'] is None
    assert data['conteos']['con_promesa'] == 0
    assert data['resumen']['promesas'] == {'monto': {}, 'prestamos': 0, 'hoy': 0}


def test_filtros_tramo_con_promesa_sin_gestion_y_sin_cobrador(tablero, auth_client):
    t = tablero
    ids = lambda **p: {f['id'] for f in _get(auth_client, **p)['results']}  # noqa: E731
    uno = lambda k: {str(t[k].id)}  # noqa: E731

    assert ids(tramo='1-30') == uno('A')
    assert ids(tramo='31-60') == uno('B')
    assert ids(tramo='61-90') == uno('C')
    assert ids(tramo='90+') == uno('D')
    assert ids(con_promesa=1) == uno('A')
    assert ids(sin_gestion=1) == uno('B') | uno('C')  # A (3 días) y D (1 día) están gestionados
    assert ids(collector='none') == uno('B') | uno('C') | uno('D')
    assert ids(collector=t['carlos'].pk) == uno('A')
    assert ids(tramo='31-60', sin_gestion=1, collector='none') == uno('B')

    assert auth_client.get(URL, {'tramo': '5-9'}).status_code == 400
    assert auth_client.get(URL, {'collector': 'abc'}).status_code == 400


@pytest.mark.parametrize('como', ['desactivado', 'sin_permiso', 'rol_borrado'])
def test_cobrador_que_ya_no_es_elegible_cuenta_como_sin_cobrador(tablero, auth_client, tenant_schema, como):
    from apps.users.models import Role

    t = tablero
    carlos = t['carlos']
    if como == 'desactivado':
        carlos.is_active = False
        carlos.save(update_fields=['is_active'])
    elif como == 'sin_permiso':
        Role.objects.create(tenant=tenant_schema, key='ex-cobrador', name='Ex', permissions=['collections.view'])
        carlos.role = 'ex-cobrador'
        carlos.save(update_fields=['role'])
    else:
        carlos.role = 'rol-que-ya-no-existe'
        carlos.save(update_fields=['role'])

    data = _get(auth_client)
    fila = next(f for f in data['results'] if f['id'] == str(t['A'].id))
    assert fila['collector'] == carlos.pk and fila['collector_elegible'] is False
    assert data['conteos']['sin_cobrador'] == 4
    assert {f['id'] for f in _get(auth_client, collector='none')['results']} == {
        str(t[k].id) for k in 'ABCD'}


def test_busca_por_telefono_y_numero(tablero, auth_client):
    t = tablero

    assert [f['id'] for f in _get(auth_client, search='555-1234')['results']] == [str(t['A'].id)]
    assert [f['id'] for f in _get(auth_client, search='+1 809 555 1234')['results']] == [str(t['A'].id)]
    assert [f['id'] for f in _get(auth_client, search=t['C'].loan_number)['results']] == [str(t['C'].id)]
    # Una búsqueda sólo de dígitos (el año del número «LN-2026-…») también mira el número de préstamo.
    anio = t['C'].loan_number.split('-')[1]
    assert anio.isdigit() and _get(auth_client, search=anio)['count'] == 4
    # Apellido fijo y único: el de Faker puede repetirse en otros clientes del tablero.
    cliente_d = t['D'].customer
    cliente_d.first_name, cliente_d.last_name = 'Juana', 'Zubizarreta-Test'
    cliente_d.save(update_fields=['first_name', 'last_name'])
    assert [f['id'] for f in _get(auth_client, search='juana Zubizarreta-Test')['results']] == [str(t['D'].id)]
    assert _get(auth_client, search='zzzz')['count'] == 0


def test_ordena_por_vencido_desc(tablero, auth_client):
    t = tablero

    assert _numeros(_get(auth_client, ordering='-vencido')) == [t[k].loan_number for k in 'DCBA']
    assert _numeros(_get(auth_client, ordering='vencido')) == [t[k].loan_number for k in 'ABCD']
    assert _numeros(_get(auth_client, ordering='dias')) == [t[k].loan_number for k in 'ABCD']
    assert _numeros(_get(auth_client, ordering='-mora'))[0] == t['A'].loan_number
    # Sin gestión al final en los dos sentidos.
    assert _numeros(_get(auth_client, ordering='ultima_gestion'))[-1] == t['B'].loan_number
    assert _numeros(_get(auth_client, ordering='-ultima_gestion'))[-1] == t['B'].loan_number
    assert _numeros(_get(auth_client, ordering='numero')) == sorted(t[k].loan_number for k in 'ABCD')
    assert auth_client.get(URL, {'ordering': 'saldo'}).status_code == 400


def test_resumen_y_conteos_no_dependen_del_filtro(tablero, auth_client):
    from apps.loans.models import Loan

    base = _get(auth_client)
    filtrado = _get(auth_client, tramo='90+', collector='none')

    assert filtrado['count'] == 1
    assert filtrado['resumen'] == base['resumen']
    assert filtrado['conteos'] == base['conteos']
    assert base['conteos'] == {'todos': 4, '1-30': 1, '31-60': 1, '61-90': 1, '90+': 1,
                               'con_promesa': 1, 'sin_gestion': 2, 'sin_cobrador': 3}
    en_mora = Loan.objects.filter(loan_number__in=_numeros(base))
    saldo = sum(l.outstanding_balance.amount for l in en_mora)
    cartera = sum(l.outstanding_balance.amount for l in Loan.objects.filter(status__in=('active', 'defaulted')))
    assert base['resumen'] == {
        'saldo_en_riesgo': {'DOP': f'{saldo:.2f}'},
        'pct_cartera': {'DOP': float((saldo * 100 / cartera).quantize(D('0.1')))},
        'vencido': {'DOP': '12500.00'}, 'cuotas_vencidas': 10, 'mora': {'DOP': '100.00'},
        'dias_promedio': 55,
        'promesas': {'monto': {'DOP': '500.00'}, 'prestamos': 1, 'hoy': 0},
    }
    assert 0 < base['resumen']['pct_cartera']['DOP'] < 100


def test_promesa_de_hoy_cuenta_en_resumen(tablero, auth_client):
    from apps.loans.models import CollectionContact

    CollectionContact.objects.filter(loan=tablero['A']).update(promise_date=tablero['hoy'])

    assert _get(auth_client)['resumen']['promesas'] == {'monto': {'DOP': '500.00'}, 'prestamos': 1, 'hoy': 1}


def test_sin_mora_el_tablero_sale_vacio(prestamo, auth_client, policy):  # noqa: F811
    data = _get(auth_client)

    assert data['count'] == 0 and data['results'] == []
    assert data['resumen'] == {'saldo_en_riesgo': {}, 'pct_cartera': {}, 'vencido': {},
                               'cuotas_vencidas': 0, 'mora': {}, 'dias_promedio': 0,
                               'promesas': {'monto': {}, 'prestamos': 0, 'hoy': 0}}
    assert set(data['conteos'].values()) == {0}


def test_numero_de_consultas_no_crece_con_los_prestamos(tablero, auth_client, prestamo):  # noqa: F811
    from django.db import connection
    from django.test.utils import CaptureQueriesContext

    with CaptureQueriesContext(connection) as antes:
        _get(auth_client)
    for n in range(5):
        prestamo(tablero['hoy'] - timedelta(days=15 + n))
    with CaptureQueriesContext(connection) as despues:
        _get(auth_client)

    assert len(despues) == len(antes)


def test_exige_collections_view(tablero, api_client, user_factory, tenant_schema):
    from apps.users.models import Role

    Role.objects.create(tenant=tenant_schema, key='solo-prestamos', name='Solo', permissions=['loans.view'])
    Role.objects.create(tenant=tenant_schema, key='con-cobros', name='Cobros', permissions=['collections.view'])

    api_client.force_authenticate(user=user_factory(role='solo-prestamos'))
    resp = api_client.get(URL)
    assert resp.status_code == 403
    assert resp.json()['required_permission'] == 'collections.view'

    api_client.force_authenticate(user=user_factory(role='con-cobros'))
    assert api_client.get(URL).status_code == 200
