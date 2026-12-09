"""F3b-1 · Task 5: vista previa del reparto, KPIs, filtros y exportación de pagos.

Usa el préstamo del prototipo (`payments-new.html`) de `test_payment_allocation_flow`:
45,000 flat 3 %, 12 × (3,750 + 1,350); cuotas 1–2 pagadas, 3–4 vencidas con 500 de
mora cada una, la 5 es la siguiente. Atajos: al día 11,200, más vieja 5,600, saldar 42,550.
"""

import csv
import io
from datetime import timedelta
from decimal import Decimal

from django.utils import timezone

from apps.loans.tests.test_payment_allocation_flow import _pago_ok, politica, prototipo  # noqa: F401

D = Decimal
PREVIEW = '/api/loans/payments/preview/'


def _preview(client, loan, **extra):
    body = {'loan': str(loan.id), **extra}
    return client.post(PREVIEW, body, format='json')


def _fila(response, pago):
    filas = response.data['results'] if isinstance(response.data, dict) else response.data
    return next(f for f in filas if f['id'] == str(pago.id))


def _ids(response):
    filas = response.data['results'] if isinstance(response.data, dict) else response.data
    return {f['id'] for f in filas}


# ---------------------------------------------------------------------------
# Vista previa
# ---------------------------------------------------------------------------


def test_preview_atajos_y_reparto(auth_client, prototipo):  # noqa: F811
    response = _preview(auth_client, prototipo)
    assert response.status_code == 200, response.content
    data = response.data

    # Saldar cobra completas 3–8 (mínimo de 6 cuotas) y el capital de 9–12.
    assert data['atajos'] == {'al_dia': '11200.00', 'cuota_mas_vieja': '5600.00', 'saldar': '46600.00'}
    assert data['saldar_minimo_cuotas'] == 3
    assert data['reparto'] is None
    assert data['error'] is None
    assert [c['numero'] for c in data['cuotas']] == list(range(3, 13))
    tres = data['cuotas'][0]
    assert set(tres) == {
        'schedule_id', 'numero', 'vence', 'mora', 'interes', 'capital', 'debe', 'vencida', 'dias_atraso',
    }
    assert (tres['mora'], tres['interes'], tres['capital'], tres['debe']) == (
        '500.00', '1350.00', '3750.00', '5600.00',
    )
    assert tres['vencida'] is True and tres['dias_atraso'] > 30
    cinco = data['cuotas'][2]
    assert cinco['vencida'] is False and cinco['dias_atraso'] == 0
    assert data['politica'] == {
        'orden': ['late_fee', 'interest', 'principal'], 'modo': 'por_cuota', 'sobrante': 'abono_ultimas',
    }
    assert set(data['mora_regla']) >= {'monto', 'dias_gracia'}
    # Sin monto, «después» es el estado de hoy.
    assert data['despues']['balance_capital'] == '37500.00'
    assert data['despues']['vencido_pendiente'] == '11200.00'
    assert data['despues']['pagadas'] == 2
    assert data['despues']['al_dia'] is False

    response = _preview(auth_client, prototipo, amount='20000.00')
    assert response.status_code == 200, response.content
    data = response.data
    lineas = data['reparto']['lineas']
    assert len(lineas) == 4
    assert data['reparto']['total'] == '20000.00'
    assert [(ln['numero'], ln['tipo'], ln['completa']) for ln in lineas] == [
        (3, 'cuota', True), (4, 'cuota', True), (5, 'cuota', True), (12, 'abono', False),
    ]
    assert lineas[3]['capital'] == '3700.00' and lineas[3]['falta'] == '1400.00'
    assert set(lineas[0]) == {
        'schedule_id', 'numero', 'tipo', 'mora', 'interes', 'capital', 'interes_condonado', 'completa', 'falta',
    }
    assert D(data['despues']['balance_capital']) == D('37500') - D('3750') * 3 - D('3700')
    assert data['despues'] == {
        'balance_capital': '22550.00',
        'vencido_pendiente': '0.00',
        'pagadas': 5,
        'parcial': 12,
        'al_dia': True,
    }


