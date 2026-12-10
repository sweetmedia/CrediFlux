"""Cifras de la mesa de cobranza para el dashboard de Cobranza (fuente única).

Funciones puras sobre la BD del tenant actual, con las mismas convenciones que
`portfolio.py`: dinero en `Decimal` con 2 decimales, porcentajes con 1 decimal (`None`
sin base), agregados en la BD (un número fijo de consultas, sin recorrer préstamos en
Python salvo las filas que se devuelven).

Reglas (plan F3b-2, «Reglas de cifras»):

- Lo pendiente de una cuota = capital + interés + mora − interés y mora condonados −
  líneas de pagos `completed` (`portfolio.pendiente_cuota_expr`).
- Cuota vencida: sin saldar (pendiente, parcial o vencida) con vencimiento antes de hoy, de
  un préstamo `active` o `defaulted`. «Castigada» (cuota o préstamo `written_off`) no cuenta.
- Saldo vencido (`vencido`): Σ lo pendiente de las cuotas vencidas, no el saldo completo.
- Días de atraso de una cuota: hoy − su vencimiento; de un préstamo: los de su cuota sin
  saldar más antigua (`arrears.arrears_since_expr`).
- En las filas por préstamo (cola, promesas, sin gestión, escalados) `vencido` es lo que el
  préstamo debe hoy: lo pendiente de sus cuotas sin saldar que vencen a más tardar hoy
  (incluye la cuota de hoy, para que «Cuota de hoy» muestre su monto).
- Contactado: gestión con resultado distinto de `no_answer`, `wrong_number` y
  `not_reachable`. Visita fallida: visita (domicilio u oficina) sin contacto.
- Días sin gestión de un préstamo en mora: desde su última gestión o, si es posterior o no
  hay gestión, desde que cayó en mora. «Sin gestión en N días» = N o más días sin gestión.
- Promesa rota: con fecha pasada y `promise_kept` distinto de `True` (las sin marcar cuentan
  como no cumplidas). Promesa abierta de hoy: fecha hoy y sin marcar.
- Escalada sin resolver (el modelo no tiene un campo «resuelta»): gestión con
  `requires_escalation` sin una gestión posterior con contacto en el mismo préstamo. Una
  visita fallida posterior no la resuelve: se muestra como «su última visita fallida».
- Fechas de gestión en la zona de la financiera (la zona activa del tenant).
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta

from django.db.models import (
    Case,
    Count,
    DateField,
    Exists,
    F,
    Func,
    IntegerField,
    OuterRef,
    Q,
    Subquery,
    Sum,
    Value,
    When,
)
from django.db.models.functions import Coalesce, Greatest, TruncDate
from django.utils import timezone

from apps.core.montos import agregados_por_moneda, columna

from .arrears import OVERDUE_SCHEDULE_STATUSES, arrears_since_expr
from .portfolio import (
    _CERO,
    _DEC,
    EN_CARTERA,
    _cuotas_con_cobro,
    _lineas_completadas,
    _pct,
    _q,
    _suma_lineas_de_cuota,
    _total_linea,
    monto_cuota_expr,
    pendiente_cuota_expr,
)

NO_CONTACTO = ('no_answer', 'wrong_number', 'not_reachable')
VISITAS = ('home_visit', 'office_visit')
TRAMOS_CUOTA = ('1_30', '31_60', '61_90', '90_mas')

PROMESA_HOY, VISITA_FALLIDA_HOY, PROMESA_ROTA_AYER, CUOTA_DE_HOY, EN_MORA = 1, 2, 3, 4, 5
MOTIVOS = {
    PROMESA_HOY: 'Promesa vence hoy',
    VISITA_FALLIDA_HOY: 'Visita fallida hoy',
    PROMESA_ROTA_AYER: 'Promesa rota ayer',
    CUOTA_DE_HOY: 'Cuota de hoy',
}


def _inicio_dia(dia: date) -> datetime:
    """00:00 de `dia` en la zona de la financiera (para comparar `contact_date`)."""
    return timezone.make_aware(datetime.combine(dia, time.min))


def _dias(n: int) -> str:
    return '1 día' if n == 1 else f'{n} días'


def _contactos():
    from apps.loans.models import CollectionContact

    return CollectionContact.objects.all()


def _cuotas_sin_saldar(hoy: date, *, incluye_hoy: bool = False):
    """Cuotas sin saldar de préstamos en cartera que vencen antes de hoy (o hasta hoy)."""
    from apps.loans.models import LoanSchedule

    vence = Q(due_date__lte=hoy) if incluye_hoy else Q(due_date__lt=hoy)
    return LoanSchedule.objects.filter(
        vence, status__in=OVERDUE_SCHEDULE_STATUSES, loan__status__in=EN_CARTERA,
    )


def _debe_hoy_expr(hoy: date):
    """Para anotar préstamos: lo pendiente de sus cuotas sin saldar que vencen hasta hoy."""
    cuotas = (
        _cuotas_sin_saldar(hoy, incluye_hoy=True).filter(loan=OuterRef('pk'))
        .annotate(_p=pendiente_cuota_expr()).order_by().values('loan')
        .annotate(t=Sum('_p')).values('t')[:1]
    )
    return Coalesce(Subquery(cuotas, output_field=_DEC), _CERO)


def _prestamos(hoy: date):
    """Préstamos en cartera con atraso (`_desde`), lo que deben hoy (`_debe`) y su última
    gestión (`_ultima`, `_ultimo_tipo`, `_ultimo_resultado`)."""
    from apps.loans.models import Loan

    ultima = _contactos().filter(loan=OuterRef('pk')).order_by('-contact_date', '-created_at')
    return Loan.objects.filter(status__in=EN_CARTERA).select_related('customer').annotate(
        _desde=arrears_since_expr(hoy),
        _debe=_debe_hoy_expr(hoy),
        _ultima=Subquery(ultima.values('contact_date')[:1]),
        _ultimo_tipo=Subquery(ultima.values('contact_type')[:1]),
        _ultimo_resultado=Subquery(ultima.values('outcome')[:1]),
    )


def _dias_atraso(loan, hoy: date) -> int:
    return (hoy - loan._desde).days if loan._desde else 0


def _fila(loan, **extra) -> dict:
    return {
        'loan_id': loan.id,
        'numero': loan.loan_number,
        'cliente': loan.customer.get_full_name(),
        'moneda': loan.principal_amount_currency,
        **extra,
    }


def _filas_de_prestamos(hoy: date, ids) -> list[dict]:
    """Filas `{loan_id, numero, cliente, moneda, vencido}` de los préstamos en cartera `ids` que
    deben algo hoy (como la cola), de mayor a menor vencido."""
    prestamos = _prestamos(hoy).filter(pk__in=ids, _debe__gt=0).order_by('-_debe', 'loan_number')
    return [_fila(loan, vencido=_q(loan._debe)) for loan in prestamos]


# --- Cifras -----------------------------------------------------------------------------

def vencido(hoy: date, defecto: str) -> dict:
    """Saldo vencido: Σ lo pendiente de las cuotas vencidas, por moneda (`monto`), con cuántas
    cuotas y préstamos (y cuántos préstamos con más de 30 días de atraso): los conteos no
    dependen de la moneda."""
    cuotas = _cuotas_sin_saldar(hoy).annotate(_p=pendiente_cuota_expr()).filter(_p__gt=0)
    totales = cuotas.aggregate(
        cuotas=Count('pk'),
        prestamos=Count('loan', distinct=True),
        prestamos_30=Count('loan', distinct=True, filter=Q(due_date__lt=hoy - timedelta(days=30))),
    )
    montos = agregados_por_moneda(cuotas, 'loan__principal_amount_currency', defecto=defecto, monto=Sum('_p'))
    return {
        'monto': columna(montos, 'monto'),
        'cuotas': totales['cuotas'],
        'prestamos': totales['prestamos'],
        'prestamos_30': totales['prestamos_30'],
    }


def prestamos_en_gestion(hoy: date, dias: int = 3) -> dict:
    """Préstamos en cartera (y sus clientes distintos) con una cuota sin saldar que venció o
    vence en los próximos `dias` días, o con una promesa abierta (sin marcar) de hoy en
    adelante. No hay cartera asignada por cobrador: es la de la financiera."""
    from apps.loans.models import Loan

    cuota = _cuotas_sin_saldar(hoy + timedelta(days=dias), incluye_hoy=True).filter(loan=OuterRef('pk'))
    promesa = _contactos().filter(loan=OuterRef('pk'), promise_date__gte=hoy, promise_kept__isnull=True)
    totales = Loan.objects.filter(status__in=EN_CARTERA).filter(Exists(cuota) | Exists(promesa)).aggregate(
        prestamos=Count('pk'), clientes=Count('customer', distinct=True),
    )
    return {'prestamos': totales['prestamos'], 'clientes': totales['clientes']}


def mora_por_tramo(hoy: date, moneda: str) -> list[dict]:
    """Cuotas vencidas de los préstamos en `moneda` por días de atraso de cada cuota: 1–30,
    31–60, 61–90 y más de 90; el `pct` es sobre el vencido de esa moneda."""
    corte = {n: hoy - timedelta(days=n) for n in (30, 60, 90)}
    tramos = {
        '1_30': Q(due_date__gte=corte[30]),
        '31_60': Q(due_date__gte=corte[60], due_date__lt=corte[30]),
        '61_90': Q(due_date__gte=corte[90], due_date__lt=corte[60]),
        '90_mas': Q(due_date__lt=corte[90]),
    }
    agregados = {'total': Sum('_p')}
    for tramo, condicion in tramos.items():
        agregados[f'n_{tramo}'] = Count('pk', filter=condicion)
        agregados[f'm_{tramo}'] = Sum('_p', filter=condicion)
    totales = (
        _cuotas_sin_saldar(hoy).filter(loan__principal_amount_currency=moneda)
        .annotate(_p=pendiente_cuota_expr()).filter(_p__gt=0).aggregate(**agregados)
    )
    total = _q(totales['total'])
    return [
        {
            'tramo': tramo,
            'cuotas': totales[f'n_{tramo}'],
            'monto': _q(totales[f'm_{tramo}']),
            'pct': _pct(_q(totales[f'm_{tramo}']), total),
        }
        for tramo in TRAMOS_CUOTA
    ]


def sin_gestion(hoy: date, dias: int = 7, min_atraso: int = 30) -> list[dict]:
    """Préstamos con más de `min_atraso` días de atraso y `dias` o más días sin gestión, de
    más a menos días de atraso."""
    desde_ventana = _inicio_dia(hoy - timedelta(days=dias - 1))
    prestamos = (
        _prestamos(hoy)
        .filter(_desde__lt=hoy - timedelta(days=min_atraso))
        .filter(Q(_ultima__isnull=True) | Q(_ultima__lt=desde_ventana))
        .order_by('_desde', 'loan_number')
    )
    return [
        _fila(
            loan, dias_atraso=_dias_atraso(loan, hoy), vencido=_q(loan._debe),
        )
        for loan in prestamos
    ]


def _promesas_rotas(dia: date):
    return _contactos().filter(promise_date=dia).filter(Q(promise_kept=False) | Q(promise_kept__isnull=True))


def promesas_hoy(hoy: date) -> list[dict]:
    """Préstamos en cartera que deben algo hoy con una promesa abierta (sin marcar) que
    vence hoy."""
    ids = _contactos().filter(promise_date=hoy, promise_kept__isnull=True).values('loan')
    return _filas_de_prestamos(hoy, ids)


def promesas_rotas_ayer(hoy: date) -> list[dict]:
    """Préstamos en cartera que deben algo hoy con una promesa de ayer no cumplida (rota o
    sin marcar)."""
    return _filas_de_prestamos(hoy, _promesas_rotas(hoy - timedelta(days=1)).values('loan'))


def conteo_promesas(hoy: date) -> dict:
    """Cuántos préstamos hay en `promesas_hoy` y en `promesas_rotas_ayer`, en una consulta."""
    abiertas_hoy = _contactos().filter(promise_date=hoy, promise_kept__isnull=True).values('loan')
    rotas_ayer = _promesas_rotas(hoy - timedelta(days=1)).values('loan')
    return _prestamos(hoy).filter(_debe__gt=0).aggregate(
        hoy=Count('pk', filter=Q(pk__in=abiertas_hoy)),
        rotas_ayer=Count('pk', filter=Q(pk__in=rotas_ayer)),
    )


def escalados(hoy: date) -> list[dict]:
    """Escaladas sin resolver (la más reciente por préstamo en cartera), con la última visita
    fallida posterior a la escalada si la hay; las más recientes primero."""
    contactado_despues = _contactos().filter(
        loan=OuterRef('loan'), contact_date__gt=OuterRef('contact_date'),
    ).exclude(outcome__in=NO_CONTACTO)
    visita = _contactos().filter(
        loan=OuterRef('loan'), contact_date__gte=OuterRef('contact_date'),
        contact_type__in=VISITAS, outcome__in=NO_CONTACTO,
    ).order_by('-contact_date', '-created_at')
    gestiones = (
        _contactos().filter(requires_escalation=True, loan__status__in=EN_CARTERA)
        .exclude(Exists(contactado_despues))
        .annotate(
            _visita=Subquery(visita.values('contact_date')[:1]),
            _visita_resultado=Subquery(visita.values('outcome')[:1]),
        )
        .order_by('-contact_date', '-created_at')
    )
    por_prestamo = {}
    for gestion in gestiones:
        por_prestamo.setdefault(gestion.loan_id, gestion)
    if not por_prestamo:
        return []
    prestamos = {loan.pk: loan for loan in _prestamos(hoy).filter(pk__in=list(por_prestamo))}
    filas = []
    for loan_id, gestion in por_prestamo.items():
        loan = prestamos[loan_id]
        filas.append(_fila(
            loan,
            contacto_id=gestion.id,
            fecha=timezone.localtime(gestion.contact_date).date(),
            dias_atraso=_dias_atraso(loan, hoy),
            vencido=_q(loan._debe),
            visita_fallida=(
                {'fecha': timezone.localtime(gestion._visita).date(), 'resultado': gestion._visita_resultado}
                if gestion._visita else None
            ),
        ))
    return filas


def _accion(loan, prioridad: int, tiene_telefono: bool) -> str:
    if prioridad == VISITA_FALLIDA_HOY:
        return 'reprogramar'
    if prioridad == CUOTA_DE_HOY:
        return 'registrar_pago'
    if not tiene_telefono or loan._ultimo_tipo in VISITAS:
        return 'visitar'
    if loan._ultimo_tipo in ('whatsapp', 'sms'):
        return 'whatsapp'
    return 'llamar'


def _telefono(customer) -> str | None:
    for numero in (customer.phone, customer.alternate_phone):
        if numero and str(numero):
            return str(numero)
    return None


def cola(hoy: date, defecto: str, limite: int = 20) -> dict:
    """Cola de gestiones de hoy: préstamos en cartera que deben algo hoy, en este orden:
    promesas que vencen hoy, visitas fallidas hoy, promesas rotas ayer, cuotas que vencen hoy
    sin pagar y luego el resto en mora por días sin gestión × vencido.

    Un préstamo gestionado hoy sale de la cola, salvo que esa gestión sea una visita fallida.
    `total` y `en_juego` (Σ vencido, por moneda) cuentan toda la cola; `filas`, las primeras `limite`
    (cada una con su `moneda`).
    """
    inicio_hoy = _inicio_dia(hoy)
    ayer = hoy - timedelta(days=1)
    gestionado_hoy = Q(_ultima__gte=inicio_hoy)
    visita_fallida = Q(gestionado_hoy, _ultimo_tipo__in=VISITAS, _ultimo_resultado__in=NO_CONTACTO)
    # Días sin gestión: desde la última gestión o desde que cayó en mora (lo más reciente;
    # GREATEST de Postgres ignora los NULL).
    referencia = Greatest(TruncDate('_ultima'), F('_desde'), output_field=DateField())
    dias_sin_gestion = Func(
        Value(hoy, output_field=DateField()), referencia,
        template='(%(expressions)s)', arg_joiner=' - ', output_field=IntegerField(),
    )

    candidatos = (
        _prestamos(hoy)
        .annotate(
            _promesa_hoy=Exists(_contactos().filter(loan=OuterRef('pk'), promise_date=hoy, promise_kept__isnull=True)),
            _rota_ayer=Exists(_promesas_rotas(ayer).filter(loan=OuterRef('pk'))),
            _cuota_hoy=Exists(_cuotas_sin_saldar(hoy, incluye_hoy=True).filter(loan=OuterRef('pk'), due_date=hoy)),
        )
        .annotate(
            _prioridad=Case(
                When(gestionado_hoy & ~visita_fallida, then=Value(0)),
                When(_promesa_hoy=True, then=Value(PROMESA_HOY)),
                When(visita_fallida, then=Value(VISITA_FALLIDA_HOY)),
                When(_rota_ayer=True, then=Value(PROMESA_ROTA_AYER)),
                When(_cuota_hoy=True, then=Value(CUOTA_DE_HOY)),
                When(_desde__isnull=False, then=Value(EN_MORA)),
                default=Value(0),
                output_field=IntegerField(),
            ),
            _sin_gestion=dias_sin_gestion,
        )
        .filter(_prioridad__gt=0, _debe__gt=0)
        .annotate(
            _orden=Case(
                When(_prioridad=EN_MORA, then=F('_sin_gestion') * F('_debe')),
                default=F('_debe'),
                output_field=_DEC,
            ),
        )
    )
    total = candidatos.aggregate(total=Count('pk'))['total']
    en_juego = agregados_por_moneda(candidatos, 'principal_amount_currency', defecto=defecto, t=Sum('_debe'))
    filas = []
    for posicion, loan in enumerate(
        candidatos.order_by('_prioridad', F('_orden').desc(nulls_last=True), 'loan_number')[:limite], start=1,
    ):
        atraso = _dias_atraso(loan, hoy)
        telefono = _telefono(loan.customer)
        motivo = MOTIVOS.get(loan._prioridad) or f'{_dias(loan._sin_gestion or 0)} sin gestión'
        filas.append({
            'prioridad': posicion,
            **_fila(loan),
            'motivo': motivo,
            'detalle': f'{_dias(atraso)} de atraso' if atraso else 'Al día',
            'vencido': _q(loan._debe),
            'accion': _accion(loan, loan._prioridad, bool(telefono)),
            'telefono': telefono,
        })
    return {'total': total, 'en_juego': columna(en_juego, 't'), 'filas': filas}


def cuotas_hoy(hoy: date, limite: int = 50, *, moneda: str) -> dict:
    """Cuotas no castigadas que vencen hoy: lo que valen, lo cobrado de ellas (líneas de pagos
    `completed`), cuántas están saldadas y, por fila, la hora del pago de hoy que la saldó.

    Los conteos (`cuotas`, `cobradas`) son de todas las monedas; `total`, `cobrado` y las filas
    sólo de los préstamos en `moneda` (los montos no mezclan monedas). Las filas (las primeras
    `limite`) van con las pendientes primero, de mayor a menor monto, y cada una lleva la
    `moneda` de su préstamo.
    """
    pago_de_hoy = (
        _lineas_completadas().filter(schedule=OuterRef('pk'), payment__payment_date=hoy)
        .order_by('-payment__created_at').values('payment__created_at')[:1]
    )
    todas = _cuotas_con_cobro().filter(due_date=hoy).annotate(
        _monto=monto_cuota_expr(),
        _cobrado=_suma_lineas_de_cuota(_total_linea()),
    )
    # Una sola consulta: conteos de todas las monedas, montos sólo de `moneda`.
    en_moneda = Q(loan__principal_amount_currency=moneda)
    totales = todas.aggregate(
        total=Sum('_monto', filter=en_moneda), cobrado=Sum('_cobrado', filter=en_moneda),
        cuotas=Count('pk'), cobradas=Count('pk', filter=Q(status='paid')),
    )
    filas = (
        todas.filter(en_moneda).select_related('loan__customer')
        .annotate(
            _pago_hoy=Subquery(pago_de_hoy),
            _saldada=Case(When(status='paid', then=Value(1)), default=Value(0), output_field=IntegerField()),
        )
        .order_by('_saldada', '-_monto', 'loan__loan_number')[:limite]
    )
    return {
        'total': _q(totales['total']),
        'cobrado': _q(totales['cobrado']),
        'cuotas': totales['cuotas'],
        'cobradas': totales['cobradas'],
        'filas': [
            {
                **_fila(cuota.loan),
                'moneda': cuota.loan.principal_amount_currency,
                'monto': _q(cuota._monto),
                'cobrada_a': (
                    timezone.localtime(cuota._pago_hoy).time().replace(microsecond=0)
                    if cuota.status == 'paid' and cuota._pago_hoy else None
                ),
            }
            for cuota in filas
        ],
    }


def gestiones_semana(hoy: date) -> dict:
    """Gestiones y contactados por día, de lunes a viernes de la semana de `hoy`, y la tasa
    de contacto (contactados ÷ gestiones)."""
    lunes = hoy - timedelta(days=hoy.weekday())
    dias = [lunes + timedelta(days=n) for n in range(5)]
    por_dia = {
        fila['dia']: fila
        for fila in _contactos().filter(
            contact_date__gte=_inicio_dia(lunes), contact_date__lt=_inicio_dia(lunes + timedelta(days=5)),
        ).annotate(dia=TruncDate('contact_date')).order_by().values('dia').annotate(
            gestiones=Count('pk'), contactados=Count('pk', filter=~Q(outcome__in=NO_CONTACTO)),
        )
    }
    filas = [
        {
            'dia': dia,
            'gestiones': por_dia.get(dia, {}).get('gestiones', 0),
            'contactados': por_dia.get(dia, {}).get('contactados', 0),
        }
        for dia in dias
    ]
    gestiones = sum(f['gestiones'] for f in filas)
    contactados = sum(f['contactados'] for f in filas)
    return {
        'dias': filas,
        'gestiones': gestiones,
        'contactados': contactados,
        'tasa_contacto': _pct(contactados, gestiones),
    }


def _promesas_vencidas():
    """Gestiones con fecha de promesa, de préstamos no castigados."""
    return _contactos().filter(promise_date__isnull=False).exclude(loan__status='written_off')


def promesas_por_semana(hoy: date, semanas: int = 4) -> dict:
    """Promesas vencidas y cumplidas en bloques de 7 días que terminan ayer (el más antiguo
    primero), y el cumplimiento del total."""
    ayer = hoy - timedelta(days=1)
    bloques = []
    for n in range(semanas - 1, -1, -1):
        hasta = ayer - timedelta(days=7 * n)
        bloques.append((hasta - timedelta(days=6), hasta))
    agregados = {}
    for i, (desde, hasta) in enumerate(bloques):
        en_bloque = Q(promise_date__gte=desde, promise_date__lte=hasta)
        agregados[f'v_{i}'] = Count('pk', filter=en_bloque)
        agregados[f'c_{i}'] = Count('pk', filter=en_bloque & Q(promise_kept=True))
    totales = _promesas_vencidas().aggregate(**agregados)
    filas = [
        {'desde': desde, 'hasta': hasta, 'vencidas': totales[f'v_{i}'], 'cumplidas': totales[f'c_{i}']}
        for i, (desde, hasta) in enumerate(bloques)
    ]
    vencidas = sum(f['vencidas'] for f in filas)
    cumplidas = sum(f['cumplidas'] for f in filas)
    return {'semanas': filas, 'vencidas': vencidas, 'cumplidas': cumplidas, 'cumplimiento': _pct(cumplidas, vencidas)}


def promesas_cumplidas_30(hoy: date) -> dict:
    """Promesas con fecha en los últimos 30 días hasta ayer: cumplidas ÷ todas (las sin
    marcar cuentan como no cumplidas), y los préstamos con promesas rotas ayer que deben algo
    hoy (los mismos de `promesas_rotas_ayer`)."""
    totales = _promesas_vencidas().filter(
        promise_date__gte=hoy - timedelta(days=30), promise_date__lt=hoy,
    ).aggregate(vencidas=Count('pk'), cumplidas=Count('pk', filter=Q(promise_kept=True)))
    rotas_ayer = (
        _prestamos(hoy)
        .filter(pk__in=_promesas_rotas(hoy - timedelta(days=1)).values('loan'), _debe__gt=0)
        .count()
    )
    return {
        'cumplidas': totales['cumplidas'],
        'vencidas': totales['vencidas'],
        'pct': _pct(totales['cumplidas'], totales['vencidas']),
        'rotas_ayer': rotas_ayer,
    }

