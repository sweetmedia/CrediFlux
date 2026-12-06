"""Acto de intimación de pago (WeasyPrint): texto del modelo, monto para saldar, sin variables sueltas."""
import re
from decimal import Decimal

from django.utils import timezone

from apps.core.templatetags.printing import cedula, rd
from apps.core.tests.printing_utils import pdf_fonts, pdf_text


def _saldar(loan) -> Decimal:
    from apps.loans.services.payment_allocation import atajos, open_installments, politica_actual

    return atajos(open_installments(loan, timezone.localdate()), politica_actual())['saldar']


def _render(loan) -> bytes:
    from django.db import connection

    from apps.loans.printing.intimacion import render_intimacion

    return render_intimacion(loan, connection.tenant)


def _plano(texto: str) -> str:
    # Sin los guiones de corte de línea que pone la justificación («di‐ ciembre»).
    return re.sub(r'\s+', ' ', texto.replace('\u2010\n', '').replace('\u2010 ', ''))


def test_intimacion_lleva_cliente_prestamo_y_monto_para_saldar(active_loan):
    texto = _plano(pdf_text(_render(active_loan)))
    saldar = _saldar(active_loan)

    assert saldar > 0
    assert active_loan.customer.get_full_name() in texto
    assert active_loan.loan_number in texto
    assert active_loan.customer.id_number in texto or cedula(active_loan.customer.id_number) in texto
    assert f'RD$ {saldar:,.2f}' in texto
    assert texto.count(f'RD$ {saldar:,.2f}') >= 2  # (a) y (b)
    assert f'RD$ {active_loan.principal_amount.amount:,.2f}' in texto
    assert 'INTIMACIÓN DE PAGO' in texto.upper()
    assert 'UN (1) DIA FRANCO' in texto
    assert 'CERTIFICO Y DOY FE' in texto


def test_intimacion_no_deja_variables_ni_none(active_loan):
    texto = pdf_text(_render(active_loan))

    assert '{{' not in texto and '}}' not in texto
    assert 'None' not in texto


def test_intimacion_fecha_de_hoy_del_tenant(active_loan):
    from apps.loans.utils_contracts import get_spanish_month_name

    hoy = timezone.localdate()
    texto = _plano(pdf_text(_render(active_loan)))

    assert get_spanish_month_name(hoy.month) in texto
    assert f'año {hoy.year}' in texto


def test_intimacion_firmas_en_blanco_sin_cursiva(active_loan):
    pdf = _render(active_loan)
    texto = pdf_text(pdf)

    assert 'Ministerial actuante' in texto and 'Recibido por' in texto
    assert not any('Script' in f or 'Cursive' in f or 'Italic' in f and 'Garamond' not in f for f in pdf_fonts(pdf))


def test_intimacion_pdf_adjunto(auth_client, active_loan):
    response = auth_client.get(f'/api/loans/{active_loan.id}/intimacion-pdf/')

    assert response.status_code == 200
    assert response['Content-Type'] == 'application/pdf'
    assert response['Content-Disposition'] == f'attachment; filename="intimacion_{active_loan.loan_number}.pdf"'
    assert response.content.startswith(b'%PDF')


def test_intimacion_pdf_inline(auth_client, active_loan):
    response = auth_client.get(f'/api/loans/{active_loan.id}/intimacion-pdf/?inline=1')

    assert response['Content-Disposition'] == f'inline; filename="intimacion_{active_loan.loan_number}.pdf"'


def test_intimacion_exige_el_permiso_de_generar_contratos(api_client, user_factory, active_loan, tenant_schema):
    from tests.authz_helpers import cambiar_rol

    cambiar_rol(tenant_schema, 'viewer', quitar=('contracts.create',), dar=('loans.view',))
    api_client.force_authenticate(user=user_factory(role='viewer'))

    response = api_client.get(f'/api/loans/{active_loan.id}/intimacion-pdf/')

    assert response.status_code == 403
    assert response.json()['required_permission'] == 'contracts.create'


def test_intimacion_sin_oficial_no_imprime_na_y_con_oficial_tampoco(active_loan, admin_user):
    assert active_loan.loan_officer is None
    assert 'N/A' not in pdf_text(_render(active_loan))

    # Aun con oficial, el presidente de la empresa no es el oficial del préstamo: va en blanco.
    active_loan.loan_officer = admin_user
    active_loan.save()
    texto = pdf_text(_render(active_loan))
    assert 'N/A' not in texto
    assert admin_user.get_full_name() not in texto or admin_user.get_full_name() == ''
