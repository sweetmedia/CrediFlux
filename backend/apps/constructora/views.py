"""Vistas del módulo Constructora."""
from rest_framework import viewsets
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.core.permissions import ModuleEnabled
from apps.users.authz import ViewPermissionRequired


class ProjectViewSet(viewsets.ViewSet):
    """Proyectos de la constructora (el modelo llega en una tarea posterior)."""

    permission_classes = [IsAuthenticated, ModuleEnabled.de('constructora'), ViewPermissionRequired]
    permission_codes = {
        'list': 'constructora.projects.view',
    }

    def list(self, request):
        return Response([])