def test_preview_monto_excedido_trae_error(auth_client, prototipo):  # noqa: F811
    from apps.cashbox.models import CashMovement
    from apps.loans.models import LoanPayment, PaymentAllocation

    antes = (LoanPayment.objects.count(), PaymentAllocation.objects.count(), CashMovement.objects.count())

    response = _preview(auth_client, prototipo, amount='50000.00')
    assert response.status_code == 200, response.content
    assert response.data['reparto'] is None
    assert response.data['error'] == 'El monto supera lo que se debe para saldar: RD$ 46,600.00.'

    # Una vista previa válida tampoco escribe nada.
    assert _preview(auth_client, prototipo, amount='46600.00').data['error'] is None
    assert (LoanPayment.objects.count(), PaymentAllocation.objects.count(), CashMovement.objects.count()) == antes
    prototipo.refresh_from_db()
    assert prototipo.payment_schedules.get(installment_number=3).status != 'paid'


def test_preview_sin_minimo_de_cuotas_al_saldar(auth_client, prototipo, politica):  # noqa: F811
    prototipo.early_payoff_min_installments = 0  # contrato sin la cláusula SEXTO
    prototipo.save(update_fields=['early_payoff_min_installments'])
    data = _preview(auth_client, prototipo).data
    assert data['atajos']['saldar'] == '42550.00'
    assert data['saldar_minimo_cuotas'] == 0


def test_preview_juzga_el_atraso_a_la_fecha_del_pago(auth_client, prototipo):  # noqa: F811
    # Con fecha de hace 20 días la cuota 4 aún no vencía: «al día» es sólo la 3.
    fecha = timezone.localdate() - timedelta(days=20)
    response = _preview(auth_client, prototipo, payment_date=str(fecha))
    assert response.status_code == 200, response.content
    assert response.data['atajos']['al_dia'] == '5600.00'


def test_preview_valida_el_cuerpo(auth_client, prototipo):  # noqa: F811
    response = auth_client.post(PREVIEW, {}, format='json')
    assert response.status_code == 400
    assert 'loan' in response.data
    response = _preview(auth_client, prototipo, amount='0')
    assert response.status_code == 400
    assert 'amount' in response.data


# ---------------------------------------------------------------------------
# Lista y detalle
# ---------------------------------------------------------------------------


def test_lista_trae_cuotas_label_y_cobro(auth_client, prototipo):  # noqa: F811
    dos = _pago_ok(auth_client, prototipo, '11200.00')
    cinco = _pago_ok(auth_client, prototipo, '5100.00')
    abono = _pago_ok(auth_client, prototipo, '8850.00')  # cuota 6 + abono a la 12

    response = auth_client.get('/api/loans/payments/', {'loan': str(prototipo.id)})
    assert response.status_code == 200, response.content

    fila = _fila(response, dos)
    assert fila['cuotas_label'] == 'cuotas 3–4'
    assert _fila(response, cinco)['cuotas_label'] == 'cuota 5'
    assert _fila(response, abono)['cuotas_label'] == 'cuota 6 + abono'
    assert fila['customer_id'] == str(prototipo.customer_id)
    assert fila['customer_id_number'] == prototipo.customer.id_number
    assert fila['created_by_name'] == (auth_client.user.get_full_name() or auth_client.user.email)
    assert 'created_at' in fila
    assert 'allocations' not in fila and 'efecto' not in fila


def test_etiqueta_de_cuotas():
    from apps.loans.services.payment_summary import etiqueta_cuotas

    assert etiqueta_cuotas([(3, 'cuota')]) == 'cuota 3'
    assert etiqueta_cuotas([(4, 'cuota'), (3, 'cuota')]) == 'cuotas 3–4'
    assert etiqueta_cuotas([(12, 'abono')]) == 'abono a capital'
    assert etiqueta_cuotas([(12, 'abono'), (11, 'abono')]) == 'abono a capital'
    assert etiqueta_cuotas([(3, 'cuota'), (4, 'cuota'), (5, 'cuota'), (12, 'abono')]) == 'cuotas 3–5 + abono'
    assert etiqueta_cuotas([]) is None


