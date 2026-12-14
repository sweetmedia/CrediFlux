"""F3b-2 · Task 2: servicio de la mesa de cobranza (`services/collections_desk.py`).

Préstamos flat de 12,000 al 2 % mensual en 12 cuotas mensuales de 1,240 (1,000 + 240),
como en `test_portfolio_service`. «hoy» = la fecha local de la financiera.

Escenario `mesa` (cada préstamo con su propio cliente, todos con teléfono salvo F):

- A: 1ª cuota hace 10 días, sin pagar, con 100 de mora → vencido 1,340. Gestión hace 3
  días (llamada, promesa para hoy, sin marcar) → «Promesa vence hoy».
- B: 1ª cuota hace 40 días; la 2ª venció hace ~10. Pago de 500 hace 35 días (interés 240 +
  capital 260 de la cuota 1) → vencido 740 + 1,240 = 1,980. Escalada hace 5 días (llamada
  sin respuesta) y visita fallida hoy (no localizable) → «Visita fallida hoy».
- C: 1ª cuota hace 20 días → 1,240. Promesa hecha hace 5 días para ayer, rota → «Promesa
  rota ayer».
- D: al día; su 1ª cuota vence hoy sin pagar → «Cuota de hoy» (vencido 0, debe 1,240 hoy).
- E: al día; su 1ª cuota vence hoy y la pagó hoy → fuera de la cola, cobrada en «Cuotas de hoy».
- F: 1ª cuota hace 100 días → 4 cuotas vencidas (100, ~70, ~40, ~10 días) = 4,960; nunca
  gestionado; su cliente no tiene teléfono.
- G: 1ª cuota hace 45 días → 2 cuotas (45, ~15) = 2,480; escalada hace 12 días (sin respuesta)
  resuelta por una llamada contestada hace 10 días.
- H: 1ª cuota hace 35 días → 2 cuotas (35, ~5) = 2,480; WhatsApp contestado hace 2 días.
- W: castigado (préstamo y cuotas `written_off`) con cuotas vencidas y promesa para hoy:
  no cuenta en nada.
"""

from datetime import date, datetime, time, timedelta
from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money

from apps.loans.tests.test_portfolio_service import _pago, prestamo  # noqa: F401 (fixture)

D = Decimal


def _momento(dia, hora=10, minuto=0):
    return timezone.make_aware(datetime.combine(dia, time(hora, minuto)))


def _gestion(loan, dia, *, tipo='phone_call', resultado='answered', hora=10, minuto=0, **extra):
    from apps.loans.models import CollectionContact

    return CollectionContact.objects.create(
        loan=loan, customer=loan.customer, contact_date=_momento(dia, hora, minuto),
        contact_type=tipo, outcome=resultado, notes='Prueba', **extra,
    )


@pytest.fixture
def mesa(prestamo, auth_client, policy, customer_factory):  # noqa: F811
    hoy = timezone.localdate()
    dia = lambda n: hoy - timedelta(days=n)  # noqa: E731

    a = prestamo(dia(10))
    a.payment_schedules.filter(installment_number=1).update(late_fee_amount=Money(D('100.00'), 'DOP'))
    _gestion(a, dia(3), resultado='promise_to_pay', promise_date=hoy)

    b = prestamo(dia(40))
    _pago(auth_client, b, '500.00', dia(35))
    escalada_b = _gestion(b, dia(5), resultado='no_answer', requires_escalation=True)
    _gestion(b, hoy, tipo='home_visit', resultado='not_reachable', hora=0, minuto=30)

    c = prestamo(dia(20))
    _gestion(c, dia(5), resultado='promise_to_pay', promise_date=dia(1), promise_kept=False)

    d = prestamo(hoy)
    e = prestamo(hoy)
    pago_e = _pago(auth_client, e, '1240.00', hoy)

    f = prestamo(dia(100), customer=customer_factory(phone=''))

    g = prestamo(dia(45))
    _gestion(g, dia(12), resultado='no_answer', requires_escalation=True)
    _gestion(g, dia(10))

    h = prestamo(dia(35))
    _gestion(h, dia(2), tipo='whatsapp')

    w = prestamo(dia(60), status='written_off')
    w.payment_schedules.update(status='written_off')
    _gestion(w, dia(2), resultado='promise_to_pay', promise_date=hoy)

    for loan in (a, b, c, d, e, f, g, h, w):
        loan.refresh_from_db()
    assert b.payment_schedules.get(installment_number=1).paid_amount.amount == D('500.00')
    assert e.payment_schedules.get(installment_number=1).status == 'paid'
    assert f.payment_schedules.filter(due_date__lt=hoy).count() == 4
    for loan in (b, g, h):
        assert loan.payment_schedules.filter(due_date__lt=hoy).count() == 2
    return {
        'hoy': hoy, 'A': a, 'B': b, 'C': c, 'D': d, 'E': e, 'F': f, 'G': g, 'H': h, 'W': w,
        'escalada_b': escalada_b, 'pago_e': pago_e,
    }


