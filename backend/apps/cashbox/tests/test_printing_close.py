"""Cierre de caja (WeasyPrint): carta y ticket de 80 mm, y el resumen de sesión que los alimenta."""
import io
from decimal import Decimal

import pytest
from django.utils import timezone
from pypdf import PdfReader
from rest_framework.test import APIClient

from apps.cashbox.models import CashMovement, CashRegister, CashSession, DenominationCount
from apps.core.templatetags.printing import monto, num
from apps.core.tests.printing_utils import pdf_text

pytestmark = pytest.mark.django_db
HOST = 'tenant.test.localhost'


@pytest.fixture
def cashier(user_factory):
    return user_factory(role='cashier', first_name='María', last_name='Fernández')


@pytest.fixture
def session(tenant_schema, cashier):
    """Sesión cerrada: apertura 10,000.10, entradas 41,800.20 + 500.05, salidas 1,600.10 + 2,000.00."""
    register = CashRegister.objects.create(name='Caja Principal', code='CAJA-PRN-01')
    s = CashSession.objects.create(
        register=register, cashier=cashier, opening_balance=Decimal('10000.10'), status='open',
    )
    for kind, cat, amount, desc in (
        ('inflow', 'loan_payment', '41800.20', 'Cobros de cuotas'),
        ('inflow', 'late_fee', '500.05', 'Mora cobrada'),
        ('outflow', 'expense', '1600.10', 'Compra de papel térmico'),
        ('outflow', 'withdrawal', '2000.00', 'Viáticos cobradores'),
    ):
        CashMovement.objects.create(
            session=s, movement_type=kind, category=cat, amount=Decimal(amount),
            description=desc, recorded_by=cashier,
        )
    s.closing_balance = Decimal('48000.00')
    s.expected_balance = Decimal('48700.25')
    s.difference = Decimal('-700.25')
    s.closing_notes = 'Faltante por revisar'
    s.closed_at = timezone.now()
    s.closed_by = cashier
    s.status = 'closed'
    s.save()
    DenominationCount.objects.create(session=s, count_type='closing', bills_2000=12, bills_1000=15, bills_500=10,
                                     bills_100=12, coins_25=4, coins_1=20)
    return s


def _client(user):
    client = APIClient(HTTP_HOST=HOST)
    client.force_authenticate(user=user)
    return client


def test_session_summary_conserva_claves_y_valores(session, cashier):
    """Regresión: lo que devuelve /summary/ no cambia al extraer session_summary_data."""
    response = _client(cashier).get(f'/api/cashbox/sessions/{session.id}/summary/')

    assert response.status_code == 200
    data = response.json()
    assert list(data) == [
        'session_id', 'register', 'status', 'currency', 'opened_at', 'closed_at', 'opening_balance',
        'total_inflows', 'total_outflows', 'expected_balance', 'closing_balance', 'difference',
        'inflows_by_category', 'outflows_by_category', 'otras_monedas', 'movement_count',
    ]
    assert data['session_id'] == str(session.id)
    assert data['register'] == 'Caja Principal'
    assert data['status'] == 'closed'
    assert data['opening_balance'] == 10000.1
    assert data['total_inflows'] == 42300.25
    assert data['total_outflows'] == 3600.1
    assert data['expected_balance'] == 10000.1 + 42300.25 - 3600.1
    assert data['closing_balance'] == 48000.0
    assert data['difference'] == -700.25
    assert sorted(data['inflows_by_category'], key=lambda c: c['category']) == [
        {'category': 'late_fee', 'total': 500.05}, {'category': 'loan_payment', 'total': 41800.2},
    ]
    assert sorted(data['outflows_by_category'], key=lambda c: c['category']) == [
        {'category': 'expense', 'total': 1600.1}, {'category': 'withdrawal', 'total': 2000.0},
    ]
    assert data['movement_count'] == 4


def test_session_summary_data_usa_decimales(session):
    from apps.cashbox.printing import session_summary_data

    data = session_summary_data(session)

    assert data['opening_balance'] == Decimal('10000.10')
    assert data['total_inflows'] == Decimal('42300.25')
    assert data['total_outflows'] == Decimal('3600.10')
    assert data['expected_balance'] == Decimal('48700.25')
    assert isinstance(data['total_inflows'], Decimal)


def _pdf(session, formato='carta') -> bytes:
    from apps.cashbox.printing import render_session_close

    return render_session_close(session, formato)


