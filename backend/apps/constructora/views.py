"""Vistas del módulo Constructora: inventario."""
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.core.permissions import ModuleEnabled
from apps.users.authz import ViewPermissionRequired

from .models import Building, Project, Unit, UnitType
from .serializers import (
    BuildingSerializer,
    ProjectSerializer,
    UnitSerializer,
    UnitTypeSerializer,
)

VIEW = 'constructora.projects.view'
MANAGE = 'constructora.projects.manage'

CRUD_CODES = {
    'list': VIEW,
    'retrieve': VIEW,
    'create': MANAGE,
    'update': MANAGE,
    'partial_update': MANAGE,
    'destroy': MANAGE,
}


class InventoryViewSet(viewsets.ModelViewSet):
    """Base: auditoría de autor y permisos del inventario."""

    permission_classes = [IsAuthenticated, ModuleEnabled.de('constructora'), ViewPermissionRequired]
    permission_codes = CRUD_CODES

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user, updated_by=self.request.user)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)


class ProjectViewSet(InventoryViewSet):
    queryset = Project.objects.all()
    serializer_class = ProjectSerializer
    permission_codes = {**CRUD_CODES, 'units': VIEW}

    def perform_destroy(self, instance):
        if Unit.objects.filter(building__project=instance).exists():
            raise ValidationError({'detail': 'El proyecto tiene unidades; no se puede eliminar.'})
        instance.delete()

    @action(detail=True, methods=['get'], pagination_class=None)
    def units(self, request, pk=None):
        """Mapa del proyecto: todas las unidades con edificio, piso, tipo y estado."""
        project = self.get_object()
        unidades = (
            Unit.objects.filter(building__project=project)
            .select_related('building__project', 'unit_type')
        )
        return Response(UnitSerializer(unidades, many=True, context={'request': request}).data)


class BuildingViewSet(InventoryViewSet):
    queryset = Building.objects.select_related('project')
    serializer_class = BuildingSerializer
    filterset_fields = ['project']

    def perform_destroy(self, instance):
        if instance.units.exists():
            raise ValidationError({'detail': 'El edificio tiene unidades; no se puede eliminar.'})
        instance.delete()


class UnitTypeViewSet(InventoryViewSet):
    queryset = UnitType.objects.select_related('project')
    serializer_class = UnitTypeSerializer
    filterset_fields = ['project']

    def perform_destroy(self, instance):
        if instance.units.exists():
            raise ValidationError({'detail': 'El tipo tiene unidades; no se puede eliminar.'})
        instance.delete()


class UnitViewSet(InventoryViewSet):
    queryset = Unit.objects.select_related('building__project', 'unit_type')
    serializer_class = UnitSerializer
    filterset_fields = ['building', 'building__project', 'unit_type', 'status', 'floor']