def _nombre(loan):
    return loan.customer.get_full_name()


def test_vencido_suma_cuotas_no_saldo_completo(mesa):
    from apps.loans.services.collections_desk import vencido

    # Σ pendiente de cuotas vencidas (antes de hoy), con su mora: A 1,340 + B 1,980 + C 1,240 +
    # F 4,960 + G 2,480 + H 2,480 = 14,480 en 1 + 2 + 1 + 4 + 2 + 2 = 12 cuotas de 6 préstamos.
    # No el saldo completo (serían más de 70,000); D y E no deben nada vencido; W castigado.
    # Con más de 30 días: B (40), F (100), G (45), H (35).
    assert vencido(mesa['hoy'], 'DOP') == {
        'monto': {'DOP': '14480.00'}, 'cuotas': 12, 'prestamos': 6, 'prestamos_30': 4,
    }


def test_mora_por_tramo(mesa):
    from apps.loans.services.collections_desk import mora_por_tramo

    # Por días de atraso de cada cuota:
    # 1–30: A 1,340 + B c2 1,240 + C 1,240 + F c4 1,240 + G c2 1,240 + H c2 1,240 = 7,540 (6)
    # 31–60: B c1 740 + F c3 1,240 + G c1 1,240 + H c1 1,240 = 4,460 (4)
    # 61–90: F c2 1,240; +90: F c1 1,240. % del vencido (14,480).
    assert mora_por_tramo(mesa['hoy'], 'DOP') == [
        {'tramo': '1_30', 'cuotas': 6, 'monto': D('7540.00'), 'pct': D('52.1')},
        {'tramo': '31_60', 'cuotas': 4, 'monto': D('4460.00'), 'pct': D('30.8')},
        {'tramo': '61_90', 'cuotas': 1, 'monto': D('1240.00'), 'pct': D('8.6')},
        {'tramo': '90_mas', 'cuotas': 1, 'monto': D('1240.00'), 'pct': D('8.6')},
    ]


def test_sin_gestion_7_dias(mesa):
    from apps.loans.services.collections_desk import sin_gestion

    # Más de 30 días: B (gestionado hoy), F (nunca), G (hace 10 días), H (hace 2). Sin gestión
    # en 7 días: F y G, el de más días primero.
    m = mesa
    assert sin_gestion(m['hoy']) == [
        {'loan_id': m['F'].id, 'numero': m['F'].loan_number, 'cliente': _nombre(m['F']),
         'dias_atraso': 100, 'vencido': D('4960.00'), 'moneda': 'DOP'},
        {'loan_id': m['G'].id, 'numero': m['G'].loan_number, 'cliente': _nombre(m['G']),
         'dias_atraso': 45, 'vencido': D('2480.00'), 'moneda': 'DOP'},
    ]
    # Con 11 días de ventana G sale (su gestión fue hace 10).
    assert [f['loan_id'] for f in sin_gestion(m['hoy'], dias=11)] == [m['F'].id]
    # Una gestión hace exactamente 7 días ya no cuenta: 7 días sin gestión.
    _gestion(m['H'], m['hoy'] - timedelta(days=7))
    m['H'].collection_contacts.filter(contact_type='whatsapp').delete()
    assert [f['loan_id'] for f in sin_gestion(m['hoy'])] == [m['F'].id, m['G'].id, m['H'].id]


