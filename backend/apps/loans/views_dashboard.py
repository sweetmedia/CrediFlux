"""Endpoints del dashboard: Gerencia y Cobranza (F3b-2).

Las cifras salen de `services/portfolio.py` y `services/collections_desk.py` (fuente única);
aquí sólo se eligen los bloques según los permisos del usuario y se pasa a JSON.

Formato del JSON: dinero como string con 2 decimales (`"12345.00"`), porcentajes como string
con 1 decimal (`"52.1"`) o `null` sin base, conteos como enteros, fechas ISO (`"2026-12-05"`),
horas `"HH:MM:SS"`, `generado` como fecha y hora ISO con zona, ids de préstamo como string.

GET /api/loans/dashboard/manager/?period=today|month|quarter   (por defecto month)
    Sólo exige sesión; cada bloque según permiso. Un bloque sin permiso: la llave no viene.

    periodo: {clave, inicio, fin}
    generado: datetime
    — loans.view —
    cartera: {bruta, prestamos, clientes}
    antiguedad: [{tramo: al_dia|1_30|31_60|61_90|90_mas, prestamos, saldo, pct}]
    par: {"30"|"60"|"90": {pct, saldo, prestamos, clientes}}
    clientes: {activos, nuevos_mes}          (clientes con saldo; nuevos = 1er desembolso en el mes)
    por_tipo: [{tipo, etiqueta, prestamos, saldo}]
    — loans.view + payments.view —
    eficiencia: {exigible, cobrado, pct}                     (del periodo)
    programado_vs_cobrado: [{mes: "YYYY-MM", programado, cobrado, pct, parcial}]  (12 meses)
    recaudado_vs_desembolsado: {recaudado, desembolsado, prestamos_nuevos, neto}  (del periodo)
    cuotas_hoy: {total, cobrado, cuotas, cobradas,
                 filas: [{loan_id, numero, cliente, monto, cobrada_a}]}  (cobrada_a: hora o null)
    — loans.approve —
    solicitudes: {cantidad, monto, mas_antigua_dias (null sin solicitudes),
                  filas (≤5, la más antigua primero):
                    [{loan_id, numero, tipo (etiqueta), cliente, oficial (null sin oficial),
                      monto, espera (días desde que se creó)}]}
    — collections.view —
    mora_sin_gestion: {cantidad (préstamos), de_clientes,
                       peor: {loan_id, numero, cliente, dias_atraso, vencido} | null}
        (más de 30 días de atraso y 7 o más sin gestión; `peor` = el de más días de atraso)
    promesas: {hoy, rotas_ayer}   (préstamos que deben algo hoy, como la cola de Cobranza)

GET /api/loans/dashboard/collections/?period=today|week|month   (por defecto today)
    Exige collections.view (403 con required_permission si no).

    periodo, generado: como arriba
    vencido: {monto, cuotas, prestamos, prestamos_30}
    eficiencia: {exigible, cobrado, pct}                     (sólo con payments.view)
    eficiencia_financiera: {exigible, cobrado, pct}          (sólo con payments.view)
        No hay cartera asignada por cobrador: las dos son la misma cifra de la financiera
        para el periodo; el frontend la muestra como «vs la financiera».
    cuotas_hoy: como en Gerencia                             (sólo con payments.view)
    promesas_cumplidas: {cumplidas, vencidas, pct, rotas_ayer}   (últimos 30 días hasta ayer)
    prestamos_en_gestion: {prestamos, clientes}
        (cuota vencida, promesa abierta o cuota que vence en los próximos 3 días)
    alertas: {sin_gestion, escalados, promesas_hoy, rotas_ayer}, cada una
        {cantidad, vencido (Σ de todas), filas (≤5)}; filas:
          sin_gestion:  {loan_id, numero, cliente, dias_atraso, vencido}
          escalados:    {loan_id, numero, cliente, contacto_id, fecha, dias_atraso, vencido,
                         visita_fallida: {fecha, resultado} | null}
          promesas_hoy, rotas_ayer: {loan_id, numero, cliente, vencido}
    cola: {total, en_juego, filas (≤20): [{prioridad, loan_id, numero, cliente, motivo,
           detalle, vencido, accion: llamar|whatsapp|visitar|reprogramar|registrar_pago,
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


def _solicitudes(hoy: date) -> dict:
    """Préstamos por aprobar (`pending`): cuántos, cuánto y las 5 más antiguas."""
    from apps.loans.models import Loan

    pendientes = Loan.objects.filter(status='pending')
    totales = pendientes.aggregate(cantidad=Count('pk'), monto=Sum('principal_amount'), primera=Min('created_at'))

    def _espera(creado):
        return (hoy - timezone.localtime(creado).date()).days

    filas = pendientes.select_related('customer', 'loan_officer').order_by('created_at', 'loan_number')
    return {
        'cantidad': totales['cantidad'],
        'monto': portfolio._q(totales['monto']),
        'mas_antigua_dias': _espera(totales['primera']) if totales['primera'] else None,
        'filas': [
            {
                'loan_id': loan.id,
                'numero': loan.loan_number,
                'tipo': portfolio.ETIQUETAS_TIPO.get(loan.loan_type, loan.loan_type),
                'cliente': loan.customer.get_full_name(),
                'oficial': loan.loan_officer.get_full_name() if loan.loan_officer else None,
                'monto': portfolio._q(loan.principal_amount.amount),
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


def _alerta(filas: list[dict]) -> dict:
    return {
        'cantidad': len(filas),
        'vencido': portfolio._q(sum((f['vencido'] for f in filas), Decimal('0'))),
        'filas': filas[:FILAS_ALERTA],
    }


class ManagerDashboardView(APIView):
    """Dashboard de Gerencia: cada bloque según los permisos del usuario (ver el módulo)."""

    permission_classes = [IsAuthenticated, TenantMatches, ViewPermissionRequired]
    permission_codes = {'GET': None}
    PERIODOS = ('today', 'month', 'quarter')

    def get(self, request):
        hoy = timezone.localdate()
        clave, inicio, fin = _periodo(request, self.PERIODOS, 'month', hoy)
        permisos = user_permissions(request.user)
        datos = _cabecera(clave, inicio, fin)

        if 'loans.view' in permisos:
            cartera = portfolio.cartera(hoy)
            datos['cartera'] = {k: cartera[k] for k in ('bruta', 'prestamos', 'clientes')}
            datos['antiguedad'] = portfolio.antiguedad(hoy)
            datos['par'] = portfolio.par(hoy)
            datos['clientes'] = {'activos': cartera['clientes'], 'nuevos_mes': cartera['nuevos_clientes_mes']}
            datos['por_tipo'] = portfolio.por_tipo(hoy)

            if 'payments.view' in permisos:
                datos['eficiencia'] = portfolio.eficiencia(inicio, fin, hoy)
                datos['programado_vs_cobrado'] = portfolio.programado_vs_cobrado(hoy)
                datos['recaudado_vs_desembolsado'] = portfolio.recaudado_vs_desembolsado(inicio, min(fin, hoy))
                datos['cuotas_hoy'] = collections_desk.cuotas_hoy(hoy)

        if 'loans.approve' in permisos:
            datos['solicitudes'] = _solicitudes(hoy)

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
        hoy = timezone.localdate()
        clave, inicio, fin = _periodo(request, self.PERIODOS, 'today', hoy)
        datos = {
            **_cabecera(clave, inicio, fin),
            'vencido': collections_desk.vencido(hoy),
            'promesas_cumplidas': collections_desk.promesas_cumplidas_30(hoy),
            'prestamos_en_gestion': collections_desk.prestamos_en_gestion(hoy),
            'alertas': {
                'sin_gestion': _alerta(collections_desk.sin_gestion(hoy)),
                'escalados': _alerta(collections_desk.escalados(hoy)),
                'promesas_hoy': _alerta(collections_desk.promesas_hoy(hoy)),
                'rotas_ayer': _alerta(collections_desk.promesas_rotas_ayer(hoy)),
            },
            'cola': collections_desk.cola(hoy),
            'mora_por_tramo': collections_desk.mora_por_tramo(hoy),
            'gestiones_semana': collections_desk.gestiones_semana(hoy),
            'promesas_por_semana': collections_desk.promesas_por_semana(hoy),
        }
        # Lo cobrado (eficiencia y cuotas de hoy cobradas) es dato de pagos: sólo con payments.view.
        if 'payments.view' in user_permissions(request.user):
            # Sin cartera asignada por cobrador, la eficiencia propia es la de la financiera.
            eficiencia = portfolio.eficiencia(inicio, fin, hoy)
            datos['eficiencia'] = eficiencia
            datos['eficiencia_financiera'] = eficiencia
            datos['cuotas_hoy'] = collections_desk.cuotas_hoy(hoy)
        return Response(_plano(datos))
