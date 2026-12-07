"""Tablero de mora por préstamo (F4a): `GET /api/loans/overdue-board/` (collections.view).

Parámetros: tramo (1-30|31-60|61-90|90+), con_promesa=1, sin_gestion=1, collector (id|none),
search (cliente, número de préstamo o teléfono), ordering (dias|vencido|mora|ultima_gestion|
cliente|numero, con «-»; por defecto -dias), page (25 por página). `resumen` y `conteos` son de toda
la mora, no del filtro. Las reglas viven en `services/overdue_board.py`.
"""
from django.core.exceptions import ValidationError as DjangoValidationError
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.permissions import TenantMatches
from apps.users.authz import ViewPermissionRequired

from .models_collections import CollectionContact
from .services import overdue_board

TIPOS = dict(CollectionContact.CONTACT_TYPE_CHOICES)
RESULTADOS = dict(CollectionContact.OUTCOME_CHOICES)


def _dinero(valor) -> str:
    return f'{valor:.2f}'


class TableroPagination(PageNumberPagination):
    page_size = 25

    def get_paginated_response(self, data, extra=None):
        respuesta = super().get_paginated_response(data)
        respuesta.data = {**{k: respuesta.data[k] for k in ('count', 'next', 'previous')}, **(extra or {}),
                          'results': data}
        return respuesta


def _telefono(customer):
    for numero in (customer.phone, customer.alternate_phone):
        if numero and str(numero):
            return str(numero)
    return None


def _fila(loan) -> dict:
    collector = loan.collector
    ultima = None
    if loan._ultima:
        ultima = {
            'fecha': timezone.localtime(loan._ultima).date().isoformat(),
            'tipo': loan._ultimo_tipo,
            'tipo_label': TIPOS.get(loan._ultimo_tipo, loan._ultimo_tipo),
            'resultado_label': RESULTADOS.get(loan._ultimo_resultado, loan._ultimo_resultado),
        }
    promesa = None
    if loan._promesa_fecha:
        promesa = {'fecha': loan._promesa_fecha.isoformat(), 'monto': _dinero(overdue_board._q(loan._promesa_monto))}
    return {
        'id': str(loan.id),
        'numero': loan.loan_number,
        'cliente': loan.customer.get_full_name(),
        'customer_id': str(loan.customer_id),
        'telefono': _telefono(loan.customer),
        'collector': loan.collector_id,
        'collector_name': (collector.get_full_name() or collector.email) if collector else None,
        # null sin cobrador; false si el asignado ya no puede cobrar (desactivado o sin permiso).
        'collector_elegible': loan._cobrador_ok,
        'vencido': _dinero(overdue_board._q(loan._vencido)),
        'cuotas_vencidas': int(loan._cuotas or 0),
        'mora': _dinero(loan._mora),
        'dias': loan._dias,
        'ultima_gestion': ultima,
        'promesa': promesa,
    }


class OverdueBoardView(APIView):
    permission_classes = [IsAuthenticated, TenantMatches, ViewPermissionRequired]
    permission_codes = {'GET': 'collections.view'}

    def get(self, request):
        hoy = timezone.localdate()
        params = request.query_params
        filtros = {
            'tramo': params.get('tramo'),
            'con_promesa': params.get('con_promesa') == '1',
            'sin_gestion': params.get('sin_gestion') == '1',
            'collector': (params.get('collector') or '').strip(),
            'search': params.get('search') or '',
            'ordering': params.get('ordering'),
        }
        try:
            qs = overdue_board.filas(hoy, filtros, request.tenant)
        except DjangoValidationError as exc:
            raise ValidationError(exc.message_dict)
        paginador = TableroPagination()
        pagina = paginador.paginate_queryset(qs, request, view=self)
        resumen = overdue_board.resumen(hoy)
        resumen = {
            **resumen,
            'saldo_en_riesgo': _dinero(resumen['saldo_en_riesgo']),
            'vencido': _dinero(resumen['vencido']),
            'mora': _dinero(resumen['mora']),
            'pct_cartera': None if resumen['pct_cartera'] is None else float(resumen['pct_cartera']),
            'promesas': {**resumen['promesas'], 'monto': _dinero(resumen['promesas']['monto'])},
        }
        return paginador.get_paginated_response(
            [_fila(loan) for loan in pagina],
            extra={'resumen': resumen, 'conteos': overdue_board.conteos(hoy, request.tenant)},
        )