def test_promesas_hoy_y_rotas_ayer(mesa):
    from apps.loans.services.collections_desk import promesas_hoy, promesas_rotas_ayer

    m = mesa
    # La promesa de W (castigado) no cuenta.
    assert promesas_hoy(m['hoy']) == [
        {'loan_id': m['A'].id, 'numero': m['A'].loan_number, 'cliente': _nombre(m['A']), 'moneda': 'DOP', 'vencido': D('1340.00')},
    ]
    assert promesas_rotas_ayer(m['hoy']) == [
        {'loan_id': m['C'].id, 'numero': m['C'].loan_number, 'cliente': _nombre(m['C']), 'moneda': 'DOP', 'vencido': D('1240.00')},
    ]
    # Una promesa para ayer sin marcar también está rota; la de mayor vencido primero.
    _gestion(m['H'], m['hoy'] - timedelta(days=4), resultado='promise_to_pay', promise_date=m['hoy'] - timedelta(days=1))
    assert [f['loan_id'] for f in promesas_rotas_ayer(m['hoy'])] == [m['H'].id, m['C'].id]


def test_promesas_de_prestamos_que_no_deben_hoy_no_cuentan(mesa):
    from apps.loans.services.collections_desk import (
        cola,
        promesas_cumplidas_30,
        promesas_hoy,
        promesas_rotas_ayer,
    )

    # E pagó hoy su única cuota exigible: no debe nada hoy. Una promesa suya para hoy o rota
    # ayer no es alerta, igual que no está en la cola (las cuentas cuadran con la cola).
    m = mesa
    hoy = m['hoy']
    _gestion(m['E'], hoy - timedelta(days=3), resultado='promise_to_pay', promise_date=hoy)
    _gestion(m['E'], hoy - timedelta(days=4), resultado='promise_to_pay', promise_date=hoy - timedelta(days=1))

    assert [f['loan_id'] for f in promesas_hoy(hoy)] == [m['A'].id]
    assert [f['loan_id'] for f in promesas_rotas_ayer(hoy)] == [m['C'].id]
    assert promesas_cumplidas_30(hoy)['rotas_ayer'] == 1
    assert m['E'].id not in {f['loan_id'] for f in cola(hoy, 'DOP')['filas']}


def test_escalados_sin_resolver(mesa):
    from apps.loans.services.collections_desk import escalados

    m = mesa
    # B: escalada hace 5 días, después sólo una visita fallida (no resuelve). G: resuelta
    # por la llamada contestada posterior.
    assert escalados(m['hoy']) == [{
        'contacto_id': m['escalada_b'].id,
        'loan_id': m['B'].id,
        'numero': m['B'].loan_number,
        'cliente': _nombre(m['B']),
        'moneda': 'DOP',
        'fecha': m['hoy'] - timedelta(days=5),
        'dias_atraso': 40,
        'vencido': D('1980.00'),
        'visita_fallida': {'fecha': m['hoy'], 'resultado': 'not_reachable'},
    }]


def test_cola_orden_de_prioridad(mesa):
    from apps.loans.services.collections_desk import cola

    m = mesa
    resultado = cola(m['hoy'], 'DOP')
    # Promesa de hoy (A), visita fallida hoy (B), promesa rota ayer (C), cuota de hoy (D) y
    # luego por días sin gestión × vencido: F 100 × 4,960 > G 10 × 2,480 > H 2 × 2,480.
    # E (al día, pagó hoy) y W (castigado) no entran.
    assert [f['loan_id'] for f in resultado['filas']] == [
        m[k].id for k in ('A', 'B', 'C', 'D', 'F', 'G', 'H')
    ]
    assert [f['prioridad'] for f in resultado['filas']] == [1, 2, 3, 4, 5, 6, 7]
    # En juego: lo que deben hoy, incluida la cuota de hoy de D.
    assert resultado['total'] == 7
    assert resultado['en_juego'] == {'DOP': '15720.00'}
    assert [f['vencido'] for f in resultado['filas']] == [
        D('1340.00'), D('1980.00'), D('1240.00'), D('1240.00'), D('4960.00'), D('2480.00'), D('2480.00'),
    ]

    acotada = cola(m['hoy'], 'DOP', limite=2)
    assert (acotada['total'], acotada['en_juego']) == (7, {'DOP': '15720.00'})
    assert [f['loan_id'] for f in acotada['filas']] == [m['A'].id, m['B'].id]


