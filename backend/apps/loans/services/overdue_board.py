"""Tablero de mora por préstamo (F4a): una fila por préstamo en mora.

Fuente única de las reglas: la mora del préstamo es la de `arrears.loans_in_arrears` (`defaulted`
o activo con una cuota vencida sin saldar), los días y la mora pendiente salen de `arrears`, y lo
pendiente de una cuota y las fechas de gestión (zona de la financiera) siguen a `portfolio` y
`collections_desk`. Dinero en `Decimal` con 2 decimales; agregados en la BD (un número fijo de
consultas, sin recorrer préstamos en Python salvo la página que se muestra).

- `vencido`: Σ lo pendiente de las cuotas sin saldar con vencimiento antes de hoy; `cuotas_vencidas`,
  cuántas de ellas deben algo.
- `dias`: hoy − vencimiento de la cuota sin saldar más antigua (0 si no tiene).
- `promesa`: la gestión más reciente con promesa de hoy en adelante y sin marcar (`promise_kept`
  nulo); una promesa vencida o ya marcada no cuenta.
- «Sin gestión»: 7 días o más sin gestión, la misma ventana de `collections_desk.sin_gestion`.
- `_cobrador_ok`: el cobrador asignado sigue siendo elegible (`collectors.cobradores_elegibles`:
  activo y con `collections.mobile`). Un préstamo cuyo cobrador fue desactivado, perdió el permiso
  o se quedó sin rol cuenta como «sin cobrador» (filtro `collector=none` y `conteos.sin_cobrador`),
  aunque `Loan.collector` siga apuntándole: así se cubre cualquier camino que lo deje huérfano.
"""
from __future__ import annotations

import re
from datetime import date, timedelta

from django.core.exceptions import ValidationError
from django.db.models import (
    Avg, BooleanField, Case, Count, DateField, Exists, F, Func, IntegerField, OuterRef, Q, Subquery,
    Sum, Value, When,
)

from .arrears import arrears_since_expr, loans_in_arrears, pending_late_fees_expr
from .collections_desk import _contactos, _cuotas_sin_saldar, _inicio_dia
from .portfolio import _DEC, EN_CARTERA, _pct, _q, pendiente_cuota_expr

TRAMOS = ('1-30', '31-60', '61-90', '90+')
ORDENES = {
    'dias': ('_dias',),
    'vencido': ('_vencido',),
    'mora': ('_mora',),
    'ultima_gestion': ('_ultima',),
    'cliente': ('customer__first_name', 'customer__last_name'),
    'numero': ('loan_number',),
}
DIAS_SIN_GESTION = 7


def _cuotas_vencidas(hoy: date):
    """Cuotas sin saldar con vencimiento antes de hoy que todavía deben algo, con `_p`."""
    return _cuotas_sin_saldar(hoy).annotate(_p=pendiente_cuota_expr()).filter(_p__gt=0)


def _por_prestamo(hoy: date, agregado):
    return Subquery(
        _cuotas_vencidas(hoy).filter(loan=OuterRef('pk')).order_by().values('loan')
        .annotate(t=agregado).values('t')[:1],
        output_field=_DEC,
    )


def _sin_cobrador_q() -> Q:
    return Q(collector__isnull=True) | Q(_cobrador_ok=False)


def _base(hoy: date, tenant=None):
    """Préstamos en mora con todas las cifras anotadas. Con `tenant`, también `_cobrador_ok`."""
    ultima = _contactos().filter(loan=OuterRef('pk')).order_by('-contact_date', '-created_at')
    promesa = _contactos().filter(
        loan=OuterRef('pk'), promise_date__gte=hoy, promise_kept__isnull=True,
    ).order_by('-contact_date', '-created_at')
    dias = Func(
        Value(hoy, output_field=DateField()), F('_desde'),
        template='(%(expressions)s)', arg_joiner=' - ', output_field=IntegerField(),
    )
    qs = (
        loans_in_arrears(hoy)
        .select_related('customer', 'collector')
        .annotate(
            _desde=arrears_since_expr(hoy),
            _vencido=_por_prestamo(hoy, Sum('_p')),
            _cuotas=_por_prestamo(hoy, Count('pk')),
            _mora=pending_late_fees_expr(),
            _ultima=Subquery(ultima.values('contact_date')[:1]),
            _ultimo_tipo=Subquery(ultima.values('contact_type')[:1]),
            _ultimo_resultado=Subquery(ultima.values('outcome')[:1]),
            _promesa_fecha=Subquery(promesa.values('promise_date')[:1]),
            _promesa_monto=Subquery(promesa.values('promise_amount')[:1], output_field=_DEC),
        )
        .annotate(_dias=Case(When(_desde__isnull=False, then=dias), default=Value(0), output_field=IntegerField()))
    )
    if tenant is not None:
        from .collectors import cobradores_elegibles

        qs = qs.annotate(_cobrador_ok=Case(
            When(collector__isnull=True, then=Value(None)),
            When(Exists(cobradores_elegibles(tenant).filter(pk=OuterRef('collector_id'))), then=Value(True)),
            default=Value(False), output_field=BooleanField(null=True),
        ))
    return qs


def _sin_gestion_q(hoy: date) -> Q:
    return Q(_ultima__isnull=True) | Q(_ultima__lt=_inicio_dia(hoy - timedelta(days=DIAS_SIN_GESTION - 1)))


def _tramos(hoy: date) -> dict[str, Q]:
    corte = {n: hoy - timedelta(days=n) for n in (30, 60, 90)}
    return {
        '1-30': Q(_desde__gte=corte[30]),
        '31-60': Q(_desde__gte=corte[60], _desde__lt=corte[30]),
        '61-90': Q(_desde__gte=corte[90], _desde__lt=corte[60]),
        '90+': Q(_desde__lt=corte[90]),
    }


