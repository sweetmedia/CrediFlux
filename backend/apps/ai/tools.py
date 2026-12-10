"""
Herramientas AI para CrediFlux.
Funciones que el agente puede invocar para consultar y analizar datos del sistema.
"""
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import timedelta
from decimal import Decimal

from django.db import connection
from django.db.models import Q, Sum
from django.utils import timezone
from djangosdk import tool

from apps.core.montos import sumar_por_moneda
from apps.tenants.currency import formato_monto
from apps.users.authz import has_perm

# Usuario de la petición que está atendiendo el agente. ChatView lo fija alrededor de
# `agent.handle()` (las herramientas corren en el mismo hilo); fuera de una petición no hay
# usuario y toda herramienta con datos se niega (falla cerrada).
_usuario_actual = ContextVar('cf_ai_usuario', default=None)

# Lo que cada código deja ver, para el texto que recibe el modelo cuando falta.
_QUE_DEJA_VER = {
    'customers.view': 'clientes',
    'loans.view': 'préstamos',
    'payments.view': 'pagos',
}


@contextmanager
def con_usuario(user):
    """Las herramientas llamadas dentro del bloque miden los permisos de `user`."""
    token = _usuario_actual.set(user)
    try:
        yield
    finally:
        _usuario_actual.reset(token)


def _puede(codigo):
    user = _usuario_actual.get()
    return user is not None and has_perm(user, codigo)


def _sin_permiso(*codigos):
    """Texto de negación del primer código que le falta al usuario, o None si los tiene todos."""
    for codigo in codigos:
        if not _puede(codigo):
            return f"No tienes permiso para ver {_QUE_DEJA_VER[codigo]}."
    return None


def _monto(valor):
    """Decimal de un Money, un Decimal o None."""
    if valor is None:
        return Decimal('0')
    return valor.amount if hasattr(valor, 'amount') else Decimal(str(valor))


def _moneda(money, por_defecto=None):
    """Código de la moneda de un Money; sin Money, el `por_defecto` o el de la financiera."""
    currency = getattr(money, 'currency', None)
    if currency is not None:
        return currency.code
    return por_defecto or getattr(connection.tenant, 'default_currency', None) or 'DOP'


def _fmt(money):
    """`US$ 1,000.00`: el monto de un Money en SU moneda."""
    return formato_monto(_monto(money), _moneda(money))


def _defecto():
    return getattr(connection.tenant, 'default_currency', None) or 'DOP'


def _total(qs, campo_moneda, campo):
    """Montos `{moneda: 'total'}` de `Sum(campo)` en `qs` (la moneda por defecto primero)."""
    return sumar_por_moneda(qs, campo_moneda, Sum(campo), defecto=_defecto())


def _fmt_montos(montos):
    """«RD$ 1,000.00 · US$ 50.00»: una moneda por segmento; sin ninguna, 0 en la por defecto."""
    if not montos:
        return formato_monto(0, _defecto())
    return ' · '.join(formato_monto(v, m) for m, v in montos.items())


@tool
def buscar_cliente(query: str) -> str:
    """Busca un cliente por nombre, cédula o número de cliente.

    Args:
        query: Nombre, número de cédula, o ID del cliente.
    """
    from apps.loans.models import Customer

    negado = _sin_permiso('customers.view')
    if negado:
        return negado

    customers = Customer.objects.filter(
        Q(first_name__icontains=query) |
        Q(last_name__icontains=query) |
        Q(id_number__icontains=query) |
        Q(customer_id__icontains=query)
    )[:5]

    if not customers:
        return f"No se encontraron clientes con '{query}'."

    results = []
    for c in customers:
        results.append(
            f"- {c.get_full_name()} | Cédula: {c.id_number} | "
            f"ID: {c.customer_id} | Estado: {c.status} | "
            f"Tel: {c.phone or 'N/A'}"
        )
    return f"Se encontraron {len(results)} cliente(s):\n" + "\n".join(results)


