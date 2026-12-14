"""Endpoints del dashboard: Gerencia y Cobranza (F3b-2).

Las cifras salen de `services/portfolio.py` y `services/collections_desk.py` (fuente única);
aquí sólo se eligen los bloques según los permisos del usuario y se pasa a JSON.

Formato del JSON: dinero como string con 2 decimales (`"12345.00"`), porcentajes como string
con 1 decimal (`"52.1"`) o `null` sin base, conteos como enteros, fechas ISO (`"2026-12-05"`),
horas `"HH:MM:SS"`, `generado` como fecha y hora ISO con zona, ids de préstamo como string.

GET /api/loans/dashboard/manager/?period=today|month|quarter&moneda=XXX   (por defecto month y la
    moneda por defecto de la financiera)
    Sólo exige sesión; cada bloque según permiso. Un bloque sin permiso: la llave no viene.

    Dinero «total» por moneda: `{"DOP": "1200000.00", "USD": "15000.00"}` (la por defecto primero; `{}`
    sin datos). Los gráficos y tablas (antigüedad, par, por_tipo, eficiencia, programado_vs_cobrado,
    recaudado_vs_desembolsado, cuotas_hoy) son de UNA moneda, `moneda`: no se convierte ni se suma
    entre monedas, y los porcentajes se calculan dentro de ella.

    periodo: {clave, inicio, fin}
    generado: datetime
    moneda: la usada en los gráficos y tablas
    monedas: las que tienen préstamos que el tablero lee (la por defecto siempre incluida), para el selector.
        Sin `?moneda`, `moneda` es la por defecto si tiene datos y, si no, la primera de `monedas` con datos.
    — loans.view —
    cartera: {bruta: {moneda: monto}, prestamos, clientes}
    antiguedad: [{tramo: al_dia|1_30|31_60|61_90|90_mas, prestamos, saldo, pct}]
    par: {"30"|"60"|"90": {pct, saldo, prestamos, clientes}}
    clientes: {activos, nuevos_mes}          (clientes con saldo; nuevos = 1er desembolso en el mes)
    por_tipo: [{tipo, etiqueta, prestamos, saldo}]
    — loans.view + payments.view —
    eficiencia: {exigible, cobrado, pct}                     (del periodo)
    programado_vs_cobrado: [{mes: "YYYY-MM", programado, cobrado, pct, parcial}]  (12 meses)
    recaudado_vs_desembolsado: {recaudado, desembolsado, prestamos_nuevos, neto}  (del periodo)
    cuotas_hoy: {total, cobrado, cuotas, cobradas,
                 filas: [{loan_id, numero, cliente, moneda, monto, cobrada_a}]}  (cobrada_a: hora o null)
    — loans.approve —
    solicitudes: {cantidad, monto: {moneda: monto}, mas_antigua_dias (null sin solicitudes),
                  filas (≤5, la más antigua primero):
                    [{loan_id, numero, tipo (etiqueta), cliente, oficial (null sin oficial),
                      monto, moneda, espera (días desde que se creó)}]}
    — collections.view —
    mora_sin_gestion: {cantidad (préstamos), de_clientes,
                       peor: {loan_id, numero, cliente, dias_atraso, vencido, moneda} | null}
        (más de 30 días de atraso y 7 o más sin gestión; `peor` = el de más días de atraso)
    promesas: {hoy, rotas_ayer}   (préstamos que deben algo hoy, como la cola de Cobranza)

GET /api/loans/dashboard/collections/?period=today|week|month&moneda=XXX   (por defecto today y la
    moneda por defecto de la financiera)
    Exige collections.view (403 con required_permission si no).

    Los totales en dinero (vencido.monto, cola.en_juego, alertas[].vencido) van por moneda
    (`{"DOP": "...", "USD": "..."}`); las filas llevan la `moneda` de su préstamo. La mora por
    tramo, la eficiencia y las cuotas de hoy son de UNA moneda, `moneda` (no se convierte ni se
    suma entre monedas; los porcentajes se calculan dentro de ella).

    periodo, generado: como arriba
    moneda, monedas: como en Gerencia, sobre los préstamos en cartera o cobrados
    vencido: {monto: {moneda: monto}, cuotas, prestamos, prestamos_30}
    eficiencia: {exigible, cobrado, pct}                     (sólo con payments.view)
    eficiencia_financiera: {exigible, cobrado, pct}          (sólo con payments.view)
        No hay cartera asignada por cobrador: las dos son la misma cifra de la financiera
        para el periodo; el frontend la muestra como «vs la financiera».
    cuotas_hoy: como en Gerencia                             (sólo con payments.view)
    promesas_cumplidas: {cumplidas, vencidas, pct, rotas_ayer}   (últimos 30 días hasta ayer)
    prestamos_en_gestion: {prestamos, clientes}
        (cuota vencida, promesa abierta o cuota que vence en los próximos 3 días)
    alertas: {sin_gestion, escalados, promesas_hoy, rotas_ayer}, cada una
        {cantidad, vencido (Σ de todas, por moneda), filas (≤5)}; filas:
          sin_gestion:  {loan_id, numero, cliente, moneda, dias_atraso, vencido}
          escalados:    {loan_id, numero, cliente, moneda, contacto_id, fecha, dias_atraso, vencido,
                         visita_fallida: {fecha, resultado} | null}
          promesas_hoy, rotas_ayer: {loan_id, numero, cliente, moneda, vencido}
    cola: {total, en_juego (por moneda), filas (≤20): [{prioridad, loan_id, numero, cliente, moneda,
           motivo, detalle, vencido, accion: llamar|whatsapp|visitar|reprogramar|registrar_pago,
           telefono | null}]}
    mora_por_tramo: [{tramo: 1_30|31_60|61_90|90_mas, cuotas, monto, pct}]
    gestiones_semana: {dias: [{dia, gestiones, contactados}] (lun–vie), gestiones,
                       contactados, tasa_contacto}
    promesas_por_semana: {semanas: [{desde, hasta, vencidas, cumplidas}] (4, la más antigua
                          primero), vencidas, cumplidas, cumplimiento}
"""
from __future__ import annotations

