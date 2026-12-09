"""Reparto de un pago entre las cuotas de un préstamo (fuente única).

La vista previa, el alta de pagos y el respaldo de pagos viejos usan estas
funciones. `allocate` es pura: recibe lo pendiente de cada cuota
(`open_installments`) y la política de la financiera (`PoliticaReparto`) y
devuelve cuánto va a cada cuota, sin tocar la base de datos.

Regla con los valores por defecto (prototipo `payments-new.html`):

1. Cuotas a cubrir: todas las vencidas con algo pendiente y la siguiente no vencida.
2. En cada una, mora → interés → capital; no se pasa a la siguiente sin completar
   la anterior (`por_cuota`). Con `por_concepto` se cobra primero el 1er concepto de
   todas las cuotas a cubrir, luego el 2º y luego el 3º.
3. El sobrante es abono a capital desde la última cuota hacia atrás; si cubre todo
   el capital de una cuota, su interés se condona (`abono_ultimas`). Con
   `adelantar_cuotas` sigue con las cuotas siguientes, en orden y cuota por cuota,
   con el mismo orden de conceptos, sin condonar nada.
4. Saldar = pendiente de las cuotas a cubrir + capital de las restantes (con
   `adelantar_cuotas`, también su mora e interés). Un monto mayor se rechaza.
5. Saldo anticipado con mínimo de cuotas (cláusula SEXTO del pagaré,
   `minimo_saldar` = N, de `Loan.early_payoff_min_installments`, que fija el contrato
   del préstamo; ver `politica_del_prestamo`): con
   `abono_ultimas`, las primeras `max(0, N − cuotas a cubrir)` cuotas restantes
   quedan «protegidas». Saldar cuenta su total (mora, interés y capital) y no sólo
   su capital, y el abono hacia atrás no las toca: cubierta la cola sin proteger,
   el sobrante paga las protegidas de la más vieja a la más nueva, cada una en el
   orden de conceptos de la política (como `adelantar_cuotas`) y sin condonar.
   Así abonar todo el capital no esquiva la cláusula. Con N = 0 (la política por
   defecto) o con `adelantar_cuotas` no cambia nada.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import date
from decimal import Decimal
from typing import Any, Literal

from apps.tenants.currency import formato_monto

CENT = Decimal('0.01')
ZERO = Decimal('0.00')

CONCEPTOS = ('late_fee', 'interest', 'principal')
MODOS = ('por_cuota', 'por_concepto')
SOBRANTES = ('abono_ultimas', 'adelantar_cuotas')
MINIMO_MAXIMO = 60  # tope de `Tenant.early_payoff_min_installments`

# Concepto de la política → atributo de `CuotaAbierta` / `Linea`.
_ATRIBUTO = {'late_fee': 'mora', 'interest': 'interes', 'principal': 'capital'}


def _q(valor) -> Decimal:
    return Decimal(valor).quantize(CENT)


class MontoExcedido(ValueError):
    """El monto supera lo que se debe para saldar el préstamo."""

    def __init__(self, saldar: Decimal, moneda: str = 'DOP'):
        self.saldar = saldar
        super().__init__(f'El monto supera lo que se debe para saldar: {formato_monto(saldar, moneda)}.')


@dataclass(frozen=True)
class CuotaAbierta:
    """Lo pendiente de cada parte de una cuota."""

    schedule_id: Any
    numero: int
    vence: date
    mora: Decimal
    interes: Decimal
    capital: Decimal
    vencida: bool

    @property
    def total(self) -> Decimal:
        return self.mora + self.interes + self.capital


@dataclass(frozen=True)
class Linea:
    """Lo que un pago aplica a una cuota.

    `falta` es lo que queda pendiente de la cuota después de este pago (sin el
    interés condonado); `completa` dice si la cuota queda saldada.
    """

    schedule_id: Any
    numero: int
    tipo: Literal['cuota', 'abono']
    mora: Decimal
    interes: Decimal
    capital: Decimal
    interes_condonado: Decimal
    completa: bool
    falta: Decimal

    @property
    def total(self) -> Decimal:
        return self.mora + self.interes + self.capital


@dataclass(frozen=True)
class Reparto:
    lineas: list[Linea] = field(default_factory=list)
    total: Decimal = ZERO


@dataclass(frozen=True)
class PoliticaReparto:
    orden: tuple[str, str, str] = CONCEPTOS
    modo: Literal['por_cuota', 'por_concepto'] = 'por_cuota'
    sobrante: Literal['abono_ultimas', 'adelantar_cuotas'] = 'abono_ultimas'
    minimo_saldar: int = 0

    @classmethod
    def de_tenant(cls, tenant) -> PoliticaReparto:
        """Política de la financiera; cada ajuste ausente o inválido cae al de defecto."""
        defecto = cls()

        orden = defecto.orden
        crudo = getattr(tenant, 'payment_concept_order', None)
        if isinstance(crudo, str):
            partes = tuple(p.strip() for p in crudo.split(','))
            if sorted(partes) == sorted(CONCEPTOS):
                orden = partes

        modo = getattr(tenant, 'payment_allocation_mode', None)
        if modo not in MODOS:
            modo = defecto.modo

        sobrante = getattr(tenant, 'payment_excess_mode', None)
        if sobrante not in SOBRANTES:
            sobrante = defecto.sobrante

        minimo = getattr(tenant, 'early_payoff_min_installments', None)
        if not isinstance(minimo, int) or isinstance(minimo, bool) or not 0 <= minimo <= MINIMO_MAXIMO:
            minimo = defecto.minimo_saldar

        return cls(orden=orden, modo=modo, sobrante=sobrante, minimo_saldar=minimo)


POLITICA_POR_DEFECTO = PoliticaReparto()


def politica_actual(request=None) -> PoliticaReparto:
    """Política de la financiera de la petición (o del schema activo)."""
    from django.db import connection

    tenant = getattr(request, 'tenant', None) or getattr(connection, 'tenant', None)
    return PoliticaReparto.de_tenant(tenant)


def politica_del_prestamo(loan, request=None) -> PoliticaReparto:
    """Política de la financiera con el mínimo de cuotas al saldar del contrato del préstamo.

    El reparto (orden, modo, sobrante) es el de la financiera hoy; el mínimo al saldar es el
    que firmó el cliente (`Loan.early_payoff_min_installments`), no el que la financiera tenga
    configurado ahora (`Tenant.early_payoff_min_installments` sólo vale para contratos nuevos).
    """
    minimo = getattr(loan, 'early_payoff_min_installments', 0) or 0
    if not 0 <= minimo <= MINIMO_MAXIMO:
        minimo = 0
    return replace(politica_actual(request), minimo_saldar=minimo)


def _a_cubrir(cuotas: list[CuotaAbierta]) -> tuple[list[int], list[int]]:
    """Índices de las cuotas a cubrir (vencidas + la siguiente) y de las restantes."""
    cubrir = [i for i, c in enumerate(cuotas) if c.vencida]
    siguiente = next((i for i, c in enumerate(cuotas) if not c.vencida), None)
    if siguiente is not None:
        cubrir.append(siguiente)
    elegidas = set(cubrir)
    resto = [i for i in range(len(cuotas)) if i not in elegidas]
    return cubrir, resto


def _protegidas(cubrir: list[int], resto: list[int], politica: PoliticaReparto) -> set[int]:
    """Índices de las restantes que se cobran completas al saldar (regla 5)."""
    if politica.sobrante != 'abono_ultimas':
        return set()
    return set(resto[: max(0, politica.minimo_saldar - len(cubrir))])


def minimo_saldar_cuotas(
    cuotas: list[CuotaAbierta], politica: PoliticaReparto = POLITICA_POR_DEFECTO
) -> int:
    """Cuántas cuotas restantes se cobran completas al saldar por la cláusula del mínimo."""
    return len(_protegidas(*_a_cubrir(cuotas), politica))


def atajos(cuotas: list[CuotaAbierta], politica: PoliticaReparto = POLITICA_POR_DEFECTO) -> dict:
    """Montos de los atajos de la pantalla: al día, cuota más vieja y saldar."""
    cubrir, resto = _a_cubrir(cuotas)
    protegidas = _protegidas(cubrir, resto, politica)
    al_dia = sum((c.total for c in cuotas if c.vencida), ZERO)
    mas_vieja = cuotas[0].total if cuotas else ZERO
    saldar = sum((cuotas[i].total for i in cubrir), ZERO)
    if politica.sobrante == 'adelantar_cuotas':
        saldar += sum((cuotas[i].total for i in resto), ZERO)
    else:
        saldar += sum(
            (cuotas[i].total if i in protegidas else cuotas[i].capital for i in resto), ZERO
        )
    return {'al_dia': _q(al_dia), 'cuota_mas_vieja': _q(mas_vieja), 'saldar': _q(saldar)}


def allocate(
    cuotas: list[CuotaAbierta],
    amount: Decimal,
    politica: PoliticaReparto = POLITICA_POR_DEFECTO,
    moneda: str = 'DOP',
) -> Reparto:
    """Reparte `amount` entre `cuotas` (ordenadas por vencimiento) según `politica`.

    `moneda` sólo da el símbolo del mensaje de `MontoExcedido`; los montos son los de las cuotas.
    """
    amount = _q(amount)
    if amount < ZERO:
        raise ValueError('El monto no puede ser negativo.')
    saldar = atajos(cuotas, politica)['saldar']
    if amount > saldar:
        raise MontoExcedido(saldar, moneda)

    pendiente = [{k: _q(getattr(c, _ATRIBUTO[k])) for k in CONCEPTOS} for c in cuotas]
    pagado = [{k: ZERO for k in CONCEPTOS} for _ in cuotas]
    condonado = [ZERO for _ in cuotas]
    resta = amount

    def aplicar(i: int, concepto: str) -> None:
        nonlocal resta
        monto = min(resta, pendiente[i][concepto])
        if monto > ZERO:
            pendiente[i][concepto] -= monto
            pagado[i][concepto] += monto
            resta -= monto

    cubrir, resto = _a_cubrir(cuotas)
    protegidas = _protegidas(cubrir, resto, politica)

    if politica.modo == 'por_concepto':
        for concepto in politica.orden:
            for i in cubrir:
                aplicar(i, concepto)
    else:
        for i in cubrir:
            for concepto in politica.orden:
                aplicar(i, concepto)

    abonos: list[int] = []
    if politica.sobrante == 'adelantar_cuotas':
        for i in resto:
            for concepto in politica.orden:
                aplicar(i, concepto)
    elif resta > ZERO:
        # Abono a capital desde la última cuota hacia atrás. Una cuota cuyo capital
        # queda cubierto se da por pagada y su interés se condona; el recorrido se
        # detiene en la primera que queda con capital (abono parcial). Una cuota a la
        # que ya no le queda capital (sólo interés) se salda igual al llegarle el abono.
        # Las protegidas (regla 5) no entran en el abono hacia atrás: cubierta la cola
        # sin proteger, se pagan de la más vieja a la más nueva, cada una en el orden
        # de la política y sin condonar; quedan como líneas «cuota».
        def condonar(i: int) -> None:
            condonado[i] = pendiente[i]['interest']
            pendiente[i]['interest'] = ZERO

        for i in reversed([i for i in resto if i not in protegidas]):
            if pendiente[i]['principal'] == ZERO:
                if pendiente[i]['interest'] > ZERO:
                    condonar(i)
                    abonos.append(i)
                continue
            if resta <= ZERO:
                break
            aplicar(i, 'principal')
            abonos.append(i)
            if pendiente[i]['principal'] > ZERO:
                break
            condonar(i)

        for i in resto:
            if i in protegidas and resta > ZERO:
                for concepto in politica.orden:
                    aplicar(i, concepto)

    if resta != ZERO:  # no debería pasar: `saldar` ya acota el monto
        raise RuntimeError('El reparto dejó dinero sin aplicar.')

    def linea(i: int, tipo: str) -> Linea:
        c = cuotas[i]
        falta = sum(pendiente[i].values(), ZERO)
        # Un abono completa la cuota cuando cubre su capital (el interés se condona).
        completa = pendiente[i]['principal'] == ZERO if tipo == 'abono' else falta == ZERO
        return Linea(
            schedule_id=c.schedule_id,
            numero=c.numero,
            tipo=tipo,
            mora=pagado[i]['late_fee'],
            interes=pagado[i]['interest'],
            capital=pagado[i]['principal'],
            interes_condonado=condonado[i],
            completa=completa,
            falta=falta,
        )

    con_abono = set(abonos)
    lineas = [
        linea(i, 'cuota')
        for i in range(len(cuotas))
        if i not in con_abono and any(v > ZERO for v in pagado[i].values())
    ]
    lineas += [linea(i, 'abono') for i in abonos]
    return Reparto(lineas=lineas, total=amount)


def mora_condonada_por_cuota(loan) -> dict:
    """Σ condonaciones de mora no anuladas (`LateFeeWaiver`) por cuota del préstamo."""
    from django.db.models import Sum

    from apps.loans.models import LateFeeWaiver

    return {
        fila['schedule_id']: _q(fila['total'] or ZERO)
        for fila in LateFeeWaiver.objects.filter(loan=loan, voided_at__isnull=True)
        .order_by()
        .values('schedule_id')
        .annotate(total=Sum('amount'))
    }


def open_installments(loan, today: date) -> list[CuotaAbierta]:
    """Cuotas del préstamo con algo pendiente, por vencimiento.

    Lo pendiente sale del cronograma (capital, interés, `late_fee_amount`) menos las
    líneas (`PaymentAllocation`) de los pagos `completed` y, en la mora, menos lo
    condonado (`LateFeeWaiver` no anuladas); no se usa `LoanSchedule.paid_amount`. Las
    cuotas castigadas (`written_off`) no cuentan.
    """
    from django.db.models import Sum

    from apps.loans.models import PaymentAllocation

    sumas = {
        fila['schedule_id']: fila
        for fila in PaymentAllocation.objects.filter(
            schedule__loan=loan, payment__status='completed'
        )
        .order_by()
        .values('schedule_id')
        .annotate(
            mora=Sum('late_fee_paid'),
            interes=Sum('interest_paid'),
            capital=Sum('principal_paid'),
            condonado=Sum('interest_waived'),
        )
    }

    def _monto(valor) -> Decimal:
        if valor is None:
            return ZERO
        return _q(getattr(valor, 'amount', valor))

    condonada = mora_condonada_por_cuota(loan)
    cuotas = []
    # Una cuota castigada (`written_off`) ya no se cobra: no recibe reparto.
    cronograma = loan.payment_schedules.exclude(status='written_off')
    for s in cronograma.order_by('due_date', 'installment_number'):
        fila = sumas.get(s.id, {})
        mora = _monto(s.late_fee_amount) - _monto(fila.get('mora')) - condonada.get(s.id, ZERO)
        interes = (
            _monto(s.interest_amount) - _monto(fila.get('interes')) - _monto(fila.get('condonado'))
        )
        capital = _monto(s.principal_amount) - _monto(fila.get('capital'))
        mora, interes, capital = (max(v, ZERO) for v in (mora, interes, capital))
        if mora + interes + capital == ZERO:
            continue
        cuotas.append(
            CuotaAbierta(
                schedule_id=s.id,
                numero=s.installment_number,
                vence=s.due_date,
                mora=mora,
                interes=interes,
                capital=capital,
                vencida=s.due_date < today,
            )
        )
    return cuotas


def guardar_reparto(payment, reparto: Reparto) -> None:
    """Guarda las líneas de `reparto` para `payment` y deja sus montos = Σ líneas.

    `payment.schedule` queda en la primera cuota tocada (la más vieja). El pago debe
    estar guardado y sin líneas.
    """
    from moneyed import Money

    from apps.loans.models import PaymentAllocation

    moneda = payment.amount.currency

    def dinero(valor: Decimal) -> Money:
        return Money(_q(valor), moneda)

    PaymentAllocation.objects.bulk_create(
        [
            PaymentAllocation(
                payment=payment,
                schedule_id=ln.schedule_id,
                kind=ln.tipo,
                late_fee_paid=dinero(ln.mora),
                interest_paid=dinero(ln.interes),
                principal_paid=dinero(ln.capital),
                interest_waived=dinero(ln.interes_condonado),
            )
            for ln in reparto.lineas
        ]
    )
    payment.late_fee_paid = dinero(sum((ln.mora for ln in reparto.lineas), ZERO))
    payment.interest_paid = dinero(sum((ln.interes for ln in reparto.lineas), ZERO))
    payment.principal_paid = dinero(sum((ln.capital for ln in reparto.lineas), ZERO))
    payment.schedule_id = reparto.lineas[0].schedule_id if reparto.lineas else None
    payment.save(
        update_fields=['late_fee_paid', 'interest_paid', 'principal_paid', 'schedule', 'updated_at']
    )


def repartir_pago(payment, politica: PoliticaReparto = POLITICA_POR_DEFECTO) -> Reparto:
    """Reparte un pago ya guardado contra lo pendiente a su fecha y guarda sus líneas.

    Lanza `MontoExcedido` si el monto supera lo que se debe para saldar. Quien llama
    debe tener bloqueado el préstamo (`select_for_update`) para que dos pagos seguidos
    no repartan sobre el mismo pendiente.
    """
    cuotas = open_installments(payment.loan, payment.payment_date)
    reparto = allocate(cuotas, payment.amount.amount, politica, payment.amount.currency.code)
    guardar_reparto(payment, reparto)
    return reparto