def _cliente(customer_id):
    from apps.loans.models import Customer

    return Customer.objects.filter(
        Q(customer_id=customer_id) | Q(id_number=customer_id)
    ).first()


@tool
def resumen_cliente(customer_id: str) -> str:
    """Obtiene el resumen completo de un cliente: datos personales, préstamos activos, historial de pagos.

    Args:
        customer_id: ID del cliente (ej: CUST-0001) o número de cédula.
    """
    from apps.loans.models import Loan, LoanPayment

    negado = _sin_permiso('customers.view')
    if negado:
        return negado

    customer = _cliente(customer_id)
    if not customer:
        return f"Cliente '{customer_id}' no encontrado."

    info = [
        f"📋 **{customer.get_full_name()}**",
        f"   Cédula: {customer.id_number}",
        f"   Teléfono: {customer.phone or 'N/A'}",
        f"   Email: {customer.email or 'N/A'}",
        f"   Estado laboral: {customer.employment_status or 'N/A'}",
        f"   Empleador: {customer.employer_name or 'N/A'}",
        f"   Ingreso mensual: {_fmt(customer.monthly_income)}",
        "",
        "💰 Resumen financiero:",
    ]

    negado = _sin_permiso('loans.view')
    if negado:
        info.append(f"   {negado}")
    else:
        loans = Loan.objects.filter(customer=customer)
        active_loans = loans.filter(status='active')
        total_disbursed = _total(loans, 'principal_amount_currency', 'principal_amount')
        info += [
            f"   Total préstamos: {loans.count()}",
            f"   Préstamos activos: {active_loans.count()}",
            f"   Total desembolsado: {_fmt_montos(total_disbursed)}",
        ]
        for loan in active_loans:
            info.append(
                f"   📌 Préstamo {loan.loan_number}: {_fmt(loan.principal_amount)}"
                f" - {loan.get_status_display()}"
            )

    negado = _sin_permiso('payments.view')
    if negado:
        info.append(f"   {negado}")
    else:
        total_paid = _total(
            LoanPayment.objects.filter(loan__customer=customer, status='completed'),
            'amount_currency', 'amount',
        )
        info.append(f"   Total pagado: {_fmt_montos(total_paid)}")

    return "\n".join(info)