def test_cierre_carta_cifras(session):
    texto = pdf_text(_pdf(session))

    assert 'Cierre de caja' in texto or 'CIERRE DE CAJA' in texto
    assert 'Caja Principal' in texto
    assert 'María Fernández' in texto
    assert num(Decimal('10000.10')) in texto            # fondo inicial
    assert num(Decimal('42300.25')) in texto            # entradas
    assert num(Decimal('3600.10')) in texto             # salidas
    assert num(Decimal('48700.25')) in texto            # esperado = apertura + entradas - salidas
    assert num(Decimal('48000.00')) in texto            # contado
    assert num(Decimal('-700.25')) in texto or '700.25' in texto
    assert 'Faltante por revisar' in texto
    assert 'Compra de papel térmico' in texto           # egresos del turno
    # arqueo por DenominationCount: 12 x 2,000 = 24,000.00
    assert num(Decimal('24000')) in texto
    assert num(Decimal(session.denomination_counts.get().total)) in texto


def test_cierre_carta_distingue_cuadra_de_diferencia(session):
    assert 'CUADRA' not in pdf_text(_pdf(session))
    session.difference = Decimal('0.00')
    session.save()
    assert 'CUADRA' in pdf_text(_pdf(session))


def test_cierre_ticket_80mm(session):
    pdf = _pdf(session, 'ticket')
    box = PdfReader(io.BytesIO(pdf)).pages[0].mediabox
    assert abs(float(box.width) - 226.8) <= 1
    texto = pdf_text(pdf)
    assert 'CIERRE DE CAJA' in texto.upper()
    assert 'Caja Principal' in texto
    assert monto(Decimal('10000.10')) in texto or num(Decimal('10000.10')) in texto
    assert num(Decimal('48700.25')) in texto
    assert num(Decimal('48000.00')) in texto
    assert '700.25' in texto
    assert '2000x12' in texto


def test_cierre_formato_invalido_lanza(session):
    from apps.cashbox.printing import render_session_close

    with pytest.raises(ValueError):
        render_session_close(session, 'foto')


def test_close_pdf_endpoint_carta_y_ticket(session, cashier):
    url = f'/api/cashbox/sessions/{session.id}/close-pdf/'
    client = _client(cashier)

    response = client.get(url)
    assert response.status_code == 200
    assert response['Content-Type'] == 'application/pdf'
    assert response['Content-Disposition'].startswith('attachment; filename="cierre_caja_')
    assert response.content.startswith(b'%PDF')

    ticket = client.get(url + '?formato=ticket')
    assert ticket.status_code == 200
    assert abs(float(PdfReader(io.BytesIO(ticket.content)).pages[0].mediabox.width) - 226.8) <= 1

    assert client.get(url + '?formato=foto').status_code == 400


def test_close_pdf_sesion_abierta_400(session, cashier):
    session.status = 'open'
    session.save()

    response = _client(cashier).get(f'/api/cashbox/sessions/{session.id}/close-pdf/')

    assert response.status_code == 400
    assert response.json() == {'error': 'La caja sigue abierta'}


def test_close_pdf_exige_cashbox_view(session, user_factory, tenant_schema):
    from tests.authz_helpers import cambiar_rol

    cambiar_rol(tenant_schema, 'viewer', quitar=['cashbox.view'])
    response = _client(user_factory(role='viewer')).get(f'/api/cashbox/sessions/{session.id}/close-pdf/')

    assert response.status_code == 403
    assert response.json()['required_permission'] == 'cashbox.view'


def test_cierre_carta_firma_del_supervisor_va_en_blanco(session):
    """closed_by suele ser el propio cajero: la línea «Supervisor · recibe» no lleva nombre impreso."""
    texto = pdf_text(_pdf(session))

    firmas = texto[texto.upper().index('CAJERO · ENTREGA') - 40:]
    assert firmas.count('María Fernández') == 1            # solo la firma del cajero
    antes = texto[:texto.upper().index('SUPERVISOR · RECIBE')]
    assert antes.rstrip().splitlines()[-1].strip() != 'María Fernández'
    assert 'Cierra' in texto                                # el encabezado conserva quién cerró


def test_cierre_imprime_el_esperado_guardado_y_cae_al_recalculado(session):
    # El documento de auditoría muestra lo que el cierre guardó, no un recálculo posterior.
    session.expected_balance = Decimal('48650.00')
    session.difference = Decimal('-650.00')
    session.save()
    texto = pdf_text(_pdf(session))
    assert num(Decimal('48650.00')) in texto and num(Decimal('48700.25')) not in texto

    session.expected_balance = None
    session.difference = None
    session.save()
    texto = pdf_text(_pdf(session))
    assert num(Decimal('48700.25')) in texto and '700.25' in texto



