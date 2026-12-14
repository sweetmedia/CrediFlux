"""Cobrador asignado al préstamo (F4a).

GET  /api/loans/collectors/         (collections.view)       → [{id, nombre, prestamos_asignados}]
POST /api/loans/assign-collector/   (collections.supervise)   {loan_ids: [uuid], collector_id: int|null}
                                                              → {actualizados: int}
"""
from django.db.models import Count, Q
from rest_framework import serializers
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.permissions import TenantMatches
from apps.users.authz import ViewPermissionRequired

from .services import collectors
from .services.portfolio import EN_CARTERA


class AssignCollectorSerializer(serializers.Serializer):
    loan_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False, max_length=500)
    collector_id = serializers.IntegerField(allow_null=True)


class CollectorsView(APIView):
    permission_classes = [IsAuthenticated, TenantMatches, ViewPermissionRequired]
    permission_codes = {'GET': 'collections.view'}

    def get(self, request):
        # Sólo los préstamos en cartera (activos o en mora), la misma regla que la cartera y la mora.
        usuarios = collectors.cobradores_elegibles(request.tenant).annotate(
            _asignados=Count('collected_loans', filter=Q(collected_loans__status__in=EN_CARTERA))
        )
        filas = [
            {'id': u.pk, 'nombre': u.get_full_name() or u.email, 'prestamos_asignados': u._asignados}
            for u in usuarios
        ]
        filas.sort(key=lambda f: (f['nombre'].casefold(), f['id']))
        return Response(filas)


class AssignCollectorView(APIView):
    permission_classes = [IsAuthenticated, TenantMatches, ViewPermissionRequired]
    permission_codes = {'POST': 'collections.supervise'}

    def post(self, request):
        ser = AssignCollectorSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        collector = None
        collector_id = ser.validated_data['collector_id']
        if collector_id is not None:
            collector = collectors.cobradores_elegibles(request.tenant).filter(pk=collector_id).first()
            if collector is None:
                raise ValidationError({'collector_id': collectors.MENSAJE_NO_ELEGIBLE})
        actualizados = collectors.asignar_cobrador(
            ser.validated_data['loan_ids'], collector, request.user, request=request
        )
        return Response({'actualizados': actualizados})
