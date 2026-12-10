"""«Simulación de préstamo» de la calculadora (carta): términos, KPIs y tabla de amortización.

Recibe los datos ya validados por `LoanCalculatorInputSerializer` y el resultado de
`LoanCalculatorView._calculate`; no calcula nada por su cuenta.
"""
from datetime import date
from decimal import Decimal

from django.db import connection
from django.utils import timezone

from apps.core.printing.context import letterhead
from apps.core.printing.render import render_pdf
from apps.core.templatetags.printing import monto_texto
from apps.tenants.currency import simbolo_moneda

METHOD_LABELS = {
    'saldo_insoluto': 'Saldo insoluto',
    'french': 'Francés',
    'german': 'Alemán',
    'flat': 'Flat',
}
FREQUENCY_LABELS = {
    'daily': 'diarias',
    'weekly': 'semanales',
    'biweekly': 'quincenales',
    'monthly': 'mensuales',
}
FIXED_METHODS = {'french', 'flat'}
LEYENDA = 'Simulación: no es una oferta ni un contrato.'


def _decimal(value) -> Decimal:
    return Decimal(str(value or 0))


def _date(value) -> date:
    return date.fromisoformat(value) if isinstance(value, str) else value


def simulation_context(data: dict, result: dict) -> dict:
    schedule = result['schedule']
    # La moneda de la simulación; sin ella (clientes viejos), la por defecto de la financiera.
    moneda = data.get('currency') or connection.tenant.default_currency
    method = data['amortization_method']
    n = len(schedule)
    legal_fees = _decimal(data.get('legal_fees'))
    condicion = 'financiados' if data.get('legal_fees_condition') == 'financed' else 'deducidos'
    fija = method in FIXED_METHODS
    first = _decimal(schedule[0]['payment']) if schedule else Decimal('0')
    last = _decimal(schedule[-1]['payment']) if schedule else Decimal('0')
    rows = [
        {
            'number': row['installment_number'],
            'due_date': _date(row['due_date']),
            'capital': row['principal'],
            'interest': row['interest'],
            'total': row['payment'],
            'balance': row['balance'],
        }
        for row in schedule
    ]
    total_loan = _decimal(result['total_loan'])
    total_interest = _decimal(result['total_interest'])
    return {
        'lh': letterhead(connection.tenant),
        'doc_type': 'Simulación de préstamo',
        'doc_number': '',
        'as_of': timezone.localdate(),
        'moneda': moneda,
        'simbolo': simbolo_moneda(moneda),
        'principal': data['principal_amount'],
        'method': METHOD_LABELS.get(method, method),
        'monthly_rate': f"{_decimal(data['interest_rate']).normalize():f}",  # 3.5000 → 3.5
        'count': n,
        'frequency': FREQUENCY_LABELS.get(data['payment_frequency'], ''),
        'start_date': _date(data['start_date']),
        'legal_fees_text': f'{monto_texto(legal_fees, moneda)} · {condicion}' if legal_fees > 0 else 'Sin gastos legales',
        'kpis': [
            {'label': 'Cuota' if fija else 'Primera cuota', 'value': first,
             'hint': f'{n} cuotas iguales' if fija else f'baja hasta {monto_texto(last, moneda)}'},
            {'label': 'Total a pagar', 'value': total_loan, 'hint': f'{n} cuotas'},
            {'label': 'Total interés', 'value': total_interest, 'hint': ''},
            {'label': 'Desembolso neto', 'value': result['total_disbursed'],
             'hint': f'gastos {condicion}' if legal_fees > 0 else 'sin gastos legales'},
        ],
        'rows': rows,
        'tot_capital': total_loan - total_interest,
        'tot_interest': total_interest,
        'tot_total': total_loan,
        'leyenda': LEYENDA,
    }


def render_simulation(data: dict, result: dict) -> bytes:
    return render_pdf('printing/loans/simulation.html', simulation_context(data, result))