def _buscar(qs, texto: str):
    """Cada palabra debe estar en el nombre del cliente o en el número de préstamo; si trae
    dígitos, también se busca en los teléfonos (que se guardan como +1809…). Un texto que es
    sólo un teléfono (con espacios, guiones o paréntesis) se busca por sus dígitos."""
    if re.fullmatch(r'[\d\s+()\-.]+', texto) and len(re.sub(r'\D', '', texto)) >= 3:
        digitos = re.sub(r'\D', '', texto)
        return qs.filter(
            Q(customer__phone__contains=digitos) | Q(customer__alternate_phone__contains=digitos)
            | Q(loan_number__icontains=texto)
        )
    for palabra in texto.split():
        q = (
            Q(customer__first_name__icontains=palabra) | Q(customer__middle_name__icontains=palabra)
            | Q(customer__last_name__icontains=palabra) | Q(loan_number__icontains=palabra)
        )
        digitos = re.sub(r'\D', '', palabra)
        if len(digitos) >= 3:
            q |= Q(customer__phone__contains=digitos) | Q(customer__alternate_phone__contains=digitos)
        qs = qs.filter(q)
    return qs


def filas(hoy: date, filtros: dict, tenant):
    """Préstamos en mora filtrados y ordenados. `filtros`: tramo, con_promesa, sin_gestion,
    collector (id o 'none': sin cobrador o con uno que ya no es elegible), search, ordering
    (con `-`; por defecto `-dias`)."""
    qs = _base(hoy, tenant)
    tramo = filtros.get('tramo')
    if tramo:
        if tramo not in TRAMOS:
            raise ValidationError({'tramo': 'Debe ser 1-30, 31-60, 61-90 o 90+.'})
        qs = qs.filter(_tramos(hoy)[tramo])
    if filtros.get('con_promesa'):
        qs = qs.filter(_promesa_fecha__isnull=False)
    if filtros.get('sin_gestion'):
        qs = qs.filter(_sin_gestion_q(hoy))
    collector = filtros.get('collector')
    if collector not in (None, ''):
        if collector == 'none':
            qs = qs.filter(_sin_cobrador_q())
        elif str(collector).isdigit():
            qs = qs.filter(collector_id=int(collector))
        else:
            raise ValidationError({'collector': 'Debe ser el id de un usuario o «none».'})
    if filtros.get('search'):
        qs = _buscar(qs, filtros['search'].strip())

    ordering = filtros.get('ordering') or '-dias'
    descendente = ordering.startswith('-')
    campo = ordering.lstrip('-')
    if campo not in ORDENES:
        raise ValidationError({'ordering': f'Debe ser uno de: {", ".join(ORDENES)} (con «-» para descendente).'})
    claves = [
        F(nombre).desc(nulls_last=True) if descendente else F(nombre).asc(nulls_last=True)
        for nombre in ORDENES[campo]
    ]
    return qs.order_by(*claves, 'loan_number')


def resumen(hoy: date, defecto: str = 'DOP') -> dict:
    """Cifras de toda la mora (no del filtro). Los montos van por moneda (`{moneda: 'total'}`,
    sin convertir) y `pct_cartera` es `{moneda: pct}` con la cartera de esa moneda como base."""
    from apps.core.montos import agregados_por_moneda, columna
    from apps.loans.models import Loan

    con_promesa = Q(_promesa_fecha__isnull=False)
    base = _base(hoy)
    por_moneda = agregados_por_moneda(
        base, 'principal_amount_currency', defecto=defecto,
        saldo=Sum('outstanding_balance'), vencido=Sum('_vencido'), mora=Sum('_mora'),
        promesas_monto=Sum('_promesa_monto', filter=con_promesa),
    )
    mora = base.aggregate(
        cuotas=Sum('_cuotas'), dias=Avg('_dias'),
        promesas=Count('pk', filter=con_promesa),
        promesas_hoy=Count('pk', filter=Q(_promesa_fecha=hoy)),
    )
    cartera = agregados_por_moneda(
        Loan.objects.filter(status__in=EN_CARTERA), 'principal_amount_currency', defecto=defecto,
        saldo=Sum('outstanding_balance'),
    )
    pct = {m: _pct(v['saldo'], cartera.get(m, {}).get('saldo')) for m, v in por_moneda.items()}
    return {
        'saldo_en_riesgo': columna(por_moneda, 'saldo'),
        'pct_cartera': {m: p for m, p in pct.items() if p is not None},
        'vencido': columna(por_moneda, 'vencido'),
        'cuotas_vencidas': int(mora['cuotas'] or 0),
        'mora': columna(por_moneda, 'mora'),
        'dias_promedio': round(mora['dias'] or 0),
        'promesas': {
            'monto': columna(por_moneda, 'promesas_monto'),
            'prestamos': mora['promesas'], 'hoy': mora['promesas_hoy'],
        },
    }


def conteos(hoy: date, tenant) -> dict:
    """Cuántos préstamos hay en cada pestaña del tablero (toda la mora)."""
    agregados = {'todos': Count('pk')}
    for tramo, condicion in _tramos(hoy).items():
        agregados[tramo] = Count('pk', filter=condicion)
    agregados.update(
        con_promesa=Count('pk', filter=Q(_promesa_fecha__isnull=False)),
        sin_gestion=Count('pk', filter=_sin_gestion_q(hoy)),
        sin_cobrador=Count('pk', filter=_sin_cobrador_q()),
    )
    return _base(hoy, tenant).aggregate(**agregados)