from datetime import date, datetime, time
from decimal import Decimal
from uuid import UUID

from django.db.models import Count, Min, Sum
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.montos import (
    agregados_por_moneda,
    columna,
    moneda_con_datos,
    moneda_de_request,
    monedas_con_datos,
)
from apps.core.permissions import TenantMatches
from apps.users.authz import ViewPermissionRequired, user_permissions

from .services import collections_desk, portfolio

FILAS_ALERTA = 5


def _plano(valor):
    """Pasa la salida de los servicios a tipos JSON (ver el docstring del módulo)."""
    if isinstance(valor, dict):
        return {str(k): _plano(v) for k, v in valor.items()}
    if isinstance(valor, list | tuple):
        return [_plano(v) for v in valor]
    if isinstance(valor, Decimal):
        return format(valor, 'f')
    if isinstance(valor, datetime | date | time):
        return valor.isoformat()
    if isinstance(valor, UUID):
        return str(valor)
    return valor


def _periodo(request, claves: tuple[str, ...], por_defecto: str, hoy: date):
    clave = request.query_params.get('period', por_defecto)
    if clave not in claves:
        raise ValidationError({'period': [f'Usa {", ".join(claves[:-1])} o {claves[-1]}.']})
    inicio, fin = portfolio.periodo(clave, hoy)
    return clave, inicio, fin


def _cabecera(clave, inicio, fin) -> dict:
    return {
        'periodo': {'clave': clave, 'inicio': inicio, 'fin': fin},
        'generado': timezone.localtime(),
    }