def test_detalle_trae_lineas_y_efecto(auth_client, prototipo):  # noqa: F811
    pago = _pago_ok(auth_client, prototipo, '7000.00')
    despues = _pago_ok(auth_client, prototipo, '5000.00')  # posterior: no cambia el efecto del primero

    response = auth_client.get(f'/api/loans/payments/{pago.id}/')
    assert response.status_code == 200, response.content
    data = response.data

    tres, cuatro = prototipo.payment_schedules.filter(installment_number__in=[3, 4]).order_by('installment_number')
    assert data['allocations'] == [
        {
            'schedule': str(tres.id), 'numero': 3, 'vence': str(tres.due_date), 'kind': 'cuota',
            'late_fee_paid': '500.00', 'interest_paid': '1350.00', 'principal_paid': '3750.00',
            'interest_waived': '0.00', 'currency': 'DOP', 'completa': True, 'falta': '0.00',
        },
        {
            'schedule': str(cuatro.id), 'numero': 4, 'vence': str(cuatro.due_date), 'kind': 'cuota',
            'late_fee_paid': '500.00', 'interest_paid': '900.00', 'principal_paid': '0.00',
            'interest_waived': '0.00', 'currency': 'DOP', 'completa': False, 'falta': '4200.00',
        },
    ]
    assert data['efecto'] == {
        'balance_antes': '37500.00',
        'balance_despues': '33750.00',
        'vencido_pendiente': '4200.00',
        'pagadas': 3,
        'parcial': 4,
    }

    data = auth_client.get(f'/api/loans/payments/{despues.id}/').data
    assert data['efecto']['balance_antes'] == '33750.00'
    assert data['efecto']['vencido_pendiente'] == '0.00'
    assert data['efecto']['pagadas'] == 4


# ---------------------------------------------------------------------------
# Filtros, orden y búsqueda
# ---------------------------------------------------------------------------


def test_filtro_por_mes_y_cedula(auth_client, prototipo, active_loan, user_factory):  # noqa: F811
    from apps.loans.models import LoanPayment

    cliente = prototipo.customer
    cliente.id_number = '002-1234567-9'
    cliente.save()
    pagos_prototipo = set(str(p) for p in LoanPayment.objects.filter(loan=prototipo).values_list('id', flat=True))
    otro = _pago_ok(auth_client, active_loan, '100.00')

    response = auth_client.get('/api/loans/payments/', {'search': '00212345679'})
    assert response.status_code == 200, response.content
    assert _ids(response) == pagos_prototipo
    assert _ids(auth_client.get('/api/loans/payments/', {'search': '002-1234567-9'})) == pagos_prototipo
    assert _ids(auth_client.get('/api/loans/payments/', {'search': cliente.last_name})) == pagos_prototipo
    assert _ids(auth_client.get('/api/loans/payments/', {'search': otro.payment_number})) == {str(otro.id)}

    # Mes y rango de fechas por payment_date.
    hoy = timezone.localdate()
    pasado = (hoy.replace(day=1) - timedelta(days=1)).replace(day=10)
    LoanPayment.objects.filter(pk=otro.pk).update(payment_date=pasado)
    mes = pasado.strftime('%Y-%m')
    assert _ids(auth_client.get('/api/loans/payments/', {'month': mes})) == {str(otro.id)}
    assert _ids(auth_client.get('/api/loans/payments/', {'month': hoy.strftime('%Y-%m')})) == pagos_prototipo
    assert _ids(auth_client.get('/api/loans/payments/', {
        'date_from': str(pasado), 'date_to': str(pasado),
    })) == {str(otro.id)}
    assert auth_client.get('/api/loans/payments/', {'month': '2026-13'}).status_code == 400

    # Quién cobró.
    cobrador = user_factory(role='collector')
    LoanPayment.objects.filter(pk=otro.pk).update(created_by=cobrador)
    assert _ids(auth_client.get('/api/loans/payments/', {'created_by': cobrador.pk})) == {str(otro.id)}

    # Orden en el servidor por las columnas de la tabla.
    for campo in ('payment_date', 'created_at', 'amount', 'payment_number', 'payment_method', 'status',
                  'loan__customer__first_name', 'created_by__first_name', 'created_by__last_name',
                  'principal_paid'):
        assert auth_client.get('/api/loans/payments/', {'ordering': f'-{campo}'}).status_code == 200
    response = auth_client.get('/api/loans/payments/', {'ordering': 'amount'})
    montos = [D(f['amount']) for f in response.data['results']]
    assert montos == sorted(montos)


