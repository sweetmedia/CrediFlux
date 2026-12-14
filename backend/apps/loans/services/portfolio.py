"""Cifras de la cartera para el dashboard de Gerencia (fuente única).

Funciones puras sobre la BD del tenant actual; el dinero sale en `Decimal` con 2
decimales y los porcentajes en `Decimal` con 1 decimal (`None` cuando no hay base).
Todo se calcula con agregados en la BD, sin recorrer préstamos en Python.

Reglas (plan F3b-2, «Reglas de cifras»):

- Cartera bruta: Σ capital pendiente de los préstamos `active` y `defaulted`; por cuota no
  castigada, capital − capital pagado con líneas (`PaymentAllocation`) de pagos
  `completed`. Sin interés ni mora.
- Días de atraso de un préstamo: desde el vencimiento de su cuota sin saldar más antigua
  (`arrears.arrears_since_expr`); 0 si no tiene. Antigüedad y PAR usan el capital
  pendiente completo del préstamo. Un préstamo `defaulted` sin cuotas vencidas sin saldar
  tiene 0 días: cae en «al_dia».
- Exigible de `[inicio, fin]` (fin ≤ hoy): por cuota no castigada que vence a más tardar
  en `fin`, lo que se debía al `inicio` (capital + interés + mora − líneas de pagos
  `completed` anteriores al inicio − interés y mora condonados), nunca negativo. Cobrado:
  líneas de pagos `completed` con fecha en `[inicio, fin]` aplicadas a esas cuotas.
  Una cuota que vence dentro del periodo cuenta lo que se debía al `inicio`, no «al
  vencer»: lo pagado dentro del periodo antes de su vencimiento (un adelanto) es cobrado
  y no resta del exigible. Así un adelanto no lleva la eficiencia por encima de 100 %.
- Programado del mes: Σ total + mora generada − interés y mora condonados de las cuotas
  que vencen en el mes (el mes en curso, hasta hoy).

Monedas: no se convierte entre monedas. La cartera bruta va por moneda (`{moneda: Decimal}`) y
todo lo demás (antigüedad, PAR, tipos, eficiencia, programado, recaudado) se calcula DENTRO de
una moneda (`moneda`): la del préstamo (`principal_amount_currency`), que también es la de sus
cuotas y pagos. Así un porcentaje nunca mezcla monedas ni el «neto» resta monedas distintas.

«Castigada» = cuota `written_off` o cuota de un préstamo `written_off`: no cuenta en
nada. El exigible y el cobrado miran préstamos `active`, `defaulted` y `paid` (un préstamo
saldado dentro del periodo también se cobró).
"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

from dateutil.relativedelta import relativedelta
from django.db.models import (
    Count,
    DecimalField,
    ExpressionWrapper,
    F,
    Min,
    OuterRef,
    Q,
    Subquery,
    Sum,
    Value,
)
from django.db.models.functions import Coalesce, Greatest, TruncMonth
from django.utils import timezone

from .arrears import arrears_since_expr

CENT = Decimal('0.01')
DECIMA = Decimal('0.1')
CERO = Decimal('0.00')

PERIODOS = ('today', 'week', 'month', 'quarter')
# Préstamos de la cartera (con capital por cobrar).
EN_CARTERA = ('active', 'defaulted')
# Préstamos cuyas cuotas cuentan para exigible, cobrado y programado.
CON_COBRO = ('active', 'defaulted', 'paid')
# Préstamos desembolsados alguna vez.
DESEMBOLSADOS = ('active', 'defaulted', 'paid', 'written_off')

TRAMOS = ('al_dia', '1_30', '31_60', '61_90', '90_mas')

# Las mismas etiquetas del alta de préstamos (`frontend/app/loans/new/schema.ts`).
ETIQUETAS_TIPO = {
    'personal': 'Personal',
    'business': 'Negocio',
    'auto': 'Vehículo',
    'mortgage': 'Hipotecario',
    'payday': 'Nómina',
    'student': 'Estudiantil',
}

_DEC = DecimalField(max_digits=14, decimal_places=2)
_CERO = Value(CERO, output_field=_DEC)


def _q(valor) -> Decimal:
    return Decimal(valor or 0).quantize(CENT)


def _pct(parte, base) -> Decimal | None:
    base = Decimal(base or 0)
    if base == 0:
        return None
    return (Decimal(parte or 0) * 100 / base).quantize(DECIMA, rounding=ROUND_HALF_UP)


def periodo(clave: str, hoy: date) -> tuple[date, date]:
    """Inicio y fin del periodo que contiene `hoy` (semana lunes–domingo, trimestre calendario)."""
    if clave == 'today':
        return hoy, hoy
    if clave == 'week':
        lunes = hoy - timedelta(days=hoy.weekday())
        return lunes, lunes + timedelta(days=6)
    if clave == 'month':
        inicio = hoy.replace(day=1)
        return inicio, inicio + relativedelta(months=1) - timedelta(days=1)
    if clave == 'quarter':
        inicio = date(hoy.year, 3 * ((hoy.month - 1) // 3) + 1, 1)
        return inicio, inicio + relativedelta(months=3) - timedelta(days=1)
    raise ValueError(f'Periodo desconocido: {clave!r}. Usa {", ".join(PERIODOS)}.')


# --- Piezas de consulta ---------------------------------------------------------------

def _cuotas_con_cobro(moneda: str | None = None):
    """Cuotas no castigadas de préstamos con cobro (activos, en mora o saldados); con `moneda`,
    sólo las de préstamos en esa moneda."""
    from apps.loans.models import LoanSchedule

    cuotas = LoanSchedule.objects.filter(loan__status__in=CON_COBRO).exclude(status='written_off')
    return cuotas.filter(loan__principal_amount_currency=moneda) if moneda else cuotas


def _lineas_completadas():
    from apps.loans.models import PaymentAllocation

    return PaymentAllocation.objects.filter(payment__status='completed')


def _total_linea():
    return ExpressionWrapper(F('late_fee_paid') + F('interest_paid') + F('principal_paid'), output_field=_DEC)


def _lineas_cobradas(inicio: date, fin: date, moneda: str | None = None):
    """Líneas de pagos `completed` con fecha en `[inicio, fin]` aplicadas a cuotas con cobro
    (con `moneda`, sólo las de préstamos en esa moneda)."""
    lineas = _lineas_completadas().filter(
        payment__payment_date__gte=inicio,
        payment__payment_date__lte=fin,
        schedule__loan__status__in=CON_COBRO,
    ).exclude(schedule__status='written_off')
    return lineas.filter(schedule__loan__principal_amount_currency=moneda) if moneda else lineas


def _suma_lineas_de_cuota(expresion, **filtro):
    """Subquery: Σ `expresion` de las líneas completadas de la cuota (OuterRef a la cuota)."""
    return Coalesce(
        Subquery(
            _lineas_completadas().filter(schedule=OuterRef('pk'), **filtro)
            .order_by().values('schedule').annotate(t=Sum(expresion)).values('t')[:1],
            output_field=_DEC,
        ),
        _CERO,
    )


def monto_cuota_expr():
    """Para anotar cuotas: lo que vale la cuota (capital + interés + mora − interés y mora
    condonados), sin restar pagos."""
    return ExpressionWrapper(
        F('principal_amount') + F('interest_amount') + F('late_fee_amount')
        - F('interest_waived') - F('late_fee_waived'),
        output_field=_DEC,
    )


def pendiente_cuota_expr():
    """Para anotar cuotas: lo que falta hoy (`monto_cuota_expr` − líneas de pagos `completed`),
    nunca negativo. La mesa de cobranza suma esto para el vencido."""
    return Greatest(monto_cuota_expr() - _suma_lineas_de_cuota(_total_linea()), _CERO)


def _capital_pendiente_expr():
    """Para anotar préstamos: capital de sus cuotas no castigadas − capital pagado con líneas."""
    from apps.loans.models import LoanSchedule

    capital = Subquery(
        LoanSchedule.objects.filter(loan=OuterRef('pk')).exclude(status='written_off')
        .order_by().values('loan').annotate(t=Sum('principal_amount')).values('t')[:1],
        output_field=_DEC,
    )
    pagado = Subquery(
        _lineas_completadas().filter(schedule__loan=OuterRef('pk')).exclude(schedule__status='written_off')
        .order_by().values('schedule__loan').annotate(t=Sum('principal_paid')).values('t')[:1],
        output_field=_DEC,
    )
    return Greatest(Coalesce(capital, _CERO) - Coalesce(pagado, _CERO), _CERO)


def _cartera_qs(hoy: date, moneda: str | None = None):
    """Préstamos de la cartera con `_saldo` (capital pendiente) y `_desde` (atraso); con
    `moneda`, sólo los de esa moneda."""
    from apps.loans.models import Loan

    prestamos = Loan.objects.filter(status__in=EN_CARTERA)
    if moneda:
        prestamos = prestamos.filter(principal_amount_currency=moneda)
    return prestamos.annotate(
        _saldo=_capital_pendiente_expr(),
        _desde=arrears_since_expr(hoy),
    )


def _atraso_mayor_que(hoy: date, dias: int) -> Q:
    """Préstamos con más de `dias` días de atraso (cuota sin saldar más antigua)."""
    return Q(_desde__lt=hoy - timedelta(days=dias))


def _tramos(hoy: date) -> dict[str, Q]:
    return {
        'al_dia': Q(_desde__isnull=True),
        '1_30': Q(_desde__gte=hoy - timedelta(days=30)),
        '31_60': Q(_desde__gte=hoy - timedelta(days=60), _desde__lt=hoy - timedelta(days=30)),
        '61_90': Q(_desde__gte=hoy - timedelta(days=90), _desde__lt=hoy - timedelta(days=60)),
        '90_mas': _atraso_mayor_que(hoy, 90),
    }


# --- Cifras -----------------------------------------------------------------------------

def cartera(hoy: date, defecto: str = 'DOP') -> dict:
    """Cartera bruta por moneda (`{moneda: Decimal}`, la por defecto primero; `{}` sin cartera),
    préstamos y clientes con saldo, y clientes nuevos del mes de `hoy`."""
    from apps.core.montos import agregados_por_moneda
    from apps.loans.models import Customer

    base = _cartera_qs(hoy)
    totales = base.aggregate(prestamos=Count('pk'), clientes=Count('customer', distinct=True))
    bruta = agregados_por_moneda(base, 'principal_amount_currency', defecto=defecto, bruta=Sum('_saldo'))
    inicio_mes = hoy.replace(day=1)
    nuevos = (
        Customer.objects.annotate(
            _primero=Min('loans__disbursement_date', filter=Q(loans__status__in=DESEMBOLSADOS))
        )
        .filter(_primero__gte=inicio_mes, _primero__lte=hoy)
        .count()
    )
    return {
        'bruta': {m: _q(v['bruta']) for m, v in bruta.items()},
        'prestamos': totales['prestamos'],
        'clientes': totales['clientes'],
        'nuevos_clientes_mes': nuevos,
    }


def antiguedad(hoy: date, moneda: str) -> list[dict]:
    """Cinco tramos por días de atraso del préstamo, con su capital pendiente completo y su %
    de la cartera de `moneda` (los préstamos de otras monedas no cuentan)."""
    tramos = _tramos(hoy)
    agregados = {'bruta': Sum('_saldo')}
    for tramo, condicion in tramos.items():
        agregados[f'n_{tramo}'] = Count('pk', filter=condicion)
        agregados[f's_{tramo}'] = Sum('_saldo', filter=condicion)
    totales = _cartera_qs(hoy, moneda).aggregate(**agregados)
    bruta = _q(totales['bruta'])
    return [
        {
            'tramo': tramo,
            'prestamos': totales[f'n_{tramo}'],
            'saldo': _q(totales[f's_{tramo}']),
            'pct': _pct(_q(totales[f's_{tramo}']), bruta),
        }
        for tramo in TRAMOS
    ]


def par(hoy: date, moneda: str) -> dict:
    """PAR30/60/90 de `moneda`: capital pendiente completo de los préstamos con más de N días ÷
    cartera bruta de esa moneda."""
    agregados = {'bruta': Sum('_saldo')}
    for dias in (30, 60, 90):
        condicion = _atraso_mayor_que(hoy, dias)
        agregados[f's_{dias}'] = Sum('_saldo', filter=condicion)
        agregados[f'n_{dias}'] = Count('pk', filter=condicion)
        agregados[f'c_{dias}'] = Count('customer', distinct=True, filter=condicion)
    totales = _cartera_qs(hoy, moneda).aggregate(**agregados)
    bruta = _q(totales['bruta'])
    return {
        dias: {
            'pct': _pct(_q(totales[f's_{dias}']), bruta),
            'saldo': _q(totales[f's_{dias}']),
            'prestamos': totales[f'n_{dias}'],
            'clientes': totales[f'c_{dias}'],
        }
        for dias in (30, 60, 90)
    }


def eficiencia(inicio: date, fin: date, hoy: date | None = None, *, moneda: str) -> dict:
    """Exigible y cobrado de `[inicio, fin]` y la eficiencia de cobro (cobrado ÷ exigible).

    `fin` no pasa de `hoy` (por defecto, la fecha local de la financiera). Una cuota que
    vence dentro del periodo cuenta lo que se debía al `inicio`; los pagos hechos dentro
    del periodo antes de su vencimiento cuentan como cobrado (ver el docstring del módulo).
    Sólo cuentan los préstamos en `moneda` (un % nunca mezcla monedas).
    """
    fin = min(fin, hoy or timezone.localdate())
    if fin < inicio:
        return {'exigible': CERO, 'cobrado': CERO, 'pct': None}

    pagado_antes = _suma_lineas_de_cuota(_total_linea(), payment__payment_date__lt=inicio)
    cobrado = _suma_lineas_de_cuota(
        _total_linea(), payment__payment_date__gte=inicio, payment__payment_date__lte=fin,
    )
    debido = Greatest(monto_cuota_expr() - pagado_antes, _CERO)
    totales = (
        _cuotas_con_cobro(moneda).filter(due_date__lte=fin)
        .annotate(_debido=debido, _cobrado=cobrado)
        .aggregate(exigible=Sum('_debido'), cobrado=Sum('_cobrado'))
    )
    exigible, cobrado = _q(totales['exigible']), _q(totales['cobrado'])
    return {'exigible': exigible, 'cobrado': cobrado, 'pct': _pct(cobrado, exigible)}


def recaudado_vs_desembolsado(inicio: date, fin: date, moneda: str) -> dict:
    """Cuotas cobradas (líneas de pagos `completed`) contra capital desembolsado en el periodo,
    de los préstamos en `moneda`: el neto nunca resta monedas distintas (puede ser negativo)."""
    from apps.loans.models import Loan

    recaudado = _q(_lineas_cobradas(inicio, fin, moneda).aggregate(t=Sum(_total_linea()))['t'])
    desembolsos = Loan.objects.filter(
        status__in=DESEMBOLSADOS, disbursement_date__gte=inicio, disbursement_date__lte=fin,
        principal_amount_currency=moneda,
    ).aggregate(t=Sum('principal_amount'), n=Count('pk'))
    desembolsado = _q(desembolsos['t'])
    return {
        'recaudado': recaudado,
        'desembolsado': desembolsado,
        'prestamos_nuevos': desembolsos['n'],
        'neto': recaudado - desembolsado,
    }


def programado_vs_cobrado(hoy: date, moneda: str, meses: int = 12) -> list[dict]:
    """Por mes (el actual hasta `hoy`): cuotas que vencen (total + mora generada − interés y
    mora condonados, como el exigible) y lo cobrado, de los préstamos en `moneda`.

    Dos consultas agrupadas por mes, no una por mes.
    """
    mes_actual = hoy.replace(day=1)
    desde = mes_actual - relativedelta(months=meses - 1)

    programado = {
        fila['mes']: fila['t']
        for fila in _cuotas_con_cobro(moneda).filter(due_date__gte=desde, due_date__lte=hoy)
        .annotate(mes=TruncMonth('due_date')).order_by().values('mes')
        .annotate(t=Sum(ExpressionWrapper(
            F('total_amount') + F('late_fee_amount') - F('interest_waived') - F('late_fee_waived'),
            output_field=_DEC,
        )))
    }
    cobrado = {
        fila['mes']: fila['t']
        for fila in _lineas_cobradas(desde, hoy, moneda)
        .annotate(mes=TruncMonth('payment__payment_date')).order_by().values('mes')
        .annotate(t=Sum(_total_linea()))
    }

    def _clave(valor):
        return valor.date() if hasattr(valor, 'date') else valor

    programado = {_clave(k): v for k, v in programado.items()}
    cobrado = {_clave(k): v for k, v in cobrado.items()}

    filas = []
    for n in range(meses):
        mes = desde + relativedelta(months=n)
        p, c = _q(programado.get(mes)), _q(cobrado.get(mes))
        filas.append({
            'mes': mes.strftime('%Y-%m'),
            'programado': p,
            'cobrado': c,
            'pct': _pct(c, p),
            'parcial': mes == mes_actual,
        })
    return filas


def por_tipo(hoy: date, moneda: str) -> list[dict]:
    """Composición de la cartera de `moneda` por tipo de préstamo, de mayor a menor capital pendiente."""
    filas = (
        _cartera_qs(hoy, moneda).order_by().values('loan_type')
        .annotate(prestamos=Count('pk'), saldo=Sum('_saldo'))
        .order_by('-saldo', 'loan_type')
    )
    return [
        {
            'tipo': fila['loan_type'],
            'etiqueta': ETIQUETAS_TIPO.get(fila['loan_type'], fila['loan_type']),
            'prestamos': fila['prestamos'],
            'saldo': _q(fila['saldo']),
        }
        for fila in filas
    ]