@tool
def analizar_riesgo_cliente(customer_id: str) -> str:
    """Analiza el riesgo crediticio de un cliente basado en su historial de pagos, estabilidad laboral e ingresos.

    Args:
        customer_id: ID del cliente o número de cédula.
    """
    from apps.loans.models import Loan, LoanSchedule

    # El análisis se hace con sus préstamos y cuotas: sin loans.view no hay análisis.
    negado = _sin_permiso('customers.view', 'loans.view')
    if negado:
        return negado

    customer = _cliente(customer_id)
    if not customer:
        return f"Cliente '{customer_id}' no encontrado."

    loans = Loan.objects.filter(customer=customer)
    schedules = LoanSchedule.objects.filter(loan__customer=customer)

    # Factor 1: Historial de pagos puntuales
    total_schedules = schedules.filter(status__in=['paid', 'overdue', 'partial']).count()
    overdue_schedules = schedules.filter(status='overdue').count()
    on_time_rate = ((total_schedules - overdue_schedules) / total_schedules * 100) if total_schedules > 0 else 0

    # Factor 2: Estabilidad laboral
    employment_score = 0
    if customer.employment_start_date:
        months_employed = (timezone.localdate() - customer.employment_start_date).days / 30
        if months_employed >= 24:
            employment_score = 100
        elif months_employed >= 12:
            employment_score = 75
        elif months_employed >= 6:
            employment_score = 50
        else:
            employment_score = 25

    # Factor 3: Capacidad de pago (deuda vs ingreso). La razón sólo se calcula dentro de la
    # moneda del ingreso (sin ingreso, la por defecto de la financiera): las cuotas de los
    # préstamos en otra moneda se listan aparte y no entran en ella (no hay tasas).
    monthly_income = _monto(customer.monthly_income)
    moneda_ingreso = _moneda(customer.monthly_income)
    active_monthly_obligations = Decimal('0')
    otras_obligaciones = {}
    for loan in loans.filter(status='active'):
        pending = schedules.filter(loan=loan, status='pending').first()
        if pending:
            moneda = _moneda(pending.total_amount)
            if moneda == moneda_ingreso:
                active_monthly_obligations += _monto(pending.total_amount)
            else:
                otras_obligaciones[moneda] = otras_obligaciones.get(moneda, Decimal('0')) + _monto(pending.total_amount)

    debt_ratio = (active_monthly_obligations / monthly_income * 100) if monthly_income > 0 else 100

    # Score compuesto. Con obligaciones en otra moneda la razón es parcial (le faltan esas
    # cuotas): el factor de deuda sale del puntaje y su peso se reparte entre los demás, y la
    # recomendación nunca aprueba con ella (las otras monedas piden revisión manual).
    # Sin ingreso la razón no se conoce (no es parcial): sigue el centinela de 100 % y el
    # factor de deuda en 0, como siempre; sólo se añade el aviso de las otras monedas.
    parcial = bool(otras_obligaciones) and monthly_income > 0
    payment_weight = 0.50
    employment_weight = 0.25
    debt_weight = 0.25
    debt_score = max(0, 100 - float(debt_ratio))

    if parcial:
        total_score = (on_time_rate * payment_weight + employment_score * employment_weight) / (
            payment_weight + employment_weight
        )
    else:
        total_score = (on_time_rate * payment_weight +
                       employment_score * employment_weight +
                       debt_score * debt_weight)

    # Clasificación
    if total_score >= 80:
        risk_level = "🟢 BAJO"
        recommendation = (
            "Historial y estabilidad favorables." if parcial
            else "Cliente confiable. Aprobación recomendada."
        )
    elif total_score >= 60:
        risk_level = "🟡 MODERADO"
        recommendation = "Revisar condiciones. Considerar garante o colateral."
    elif total_score >= 40:
        risk_level = "🟠 ALTO"
        recommendation = "Requiere garantías adicionales y verificación exhaustiva."
    else:
        risk_level = "🔴 MUY ALTO"
        recommendation = "No recomendado sin garantías sustanciales."

    obligaciones = [
        f"  • Obligaciones mensuales: {formato_monto(active_monthly_obligations, moneda_ingreso)}",
    ]
    if otras_obligaciones:
        otras = ' · '.join(formato_monto(otras_obligaciones[m], m) for m in sorted(otras_obligaciones))
        obligaciones.append(f"  • Obligaciones en otras monedas (fuera de la razón): {otras}")
        recommendation += (
            f" Las obligaciones en otra moneda ({otras}) requieren revisión manual de la capacidad"
            " de pago antes de decidir"
            + (": el puntaje no incluye la razón deuda/ingreso." if parcial else ".")
        )
    if parcial:
        risk_level += " (preliminar)"
        linea_ratio = (
            f"  • Ratio deuda/ingreso: {debt_ratio:.1f}% parcial (sin obligaciones en otra moneda);"
            " fuera del puntaje"
        )
    else:
        linea_ratio = f"  • Ratio deuda/ingreso: {debt_ratio:.1f}% (score: {debt_score:.0f}/100)"

    return "\n".join([
        f"📊 **Análisis de Riesgo — {customer.get_full_name()}**",
        "",
        f"Puntaje total: {total_score:.0f}/100 → Riesgo: {risk_level}",
        "",
        "Desglose:",
        f"  • Pagos puntuales: {on_time_rate:.0f}% ({total_schedules - overdue_schedules}/{total_schedules} a tiempo)",
        f"  • Estabilidad laboral: {employment_score}/100",
        linea_ratio,
        f"  • Ingreso mensual: {formato_monto(monthly_income, moneda_ingreso)}",
        *obligaciones,
        "",
        f"💡 Recomendación: {recommendation}",
    ])