def test_cola_motivos_en_espanol(mesa):
    from apps.loans.services.collections_desk import cola

    m = mesa
    filas = cola(m['hoy'], 'DOP')['filas']
    assert [(f['motivo'], f['detalle'], f['accion']) for f in filas] == [
        ('Promesa vence hoy', '10 días de atraso', 'llamar'),
        ('Visita fallida hoy', '40 días de atraso', 'reprogramar'),
        ('Promesa rota ayer', '20 días de atraso', 'llamar'),
        ('Cuota de hoy', 'Al día', 'registrar_pago'),
        ('100 días sin gestión', '100 días de atraso', 'visitar'),  # sin teléfono
        ('10 días sin gestión', '45 días de atraso', 'llamar'),
        ('2 días sin gestión', '35 días de atraso', 'whatsapp'),
    ]
    assert filas[0]['numero'] == m['A'].loan_number and filas[0]['cliente'] == _nombre(m['A'])
    assert filas[0]['telefono'] == '+18095550000' and filas[4]['telefono'] is None

    # Una gestión de hoy (no una visita fallida) saca al préstamo de la cola.
    _gestion(m['G'], m['hoy'], hora=0, minuto=10)
    assert m['G'].id not in [f['loan_id'] for f in cola(m['hoy'], 'DOP')['filas']]


def test_cuotas_hoy_con_cobradas(mesa):
    from apps.loans.services.collections_desk import cuotas_hoy

    m = mesa
    resultado = cuotas_hoy(m['hoy'], moneda='DOP')
    hora = timezone.localtime(m['pago_e'].created_at).time().replace(microsecond=0)
    assert resultado == {
        'total': D('2480.00'),
        'cobrado': D('1240.00'),
        'cuotas': 2,
        'cobradas': 1,
        'filas': [
            {'loan_id': m['D'].id, 'numero': m['D'].loan_number, 'cliente': _nombre(m['D']),
             'moneda': 'DOP', 'monto': D('1240.00'), 'cobrada_a': None},
            {'loan_id': m['E'].id, 'numero': m['E'].loan_number, 'cliente': _nombre(m['E']),
             'moneda': 'DOP', 'monto': D('1240.00'), 'cobrada_a': hora},
        ],
    }


def test_cuotas_hoy_cuenta_todas_las_monedas_y_suma_solo_la_elegida(mesa):
    """Los conteos son totales (no dependen de la moneda); los montos y las filas, de la elegida."""
    from apps.loans.models import Loan
    from apps.loans.services.collections_desk import cuotas_hoy

    m = mesa
    # La cuota cobrada hoy (la de E) pasa a ser de un préstamo en US$.
    Loan.objects.filter(pk=m['E'].pk).update(principal_amount_currency='USD', outstanding_balance_currency='USD')

    en_dop = cuotas_hoy(m['hoy'], moneda='DOP')
    assert (en_dop['cuotas'], en_dop['cobradas']) == (2, 1)
    assert (en_dop['total'], en_dop['cobrado']) == (D('1240.00'), D('0.00'))
    assert [f['loan_id'] for f in en_dop['filas']] == [m['D'].id]

    en_usd = cuotas_hoy(m['hoy'], moneda='USD')
    assert (en_usd['cuotas'], en_usd['cobradas']) == (2, 1)
    assert (en_usd['total'], en_usd['cobrado']) == (D('1240.00'), D('1240.00'))
    assert [f['loan_id'] for f in en_usd['filas']] == [m['E'].id]


@pytest.fixture
def un_prestamo(prestamo, policy):  # noqa: F811
    return prestamo(date(2026, 11, 1))


