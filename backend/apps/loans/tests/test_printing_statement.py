"""Estado de cuenta del cliente (WeasyPrint), mismas URLs que el de ReportLab."""
from decimal import Decimal

from moneyed import Money

from apps.core.templatetags.printing import cedula, monto
from apps.core.tests.printing_utils import pdf_text


def _texto(customer) -> str:
    from apps.loans.printing.statement import render_statement

    return pdf_text(render_statement(customer))


def test_estado_cuenta_lista_prestamos_y_saldos(customer_factory, loan_factory):
    cliente = customer_factory()
    a = loan_factory(customer=cliente, principal_amount=Money(Decimal('10000.00'), 'DOP'))
    b = loan_factory(customer=cliente, principal_amount=Money(Decimal('25000.00'), 'DOP'))
    texto = _texto(cliente)

    assert a.loan_number in texto and b.loan_number in texto
    assert cliente.get_full_name() in texto
    assert cedula(cliente.id_number) in texto
    assert monto(Decimal('35000.00')) in texto  # saldo total pendiente
    assert 'Estado de cuenta' in texto or 'ESTADO DE CUENTA' in texto
    assert 'Approved' not in texto and 'Aprobado' in texto


def test_estado_cuenta_incluye_cuotas_del_cronograma(customer_factory, active_loan):
    texto = _texto(active_loan.customer)

    assert active_loan.loan_number in texto
    assert 'Activo' in texto and 'Active' not in texto
    assert '1/6' in texto and '6/6' in texto
    assert 'PRÓXIMA CUOTA' in texto.upper()
    assert 'Totales' in texto


def test_estado_cuenta_sin_prestamos_activos(customer_factory):
    texto = _texto(customer_factory())
    assert 'no tiene préstamos activos' in texto


def test_estado_cuenta_ignora_prestamos_liquidados(customer_factory, loan_factory):
    cliente = customer_factory()
    vivo = loan_factory(customer=cliente)
    pagado = loan_factory(customer=cliente, status='paid')
    texto = _texto(cliente)
    assert vivo.loan_number in texto and pagado.loan_number not in texto


def test_statement_pdf_attachment_nombre(auth_client, customer_factory, loan_factory):
    cliente = customer_factory()
    loan_factory(customer=cliente)
    response = auth_client.get(f'/api/loans/customers/{cliente.id}/statement-pdf/')

    assert response.status_code == 200
    assert response['Content-Type'] == 'application/pdf'
    assert response['Content-Disposition'] == f'attachment; filename="estado_cuenta_{cliente.customer_id}.pdf"'
    assert response.content.startswith(b'%PDF')


def test_statement_preview_inline(auth_client, customer_factory, loan_factory):
    cliente = customer_factory()
    loan_factory(customer=cliente)
    response = auth_client.get(f'/api/loans/customers/{cliente.id}/statement-preview/')

    assert response.status_code == 200
    assert response['Content-Disposition'] == f'inline; filename="estado_cuenta_{cliente.customer_id}.pdf"'
    assert response.content.startswith(b'%PDF')


def test_filtro_num_sin_prefijo_de_moneda():
    from apps.core.templatetags.printing import num

    assert num(Money(Decimal('1234.5'), 'DOP')) == '1,234.50'
    assert num(None) == '0.00'


def test_estado_cuenta_mora_es_la_pendiente(active_loan):
    """El KPI y el resumen dicen «Mora pendiente» (sin la pagada ni la condonada); la tabla sigue en bruto."""
    from apps.loans.tests.test_printing_balance import _con_mora

    loan = _con_mora(active_loan)
    texto = _texto(loan.customer)

    resumen = next(x for x in texto.splitlines() if 'Mora pendiente' in x)
    assert monto(Decimal('300.00')) in resumen and '800.00' not in resumen
    assert 'MORA PENDIENTE' in texto.upper()
    # la cifra bruta (300 + 500) sigue en el pie de la tabla, junto a «Pagado»
    assert '800.00' in texto