@tool
def dashboard_resumen() -> str:
    """Obtiene el resumen ejecutivo del dashboard: cartera total, préstamos activos, mora, cobros del día."""
    from apps.loans.models import Loan, LoanPayment, LoanSchedule

    negado = _sin_permiso('loans.view')
    if negado:
        return negado

    today = timezone.localdate()

    total_loans = Loan.objects.count()
    active_loans = Loan.objects.filter(status='active').count()

    total_portfolio = _total(Loan.objects.filter(status='active'), 'principal_amount_currency', 'principal_amount')

    # Mora
    overdue_schedules = LoanSchedule.objects.filter(
        due_date__lt=today,
        status__in=['pending', 'partial', 'overdue']
    )
    overdue_count = overdue_schedules.values('loan').distinct().count()
    overdue_amount = _total(overdue_schedules, 'total_amount_currency', 'total_amount')

    # Vencimientos hoy
    due_today = LoanSchedule.objects.filter(
        due_date=today,
        status__in=['pending', 'partial']
    ).count()

    lineas = [
        f"📊 **Dashboard CrediFlux — {today.strftime('%d/%m/%Y')}**",
        "",
        f"Cartera total: {_fmt_montos(total_portfolio)}",
        f"Préstamos activos: {active_loans} de {total_loans}",
        "",
        "⚠️ Mora:",
        f"  • Préstamos en mora: {overdue_count}",
        f"  • Monto vencido: {_fmt_montos(overdue_amount)}",
        "",
        "💵 Hoy:",
    ]
    negado = _sin_permiso('payments.view')
    if negado:
        lineas.append(f"  • {negado}")
    else:
        today_payments = LoanPayment.objects.filter(payment_date=today, status='completed')
        today_collected = _total(today_payments, 'amount_currency', 'amount')
        lineas.append(
            f"  • Cobros realizados: {_fmt_montos(today_collected)} ({today_payments.count()} pagos)"
        )
    lineas.append(f"  • Cuotas por vencer hoy: {due_today}")
    return "\n".join(lineas)


@tool
def clientes_en_mora() -> str:
    """Lista los clientes con cuotas vencidas, ordenados por días de atraso (más críticos primero)."""
    from apps.loans.models import LoanSchedule

    negado = _sin_permiso('loans.view', 'customers.view')
    if negado:
        return negado

    today = timezone.localdate()
    overdue = LoanSchedule.objects.filter(
        due_date__lt=today,
        status__in=['pending', 'partial', 'overdue']
    ).select_related('loan', 'loan__customer').order_by('due_date')[:20]

    if not overdue:
        return "✅ No hay clientes en mora actualmente."

    results = []
    seen = set()
    for s in overdue:
        customer = s.loan.customer
        if customer.id in seen:
            continue
        seen.add(customer.id)
        days = (today - s.due_date).days
        results.append(
            f"  {'🔴' if days > 30 else '🟡'} {customer.get_full_name()} — "
            f"{days} días | {_fmt(s.total_amount)} | "
            f"Préstamo: {s.loan.loan_number} | Tel: {customer.phone or 'N/A'}"
        )

    return f"⚠️ **Clientes en mora ({len(results)}):**\n" + "\n".join(results)


