"""GET /api/tenants/settings/summary/: resumen vivo del índice de configuración."""
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.admin_mixins import is_platform_admin
from apps.users.authz import ViewPermissionRequired

from .services.settings_summary import settings_summary


class TenantSettingsSummaryView(APIView):
    permission_classes = [IsAuthenticated, ViewPermissionRequired]
    permission_codes = {'GET': 'settings.view'}

    def get(self, request):
        user = request.user
        tenant = user.tenant if user.tenant_id is not None else (
            getattr(request, 'tenant', None) if is_platform_admin(user) else None
        )
        if tenant is None:
            return Response({'error': 'You do not belong to any tenant.'}, status=403)
        return Response(settings_summary(tenant, user))