# ---------------------------------------------------------------------------
# KPIs
# ---------------------------------------------------------------------------


def test_stats_mes_y_metodos(auth_client, active_loan, user_factory):
    from apps.loans.models import LoanPayment

    _pago_ok(auth_client, active_loan, '100.00')
    _pago_ok(auth_client, active_loan, '100.00')
    transferencia = _pago_ok(auth_client, active_loan, '100.00', payment_method='bank_transfer')
    revertido = _pago_ok(auth_client, active_loan, '40.00')
    LoanPayment.objects.filter(pk=revertido.pk).update(status='reversed')
    LoanPayment.objects.filter(pk=transferencia.pk).update(created_by=user_factory(role='collector'))

    response = auth_client.get('/api/loans/payments/stats/')
    assert response.status_code == 200, response.content
    data = response.data

    assert data['today'] == {'amount': {'DOP': '300.00'}, 'count': 3, 'field_count': 1}
    assert data['month']['amount'] == {'DOP': '300.00'}
    assert data['month']['count'] == 3
    assert data['methods'] == [
        {'method': 'cash', 'amount': {'DOP': '200.00'}, 'pct': '66.67'},
        {'method': 'bank_transfer', 'amount': {'DOP': '100.00'}, 'pct': '33.33'},
    ]
    assert data['reversed_month'] == {'amount': {'DOP': '40.00'}, 'count': 1}
    assert data['by_status'] == {'completed': 3, 'pending': 0, 'failed': 0, 'reversed': 1, 'cancelled': 0}

    # Otro mes: vacío, sin dividir entre cero.
    data = auth_client.get('/api/loans/payments/stats/', {'month': '2020-01'}).data
    assert data['month'] == {
        'amount': {}, 'count': 0, 'late_fee_amount': {}, 'late_fee_installments': 0,
    }
    assert data['methods'] == []
    assert auth_client.get('/api/loans/payments/stats/', {'month': 'enero'}).status_code == 400


def test_stats_mora_del_mes(auth_client, prototipo):  # noqa: F811
    _pago_ok(auth_client, prototipo, '11200.00')

    data = auth_client.get('/api/loans/payments/stats/').data

    assert data['month']['late_fee_amount'] == {'DOP': '1000.00'}
    assert data['month']['late_fee_installments'] == 2


# ---------------------------------------------------------------------------
# Exportar
# ---------------------------------------------------------------------------


