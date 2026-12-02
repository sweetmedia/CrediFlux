from django.contrib import admin

from apps.core.admin_mixins import TenantHistoryMixin, TenantUserFKMixin

from .models import Building, Commission, Lead, Project, SaleNotification, Unit, UnitType


@admin.register(Project)
class ProjectAdmin(TenantHistoryMixin, TenantUserFKMixin, admin.ModelAdmin):
    list_display = ['name', 'code', 'currency', 'status', 'delivery_date']
    list_filter = ['status', 'currency']
    search_fields = ['name', 'code']


@admin.register(Building)
class BuildingAdmin(TenantHistoryMixin, TenantUserFKMixin, admin.ModelAdmin):
    list_display = ['name', 'project', 'floors']
    list_filter = ['project']


@admin.register(UnitType)
class UnitTypeAdmin(TenantHistoryMixin, TenantUserFKMixin, admin.ModelAdmin):
    list_display = ['name', 'project', 'area_m2', 'bedrooms', 'bathrooms']
    list_filter = ['project']


@admin.register(Unit)
class UnitAdmin(TenantHistoryMixin, TenantUserFKMixin, admin.ModelAdmin):
    list_display = ['number', 'building', 'floor', 'unit_type', 'list_price', 'status']
    list_filter = ['status', 'building__project']
    search_fields = ['number']


@admin.register(Lead)
class LeadAdmin(TenantHistoryMixin, TenantUserFKMixin, admin.ModelAdmin):
    list_display = ['name', 'project', 'unit', 'status', 'source', 'assigned_to', 'created_at']
    list_filter = ['status', 'source', 'project']
    search_fields = ['name', 'phone', 'email']
    list_select_related = ['project', 'unit__building', 'assigned_to']
    readonly_fields = ['origin', 'sale', 'contacted_at']


@admin.register(Commission)
class CommissionAdmin(TenantHistoryMixin, TenantUserFKMixin, admin.ModelAdmin):
    """Sólo lectura: los cambios pasan por la API (auditoría, candados y salida de caja o banco)."""

    list_display = ['sale', 'seller', 'kind', 'value', 'amount', 'earned_on', 'status', 'paid_at']
    list_filter = ['status', 'earned_on', 'paid_destination']
    list_select_related = ['sale', 'seller']
    search_fields = ['sale__number']

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(SaleNotification)
class SaleNotificationAdmin(TenantHistoryMixin, TenantUserFKMixin, admin.ModelAdmin):
    """Sólo lectura: los avisos los crea el sistema al registrar pagos o enviar el balance."""

    list_display = ['sale', 'payment', 'kind', 'channel', 'status', 'to', 'created_at']
    list_filter = ['kind', 'channel', 'status']
    list_select_related = ['sale', 'payment']
    search_fields = ['sale__number', 'payment__number']

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
