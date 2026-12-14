"""F3b-1 · Task 6: recibo por cuota y WhatsApp al registrar el pago.

Mismo préstamo del prototipo que `test_payment_allocation_flow`: cuotas 3–4 vencidas
con mora, la 5 es la siguiente. El texto del PDF se lee sin comprimir (no hay lector de
PDF en las dependencias): `pageCompression = 0` deja el contenido en claro.
"""

from decimal import Decimal
from unittest import mock

import pytest
from django.utils import timezone
from moneyed import Money

from apps.core.templatetags.printing import cedula
from apps.core.tests.printing_utils import pdf_text
from apps.loans.models_impresiones import ImpresionDocumento
from apps.loans.tests.test_payment_allocation_flow import _pago_ok, _pagar, politica, prototipo  # noqa: F401

D = Decimal


def _texto(pago, formato: str = 'carta') -> str:
    from apps.loans.printing.receipt import render_receipt

    return pdf_text(render_receipt(pago, formato))


def _tamano_pagina(pdf: bytes):
    import io

    from pypdf import PdfReader

    box = PdfReader(io.BytesIO(pdf)).pages[0].mediabox
    return float(box.width), float(box.height)


def test_recibo_lista_cuotas(auth_client, prototipo):  # noqa: F811
    pago = _pago_ok(auth_client, prototipo, '11200.00')
    texto = _texto(pago)

    assert 'Cuota 3' in texto and 'Cuota 4' in texto
    assert 'Cuota 3 · mora' in texto
    assert 'TOTAL' in texto
    assert 'Nuevo balance' in texto
    assert 'Atendi' in texto
    # 45,000 − 3,750 × 2 (cuotas 1–2) − 3,750 × 2 (este pago) = 30,000.00
    assert 'RD$ 30,000.00' in texto


@pytest.mark.parametrize('formato', ['carta', 'ticket'])
def test_recibo_trae_los_datos_del_pago(auth_client, prototipo, formato):  # noqa: F811
    pago = _pago_ok(auth_client, prototipo, '11200.00')
    texto = _texto(pago, formato)
    cliente = prototipo.customer

    assert cliente.get_full_name() in texto
    assert cedula(cliente.id_number) in texto
    assert prototipo.loan_number in texto
    assert pago.payment_number in texto
    assert 'Cuota 3 · mora' in texto and 'Cuota 4 · capital' in texto
    assert 'RD$ 30,000.00' in texto  # nuevo balance
    assert pago.created_by.get_full_name() in texto  # Atendió
    assert 'Atendió' in texto
    if formato == 'carta':
        assert 'Efectivo' in texto and 'Referencia' in texto
        assert 'Estado del préstamo' in texto
    else:
        assert 'EFECTIVO' in texto


def test_recibo_con_referencia_y_estado_en_espanol(auth_client, prototipo):  # noqa: F811
    pago = _pago_ok(auth_client, prototipo, '5600.00')
    pago.reference_number = 'REF-778899'
    pago.save()
    assert 'REF-778899' in _texto(pago)
    assert 'REF-778899' in _texto(pago, 'ticket')
    texto = _texto(pago)
    assert 'Activo' in texto and 'Active' not in texto


def test_estados_del_prestamo_en_espanol():
    from types import SimpleNamespace

    from apps.loans.printing import loan_status_label

    assert loan_status_label(SimpleNamespace(status='paid')) == 'Liquidado'
    assert loan_status_label(SimpleNamespace(status='written_off')) == 'Castigado'
    assert loan_status_label(SimpleNamespace(status='defaulted')) == 'En mora'
    desconocido = SimpleNamespace(status='x', get_status_display=lambda: 'Raro')
    assert loan_status_label(desconocido) == 'Raro'


def test_recibo_con_abono_a_capital(auth_client, prototipo):  # noqa: F811
    pago = _pago_ok(auth_client, prototipo, '20000.00')
    assert 'Abono a capital' in _texto(pago)


def test_recibo_sin_cronograma_sigue_igual(loan_factory, auth_client):
    loan = loan_factory(principal_amount=Money(D('10000.00'), 'DOP'))
    loan.status = 'active'
    loan.save()
    assert not loan.payment_schedules.exists()
    pago = _pago_ok(auth_client, loan, '1000.00')
    assert pago.allocations.count() == 0

    texto = _texto(pago)
    assert 'Capital pagado' in texto and 'Mora pagada' in texto
    assert 'Aplicación general' in texto
    ticket = _texto(pago, 'ticket')
    assert 'Capital pagado' in ticket and 'Aplicación general' in ticket
    assert 'Nuevo balance' in texto