def test_gestiones_semana_y_contactados(un_prestamo):
    from apps.loans.services.collections_desk import gestiones_semana

    hoy = date(2026, 12, 4)  # viernes; semana del lunes 30-nov al viernes 4-dic
    _gestion(un_prestamo, date(2026, 11, 30))
    _gestion(un_prestamo, date(2026, 11, 30), resultado='no_answer')
    _gestion(un_prestamo, date(2026, 12, 2), resultado='promise_to_pay')
    _gestion(un_prestamo, date(2026, 12, 3), hora=23, minuto=30)  # jueves en la zona local
    _gestion(un_prestamo, date(2026, 12, 4), resultado='wrong_number')
    _gestion(un_prestamo, date(2026, 12, 5))  # sábado: fuera
    _gestion(un_prestamo, date(2026, 11, 27))  # viernes anterior: fuera
    _gestion(un_prestamo, date(2026, 12, 1), resultado='not_reachable', tipo='home_visit')

    assert gestiones_semana(hoy) == {
        'dias': [
            {'dia': date(2026, 11, 30), 'gestiones': 2, 'contactados': 1},
            {'dia': date(2026, 12, 1), 'gestiones': 1, 'contactados': 0},
            {'dia': date(2026, 12, 2), 'gestiones': 1, 'contactados': 1},
            {'dia': date(2026, 12, 3), 'gestiones': 1, 'contactados': 1},
            {'dia': date(2026, 12, 4), 'gestiones': 1, 'contactados': 0},
        ],
        'gestiones': 6,
        'contactados': 3,
        'tasa_contacto': D('50.0'),
    }


def test_promesas_por_semana(un_prestamo):
    from apps.loans.services.collections_desk import promesas_por_semana

    hoy = date(2026, 12, 4)  # bloques de 7 días que terminan ayer (3-dic)
    for fecha, cumplida in (
        (date(2026, 12, 3), False), (date(2026, 12, 1), True), (date(2026, 11, 25), None),
        (date(2026, 11, 10), True), (date(2026, 12, 4), None), (date(2026, 11, 5), True),
    ):
        _gestion(un_prestamo, fecha - timedelta(days=3), resultado='promise_to_pay',
                 promise_date=fecha, promise_kept=cumplida)

    assert promesas_por_semana(hoy) == {
        'semanas': [
            {'desde': date(2026, 11, 6), 'hasta': date(2026, 11, 12), 'vencidas': 1, 'cumplidas': 1},
            {'desde': date(2026, 11, 13), 'hasta': date(2026, 11, 19), 'vencidas': 0, 'cumplidas': 0},
            {'desde': date(2026, 11, 20), 'hasta': date(2026, 11, 26), 'vencidas': 1, 'cumplidas': 0},
            {'desde': date(2026, 11, 27), 'hasta': date(2026, 12, 3), 'vencidas': 2, 'cumplidas': 1},
        ],
        'vencidas': 4,
        'cumplidas': 2,
        'cumplimiento': D('50.0'),
    }


def test_promesas_cumplidas_30(mesa):
    from apps.loans.services.collections_desk import promesas_cumplidas_30

    m = mesa
    hoy = m['hoy']
    # Con fecha en los últimos 30 días hasta ayer: la rota de C (ayer). Se agregan una
    # cumplida (G, hace 15 días), una sin marcar (H, hace 20: cuenta como no cumplida) y una
    # de hace 31 días (fuera). La de A vence hoy: todavía no cuenta.
    _gestion(m['G'], hoy - timedelta(days=25), resultado='promise_to_pay',
             promise_date=hoy - timedelta(days=15), promise_kept=True)
    _gestion(m['H'], hoy - timedelta(days=25), resultado='promise_to_pay', promise_date=hoy - timedelta(days=20))
    _gestion(m['H'], hoy - timedelta(days=40), resultado='promise_to_pay',
             promise_date=hoy - timedelta(days=31), promise_kept=True)

    assert promesas_cumplidas_30(hoy) == {'cumplidas': 1, 'vencidas': 3, 'pct': D('33.3'), 'rotas_ayer': 1}