@tool
def calcular_prestamo(monto: float, tasa_mensual: float, plazo_meses: int, metodo: str = "french") -> str:
    """Calcula las cuotas de un préstamo con diferentes métodos de amortización.

    Args:
        monto: Monto del préstamo, en la moneda por defecto de la financiera.
        tasa_mensual: Tasa de interés mensual (ej: 3.5 para 3.5%).
        plazo_meses: Plazo en meses.
        metodo: Método de amortización: french, flat, saldo_insoluto, german.
    """
    if not isinstance(plazo_meses, int) or not 1 <= plazo_meses <= 600:
        return "plazo_meses debe estar entre 1 y 600."

    moneda = _moneda(None)
    monto = Decimal(str(monto))
    tasa = Decimal(str(tasa_mensual)) / 100

    if metodo == 'french':
        # Cuota fija (sistema francés)
        if tasa > 0:
            cuota = monto * (tasa * (1 + tasa) ** plazo_meses) / ((1 + tasa) ** plazo_meses - 1)
        else:
            cuota = monto / plazo_meses
        total = cuota * plazo_meses
        total_interes = total - monto
    elif metodo == 'flat':
        total_interes = monto * tasa * plazo_meses
        total = monto + total_interes
        cuota = total / plazo_meses
    elif metodo == 'saldo_insoluto':
        capital_fijo = monto / plazo_meses
        primer_interes = monto * tasa
        primera_cuota = capital_fijo + primer_interes
        ultima_cuota = capital_fijo + (capital_fijo * tasa)
        total_interes = sum([(monto - capital_fijo * i) * tasa for i in range(plazo_meses)])
        total = monto + total_interes
        cuota = primera_cuota  # Variable, mostrar primera
    elif metodo == 'german':
        capital_fijo = monto / plazo_meses
        primer_interes = monto * tasa
        primera_cuota = capital_fijo + primer_interes
        total_interes = sum([(monto - capital_fijo * i) * tasa for i in range(plazo_meses)])
        total = monto + total_interes
        cuota = primera_cuota
    else:
        return f"Método '{metodo}' no soportado. Usa: french, flat, saldo_insoluto, german."

    return "\n".join([
        f"🧮 **Cálculo de Préstamo**",
        f"",
        f"Monto: {formato_monto(monto, moneda)}",
        f"Tasa mensual: {tasa_mensual}%",
        f"Plazo: {plazo_meses} meses",
        f"Método: {metodo}",
        f"",
        f"{'Cuota fija' if metodo in ('french', 'flat') else 'Primera cuota'}: {formato_monto(cuota, moneda)}",
        f"Total intereses: {formato_monto(total_interes, moneda)}",
        f"Total a pagar: {formato_monto(total, moneda)}",
    ])


@tool
def proyeccion_cobros(dias: int = 7) -> str:
    """Proyecta los cobros esperados para los próximos días.

    Args:
        dias: Número de días a proyectar (default: 7).
    """
    from apps.loans.models import LoanSchedule

    negado = _sin_permiso('loans.view')
    if negado:
        return negado

    today = timezone.localdate()
    upcoming = LoanSchedule.objects.filter(
        due_date__gte=today,
        due_date__lte=today + timedelta(days=dias),
        status__in=['pending', 'partial']
    ).order_by('due_date')

    if not upcoming:
        return f"No hay cobros programados en los próximos {dias} días."

    # Totales por moneda: las cuotas van en la de su préstamo y no se suman entre sí.
    defecto = _defecto()
    total = {}
    by_day = {}
    for s in upcoming:
        amount = _monto(s.total_amount)
        moneda = _moneda(s.total_amount)
        total[moneda] = total.get(moneda, Decimal('0')) + amount
        day_str = s.due_date.strftime('%a %d/%m')
        if day_str not in by_day:
            by_day[day_str] = {'count': 0, 'amount': {}}
        by_day[day_str]['count'] += 1
        by_day[day_str]['amount'][moneda] = by_day[day_str]['amount'].get(moneda, Decimal('0')) + amount

    def _ordenado(montos):
        return {m: montos[m] for m in sorted(montos, key=lambda m: (m != defecto, m)) if montos[m]}

    lines = [f"📅 **Proyección de cobros — Próximos {dias} días**", ""]
    for day, data in by_day.items():
        lines.append(f"  {day}: {data['count']} cuotas = {_fmt_montos(_ordenado(data['amount']))}")
    lines.append("")
    lines.append(f"Total esperado: {_fmt_montos(_ordenado(total))} ({upcoming.count()} cuotas)")

    return "\n".join(lines)