def test_recibo_ticket(auth_client, prototipo):  # noqa: F811
    from apps.loans.printing.receipt import render_receipt

    pago = _pago_ok(auth_client, prototipo, '11200.00')
    pdf = render_receipt(pago, 'ticket')
    ancho, _alto = _tamano_pagina(pdf)
    assert abs(ancho - 226.8) <= 1
    texto = pdf_text(pdf)
    assert pago.payment_number in texto
    assert 'RD$ 11,200.00' in texto


def test_formato_desconocido_es_value_error(auth_client, prototipo):  # noqa: F811
    from apps.loans.printing.receipt import render_receipt

    pago = _pago_ok(auth_client, prototipo, '5600.00')
    with pytest.raises(ValueError):
        render_receipt(pago, 'a4')


def test_receipt_pdf_formato_por_defecto_carta(auth_client, prototipo):  # noqa: F811
    pago = _pago_ok(auth_client, prototipo, '5600.00')
    for ruta, disposicion in (('receipt-pdf', 'attachment'), ('receipt-preview', 'inline')):
        response = auth_client.get(f'/api/loans/payments/{pago.id}/{ruta}/')
        assert response.status_code == 200
        assert response['Content-Type'] == 'application/pdf'
        assert response['Content-Disposition'].startswith(disposicion)
        ancho, alto = _tamano_pagina(response.content)
        assert abs(ancho - 612) <= 1 and abs(alto - 792) <= 1                # carta: 8.5 × 11 in


def test_receipt_pdf_el_formato_viejo_media_carta_sale_en_carta(auth_client, prototipo):  # noqa: F811
    pago = _pago_ok(auth_client, prototipo, '5600.00')
    response = auth_client.get(f'/api/loans/payments/{pago.id}/receipt-pdf/?formato=media-carta')
    assert response.status_code == 200
    ancho, alto = _tamano_pagina(response.content)
    assert abs(ancho - 612) <= 1 and abs(alto - 792) <= 1
    assert ImpresionDocumento.objects.filter(objeto_id=pago.pk).latest('impreso_en').formato == 'carta'


def test_receipt_pdf_formato_ticket(auth_client, prototipo):  # noqa: F811
    pago = _pago_ok(auth_client, prototipo, '5600.00')
    response = auth_client.get(f'/api/loans/payments/{pago.id}/receipt-pdf/?formato=ticket')
    assert response.status_code == 200
    assert abs(_tamano_pagina(response.content)[0] - 226.8) <= 1


def test_receipt_pdf_formato_invalido_400(auth_client, prototipo):  # noqa: F811
    pago = _pago_ok(auth_client, prototipo, '5600.00')
    response = auth_client.get(f'/api/loans/payments/{pago.id}/receipt-pdf/?formato=a4')
    assert response.status_code == 400


def test_cuota_pagada_no_imprime_el_monto_completo_como_saldo(prototipo):  # noqa: F811
    """Un `balance` en cero es cero: no cae al total de la cuota."""
    from apps.loans.printing import saldo_de_cuota
    from apps.loans.printing.balance import balance_context

    cuotas = list(prototipo.payment_schedules.order_by('installment_number'))
    pagada, abierta = cuotas[0], cuotas[4]
    assert pagada.balance.amount == D('0.00')
    assert saldo_de_cuota(pagada) == D('0.00')
    assert saldo_de_cuota(abierta) == abierta.balance.amount

    esperado = sum((c.balance.amount for c in cuotas), D('0'))
    assert D(str(balance_context(prototipo)['tot_balance'])) == esperado


def test_alta_con_whatsapp_no_falla_si_el_servicio_falla(auth_client, prototipo):  # noqa: F811
    from apps.loans.models import LoanPayment

    servicio = mock.Mock()
    servicio.send_payment_receipt.side_effect = RuntimeError('token secreto caducado')
    with mock.patch('apps.loans.utils_whatsapp.get_whatsapp_service', return_value=servicio):
        response = _pagar(auth_client, prototipo, '5600.00', send_whatsapp=True)

    assert response.status_code == 201, response.content
    assert response.data['whatsapp']['sent'] is False
    assert response.data['whatsapp']['error']
    assert 'secreto' not in str(response.data['whatsapp'])
    assert LoanPayment.objects.filter(loan=prototipo, status='completed').count() == 3