def _sesion_cerrada(tenant_schema, cashier, moneda, codigo, *, con_arqueo=False):
    from moneyed import Money

    caja = CashRegister.objects.create(name=f'Caja {moneda}', code=codigo)
    s = CashSession.objects.create(
        register=caja, cashier=cashier, opening_balance=Money(Decimal('1000.00'), moneda), status='open',
    )
    CashMovement.objects.create(
        session=s, movement_type='inflow', category='loan_payment', amount=Money(Decimal('500.00'), moneda),
        description='Cobro', recorded_by=cashier,
    )
    CashMovement.objects.create(
        session=s, movement_type='outflow', category='expense', amount=Money(Decimal('200.00'), moneda),
        description='Gasto menor', recorded_by=cashier,
    )
    otra = 'DOP' if moneda != 'DOP' else 'USD'
    CashMovement.objects.create(
        session=s, movement_type='inflow', category='loan_payment', amount=Money(Decimal('100.00'), otra),
        description='Cobro en otra moneda', recorded_by=cashier,
    )
    CashMovement.objects.create(
        session=s, movement_type='outflow', category='expense', amount=Money(Decimal('30.00'), otra),
        description='Gasto en otra moneda', recorded_by=cashier,
    )
    s.closing_balance = Money(Decimal('1300.00'), moneda)
    s.expected_balance = Money(Decimal('1300.00'), moneda)
    s.difference = Money(Decimal('0.00'), moneda)
    s.closed_at = timezone.now()
    s.closed_by = cashier
    s.status = 'closed'
    s.save()
    if con_arqueo:
        DenominationCount.objects.create(session=s, count_type='closing', bills_2000=1, bills_1000=1)
    return s


def test_cierre_en_usd_usa_su_simbolo_y_avisa_de_otras_monedas(tenant_schema, cashier):
    s = _sesion_cerrada(tenant_schema, cashier, 'USD', 'CAJA-USD-01', con_arqueo=True)
    for formato in ('carta', 'ticket'):
        texto = pdf_text(_pdf(s, formato))
        assert 'US$ 1,000.00' in texto and 'US$ 1,300.00' in texto
        assert 'RD$' not in texto.replace('RD$ 70.00', '').replace('(RD$)', '')  # sólo el neto de la otra moneda
        assert 'Otras monedas en caja: RD$ 70.00 (no cuentan en este cuadre)' in texto.replace('\n', ' ')
        assert 'Cobro en otra moneda' not in texto
        assert 'Gasto en otra moneda' not in texto
        assert 'Gasto menor' in texto or formato == 'ticket'
        assert '+ Entradas (1)' in texto and ('Salidas (1)' in texto)


def test_cierre_en_usd_no_imprime_el_arqueo_dominicano(tenant_schema, cashier):
    s = _sesion_cerrada(tenant_schema, cashier, 'USD', 'CAJA-USD-02', con_arqueo=True)
    texto = ' '.join(pdf_text(_pdf(s)).split())
    assert 'sólo aplica a pesos dominicanos' in texto
    assert '2,000' not in texto
    assert not any(w.startswith('2000x') for w in pdf_text(_pdf(s, 'ticket')).split())


def test_cierre_en_pesos_conserva_arqueo_y_muestra_otras_monedas(tenant_schema, cashier):
    s = _sesion_cerrada(tenant_schema, cashier, 'DOP', 'CAJA-DOP-02', con_arqueo=True)
    texto = ' '.join(pdf_text(_pdf(s)).split())
    assert 'RD$ 1,300.00' in texto
    assert 'Otras monedas en caja: US$ 70.00 (no cuentan en este cuadre)' in texto
    assert 'sólo aplica a pesos dominicanos' not in texto
    assert '2,000' in texto  # arqueo por denominación


def test_cierre_sin_otras_monedas_no_dice_nada(session):
    assert 'Otras monedas' not in pdf_text(_pdf(session))


def test_cierre_cuenta_sólo_movimientos_de_su_moneda(tenant_schema, cashier):
    from apps.cashbox.printing import close_context

    s = _sesion_cerrada(tenant_schema, cashier, 'USD', 'CAJA-USD-03')
    ctx = close_context(s)
    assert (ctx['inflow_count'], ctx['outflow_count'], ctx['movement_count']) == (1, 1, 2)
    assert [r['description'] for r in ctx['outflow_rows']] == ['Gasto menor']


def test_cierre_ticket_avisa_que_el_arqueo_no_aplica(tenant_schema, cashier):
    s = _sesion_cerrada(tenant_schema, cashier, 'USD', 'CAJA-USD-04', con_arqueo=True)
    assert 'sólo aplica a pesos dominicanos' in ' '.join(pdf_text(_pdf(s, 'ticket')).split())