def _solicitudes(hoy: date, defecto: str) -> dict:
    """Préstamos por aprobar (`pending`): cuántos, cuánto (por moneda) y las 5 más antiguas."""
    from apps.loans.models import Loan

    pendientes = Loan.objects.filter(status='pending')
    totales = pendientes.aggregate(cantidad=Count('pk'), primera=Min('created_at'))
    montos = agregados_por_moneda(pendientes, 'principal_amount_currency', defecto=defecto, monto=Sum('principal_amount'))

    def _espera(creado):
        return (hoy - timezone.localtime(creado).date()).days

    filas = pendientes.select_related('customer', 'loan_officer').order_by('created_at', 'loan_number')
    return {
        'cantidad': totales['cantidad'],
        'monto': columna(montos, 'monto'),
        'mas_antigua_dias': _espera(totales['primera']) if totales['primera'] else None,
        'filas': [
            {
                'loan_id': loan.id,
                'numero': loan.loan_number,
                'tipo': portfolio.ETIQUETAS_TIPO.get(loan.loan_type, loan.loan_type),
                'cliente': loan.customer.get_full_name(),
                'oficial': loan.loan_officer.get_full_name() if loan.loan_officer else None,
                'monto': portfolio._q(loan.principal_amount.amount),
                'moneda': loan.principal_amount_currency,
                'espera': _espera(loan.created_at),
            }
            for loan in filas[:FILAS_ALERTA]
        ],
    }


def _mora_sin_gestion(hoy: date) -> dict:
    from apps.loans.models import Loan

    filas = collections_desk.sin_gestion(hoy)
    clientes = (
        Loan.objects.filter(pk__in=[f['loan_id'] for f in filas]).values('customer').distinct().count()
        if filas else 0
    )
    return {'cantidad': len(filas), 'de_clientes': clientes, 'peor': filas[0] if filas else None}


def _alerta(filas: list[dict], defecto: str) -> dict:
    por_moneda = {}
    for f in filas:
        por_moneda[f['moneda']] = por_moneda.get(f['moneda'], Decimal('0')) + f['vencido']
    vencido = {m: f'{portfolio._q(v):.2f}' for m, v in por_moneda.items() if v}
    return {
        'cantidad': len(filas),
        'vencido': {m: vencido[m] for m in sorted(vencido, key=lambda m: (m != defecto, m))},
        'filas': filas[:FILAS_ALERTA],
    }


def _moneda_del_tablero(request, leidos, defecto: str) -> tuple[str, list[str]]:
    """`(moneda, monedas)` de un tablero que lee los préstamos `leidos`. Sin `?moneda`, la por
    defecto sólo manda si tiene datos; si no, la primera moneda que los tenga."""
    moneda = moneda_de_request(request, defecto=defecto)
    if not request.query_params.get('moneda'):
        con_datos = leidos.order_by().values_list('principal_amount_currency', flat=True).distinct()
        moneda = moneda_con_datos(con_datos, defecto=defecto)
    return moneda, monedas_con_datos(leidos, 'principal_amount_currency', defecto=defecto)