def test_sin_datos_todo_vacio(tenant_schema):
    from apps.loans.services.collections_desk import (
        cola,
        cuotas_hoy,
        escalados,
        gestiones_semana,
        mora_por_tramo,
        prestamos_en_gestion,
        promesas_cumplidas_30,
        promesas_hoy,
        promesas_por_semana,
        promesas_rotas_ayer,
        sin_gestion,
        vencido,
    )

    hoy = timezone.localdate()
    assert prestamos_en_gestion(hoy) == {'prestamos': 0, 'clientes': 0}
    assert vencido(hoy, 'DOP') == {'monto': {}, 'cuotas': 0, 'prestamos': 0, 'prestamos_30': 0}
    assert mora_por_tramo(hoy, 'DOP') == [
        {'tramo': t, 'cuotas': 0, 'monto': D('0.00'), 'pct': None} for t in ('1_30', '31_60', '61_90', '90_mas')
    ]
    assert sin_gestion(hoy) == [] and promesas_hoy(hoy) == [] and promesas_rotas_ayer(hoy) == []
    assert escalados(hoy) == []
    assert cola(hoy, 'DOP') == {'total': 0, 'en_juego': {}, 'filas': []}
    assert cuotas_hoy(hoy, moneda='DOP') == {'total': D('0.00'), 'cobrado': D('0.00'), 'cuotas': 0, 'cobradas': 0, 'filas': []}
    semana = gestiones_semana(hoy)
    assert len(semana['dias']) == 5 and all(d['gestiones'] == d['contactados'] == 0 for d in semana['dias'])
    assert (semana['gestiones'], semana['contactados'], semana['tasa_contacto']) == (0, 0, None)
    porsemana = promesas_por_semana(hoy)
    assert len(porsemana['semanas']) == 4 and porsemana['cumplimiento'] is None
    assert promesas_cumplidas_30(hoy) == {'cumplidas': 0, 'vencidas': 0, 'pct': None, 'rotas_ayer': 0}


def test_prestamos_en_gestion(mesa, prestamo):  # noqa: F811
    from apps.loans.services.collections_desk import prestamos_en_gestion

    m = mesa
    hoy = m['hoy']
    # Con cuota vencida (A, B, C, F, G, H) o que vence en los próximos 3 días (D, hoy). E pagó
    # la de hoy y la siguiente vence en un mes; W está castigado.
    assert prestamos_en_gestion(hoy) == {'prestamos': 7, 'clientes': 7}

    prestamo(hoy + timedelta(days=3))  # vence dentro de 3 días: cuenta
    lejos = prestamo(hoy + timedelta(days=5))  # vence en 5 días: no cuenta…
    assert prestamos_en_gestion(hoy) == {'prestamos': 8, 'clientes': 8}
    # …salvo que tenga una promesa abierta.
    _gestion(lejos, hoy, resultado='promise_to_pay', promise_date=hoy + timedelta(days=1))
    assert prestamos_en_gestion(hoy) == {'prestamos': 9, 'clientes': 9}
    # Una promesa ya marcada (cumplida o rota) no la mantiene en gestión.
    lejos.collection_contacts.update(promise_kept=True)
    assert prestamos_en_gestion(hoy) == {'prestamos': 8, 'clientes': 8}
    # Dos préstamos del mismo cliente son un cliente.
    prestamo(hoy - timedelta(days=5), customer=m['A'].customer)
    assert prestamos_en_gestion(hoy) == {'prestamos': 9, 'clientes': 8}


def test_conteo_promesas_cuadra_con_las_listas(mesa):
    from apps.loans.services.collections_desk import (
        conteo_promesas,
        promesas_hoy,
        promesas_rotas_ayer,
    )

    m = mesa
    hoy = m['hoy']
    # E (no debe nada hoy) con promesas de hoy y de ayer: no cuenta, como en las listas.
    _gestion(m['E'], hoy - timedelta(days=3), resultado='promise_to_pay', promise_date=hoy)
    _gestion(m['E'], hoy - timedelta(days=4), resultado='promise_to_pay', promise_date=hoy - timedelta(days=1))
    # Dos promesas rotas ayer del mismo préstamo son un préstamo.
    _gestion(m['C'], hoy - timedelta(days=3), resultado='promise_to_pay', promise_date=hoy - timedelta(days=1))
    _gestion(m['H'], hoy - timedelta(days=4), resultado='promise_to_pay', promise_date=hoy - timedelta(days=1))

    assert conteo_promesas(hoy) == {'hoy': 1, 'rotas_ayer': 2}
    assert conteo_promesas(hoy) == {'hoy': len(promesas_hoy(hoy)), 'rotas_ayer': len(promesas_rotas_ayer(hoy))}