def test_alta_con_whatsapp_enviado(auth_client, prototipo):  # noqa: F811
    prototipo.customer.phone = '8095550000'
    prototipo.customer.save()
    servicio = mock.Mock()
    servicio.send_payment_receipt.return_value = True
    with mock.patch('apps.loans.utils_whatsapp.get_whatsapp_service', return_value=servicio):
        response = _pagar(auth_client, prototipo, '5600.00', send_whatsapp=True)

    assert response.status_code == 201, response.content
    assert response.data['whatsapp'] == {'sent': True, 'error': None}
    servicio.send_payment_receipt.assert_called_once()


def test_alta_sin_telefono_avisa_sin_fallar(auth_client, prototipo):  # noqa: F811
    prototipo.customer.phone = ''
    prototipo.customer.save()
    with mock.patch('apps.loans.utils_whatsapp.get_whatsapp_service') as fabrica:
        response = _pagar(auth_client, prototipo, '5600.00', send_whatsapp=True)

    assert response.status_code == 201
    assert response.data['whatsapp']['sent'] is False
    fabrica.assert_not_called()


def test_alta_sin_send_whatsapp_no_trae_whatsapp(auth_client, prototipo):  # noqa: F811
    response = _pagar(auth_client, prototipo, '5600.00')
    assert response.status_code == 201
    assert 'whatsapp' not in response.data


def test_alta_devuelve_id_y_numero_del_pago(auth_client, prototipo):  # noqa: F811
    """La pantalla de registrar abre el detalle con el `id` de la respuesta y avisa el recibo."""
    from apps.loans.models import LoanPayment

    response = _pagar(auth_client, prototipo, '5600.00')
    assert response.status_code == 201, response.content
    pago = LoanPayment.objects.filter(loan=prototipo).order_by('-created_at').first()
    assert response.data['id'] == str(pago.id)
    assert response.data['payment_number'] == pago.payment_number


def test_nota_del_recibo_por_cuota(auth_client, prototipo):  # noqa: F811
    pago = _pago_ok(auth_client, prototipo, '5600.00')
    texto = _texto(pago)

    assert 'cuota por cuota' in texto
    assert 'mora, interés y capital' in texto


def test_nota_del_recibo_por_concepto(auth_client, prototipo, politica):  # noqa: F811
    politica(payment_allocation_mode='por_concepto', payment_concept_order='interest,late_fee,principal')
    pago = _pago_ok(auth_client, prototipo, '5600.00')
    texto = _texto(pago)

    assert 'cuota por cuota' not in texto
    assert 'El pago cubre primero el interés de las cuotas vencidas y la siguiente' in texto
    assert 'luego la mora y luego el capital' in texto


def test_ticket_muestra_la_fecha_del_pago(auth_client, prototipo):  # noqa: F811
    from datetime import timedelta

    pago = _pago_ok(auth_client, prototipo, '11200.00')
    ayer = timezone.localdate() - timedelta(days=3)
    type(pago).objects.filter(pk=pago.pk).update(payment_date=ayer)
    pago.refresh_from_db()
    texto = _texto(pago, 'ticket')

    linea = next(x for x in texto.splitlines() if 'Fecha de pago' in x)
    assert ayer.strftime('%d/%m/%Y') in linea


@pytest.mark.parametrize('formato', ['carta', 'ticket'])
@pytest.mark.parametrize('estado,sello', [('reversed', 'REVERSADO'), ('cancelled', 'ANULADO')])
def test_recibo_de_pago_anulado_lleva_sello(auth_client, prototipo, formato, estado, sello):  # noqa: F811
    pago = _pago_ok(auth_client, prototipo, '11200.00')
    assert sello not in _texto(pago, formato)
    type(pago).objects.filter(pk=pago.pk).update(status=estado, reversed_at=timezone.now())
    pago.refresh_from_db()
    texto = _texto(pago, formato)

    assert sello in texto
    assert timezone.localtime(pago.reversed_at).strftime('%d/%m/%Y') in texto