class ManagerDashboardView(APIView):
    """Dashboard de Gerencia: cada bloque según los permisos del usuario (ver el módulo)."""

    permission_classes = [IsAuthenticated, TenantMatches, ViewPermissionRequired]
    permission_codes = {'GET': None}
    PERIODOS = ('today', 'month', 'quarter')

    def get(self, request):
        from apps.loans.models import Loan

        hoy = timezone.localdate()
        clave, inicio, fin = _periodo(request, self.PERIODOS, 'month', hoy)
        permisos = user_permissions(request.user)
        defecto = getattr(request.tenant, 'default_currency', None) or 'DOP'
        # Los préstamos que el tablero lee: solicitudes, cartera, cobrados y castigados.
        leidos = Loan.objects.filter(status__in=('pending', *portfolio.DESEMBOLSADOS))
        moneda, monedas = _moneda_del_tablero(request, leidos, defecto)
        datos = {**_cabecera(clave, inicio, fin), 'moneda': moneda, 'monedas': monedas}

        if 'loans.view' in permisos:
            # La cartera bruta va por moneda; antigüedad, PAR y tipos son de la moneda elegida.
            cartera = portfolio.cartera(hoy, defecto)
            datos['cartera'] = {k: cartera[k] for k in ('bruta', 'prestamos', 'clientes')}
            datos['antiguedad'] = portfolio.antiguedad(hoy, moneda)
            datos['par'] = portfolio.par(hoy, moneda)
            datos['clientes'] = {'activos': cartera['clientes'], 'nuevos_mes': cartera['nuevos_clientes_mes']}
            datos['por_tipo'] = portfolio.por_tipo(hoy, moneda)

            if 'payments.view' in permisos:
                datos['eficiencia'] = portfolio.eficiencia(inicio, fin, hoy, moneda=moneda)
                datos['programado_vs_cobrado'] = portfolio.programado_vs_cobrado(hoy, moneda)
                datos['recaudado_vs_desembolsado'] = portfolio.recaudado_vs_desembolsado(inicio, min(fin, hoy), moneda)
                datos['cuotas_hoy'] = collections_desk.cuotas_hoy(hoy, moneda=moneda)

        if 'loans.approve' in permisos:
            datos['solicitudes'] = _solicitudes(hoy, defecto)

        if 'collections.view' in permisos:
            datos['mora_sin_gestion'] = _mora_sin_gestion(hoy)
            datos['promesas'] = collections_desk.conteo_promesas(hoy)

        return Response(_plano(datos))


class CollectionsDashboardView(APIView):
    """Dashboard de Cobranza (collections.view). Ver el módulo para la forma del JSON."""

    permission_classes = [IsAuthenticated, TenantMatches, ViewPermissionRequired]
    permission_codes = {'GET': 'collections.view'}
    PERIODOS = ('today', 'week', 'month')

    def get(self, request):
        from apps.loans.models import Loan

        hoy = timezone.localdate()
        clave, inicio, fin = _periodo(request, self.PERIODOS, 'today', hoy)
        defecto = getattr(request.tenant, 'default_currency', None) or 'DOP'
        # Los préstamos que el tablero lee: en cartera (mora y cola) y cobrados (eficiencia).
        moneda, monedas = _moneda_del_tablero(request, Loan.objects.filter(status__in=portfolio.CON_COBRO), defecto)
        datos = {
            **_cabecera(clave, inicio, fin),
            'moneda': moneda,
            'monedas': monedas,
            'vencido': collections_desk.vencido(hoy, defecto),
            'promesas_cumplidas': collections_desk.promesas_cumplidas_30(hoy),
            'prestamos_en_gestion': collections_desk.prestamos_en_gestion(hoy),
            'alertas': {
                'sin_gestion': _alerta(collections_desk.sin_gestion(hoy), defecto),
                'escalados': _alerta(collections_desk.escalados(hoy), defecto),
                'promesas_hoy': _alerta(collections_desk.promesas_hoy(hoy), defecto),
                'rotas_ayer': _alerta(collections_desk.promesas_rotas_ayer(hoy), defecto),
            },
            'cola': collections_desk.cola(hoy, defecto),
            'mora_por_tramo': collections_desk.mora_por_tramo(hoy, moneda),
            'gestiones_semana': collections_desk.gestiones_semana(hoy),
            'promesas_por_semana': collections_desk.promesas_por_semana(hoy),
        }
        # Lo cobrado (eficiencia y cuotas de hoy cobradas) es dato de pagos: sólo con payments.view.
        if 'payments.view' in user_permissions(request.user):
            # Sin cartera asignada por cobrador, la eficiencia propia es la de la financiera.
            eficiencia = portfolio.eficiencia(inicio, fin, hoy, moneda=moneda)
            datos['eficiencia'] = eficiencia
            datos['eficiencia_financiera'] = eficiencia
            datos['cuotas_hoy'] = collections_desk.cuotas_hoy(hoy, moneda=moneda)
        return Response(_plano(datos))