def test_export_csv_respeta_filtros(auth_client, prototipo, active_loan):  # noqa: F811
    cliente = prototipo.customer
    cliente.id_number = '002-1234567-9'
    cliente.save()
    pago = _pago_ok(auth_client, prototipo, '11200.00')
    _pago_ok(auth_client, active_loan, '100.00')

    response = auth_client.get('/api/loans/payments/export/', {'search': '00212345679', 'ordering': '-amount'})
    assert response.status_code == 200
    assert response['Content-Type'].startswith('text/csv')
    assert 'attachment' in response['Content-Disposition']
    contenido = response.content.decode('utf-8')
    assert contenido.startswith('﻿')
    filas = list(csv.reader(io.StringIO(contenido.lstrip('﻿'))))
    assert filas[0] == [
        'Recibo', 'Fecha', 'Hora', 'Cliente', 'Cédula', 'Préstamo', 'Cuotas', 'Método', 'Referencia',
        'Cobró', 'Mora', 'Interés', 'Capital', 'Monto', 'Estado',
    ]
    assert len(filas) == 1 + 3  # los dos pagos del fixture + el de 11,200; nada del otro préstamo
    primera = dict(zip(filas[0], filas[1], strict=True))
    assert primera['Recibo'] == pago.payment_number
    assert primera['Cédula'] == '002-1234567-9'
    assert primera['Cuotas'] == 'cuotas 3–4'
    assert primera['Método'] == 'Efectivo'
    assert (primera['Mora'], primera['Interés'], primera['Capital'], primera['Monto']) == (
        '1000.00', '2700.00', '7500.00', '11200.00',
    )
    assert primera['Estado'] == 'Completado'


def test_export_neutraliza_formulas(auth_client, active_loan):
    cliente = active_loan.customer
    cliente.first_name = '=HYPERLINK("x")'
    cliente.save()
    _pago_ok(auth_client, active_loan, '100.00', reference_number='+123')

    contenido = auth_client.get('/api/loans/payments/export/').content.decode('utf-8')
    filas = list(csv.reader(io.StringIO(contenido.lstrip('﻿'))))
    fila = dict(zip(filas[0], filas[1], strict=True))
    assert fila['Cliente'].startswith("'=")
    assert fila['Referencia'] == "'+123"


# ---------------------------------------------------------------------------
# Permisos
# ---------------------------------------------------------------------------


def test_permisos(api_client, user_factory, prototipo):  # noqa: F811
    api_client.force_authenticate(user=user_factory(role='viewer'))

    response = _preview(api_client, prototipo)
    assert response.status_code == 403
    assert response.json()['required_permission'] == 'payments.create'
    assert api_client.get('/api/loans/payments/stats/').status_code == 200
    assert api_client.get('/api/loans/payments/export/').status_code == 200

    api_client.force_authenticate(user=user_factory(role='cashier'))
    assert _preview(api_client, prototipo).status_code == 200


def test_orden_por_quien_cobro_y_por_capital(auth_client, prototipo, user_factory):  # noqa: F811
    from apps.loans.models import LoanPayment

    pagos = list(LoanPayment.objects.filter(loan=prototipo).order_by('created_at'))
    assert len(pagos) == 2
    zoe = user_factory(first_name='Zoe', last_name='Ruiz')
    ana = user_factory(first_name='Ana', last_name='Ruiz')
    LoanPayment.objects.filter(pk=pagos[0].pk).update(created_by=zoe)
    LoanPayment.objects.filter(pk=pagos[1].pk).update(created_by=ana)

    def nombres(ordering):
        response = auth_client.get('/api/loans/payments/', {'ordering': ordering, 'loan': str(prototipo.id)})
        assert response.status_code == 200
        return [f['created_by_name'] for f in response.data['results']]

    assert nombres('created_by__first_name,created_by__last_name') == ['Ana Ruiz', 'Zoe Ruiz']
    assert nombres('-created_by__first_name,-created_by__last_name') == ['Zoe Ruiz', 'Ana Ruiz']

    LoanPayment.objects.filter(pk=pagos[0].pk).update(principal_paid=D('100.00'))
    response = auth_client.get('/api/loans/payments/', {'ordering': 'principal_paid', 'loan': str(prototipo.id)})
    assert [f['id'] for f in response.data['results']] == [str(pagos[0].id), str(pagos[1].id)]
    response = auth_client.get('/api/loans/payments/', {'ordering': '-principal_paid', 'loan': str(prototipo.id)})
    assert [f['id'] for f in response.data['results']] == [str(pagos[1].id), str(pagos[0].id)]
