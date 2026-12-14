"""URLs del módulo Constructora."""
from django.urls import include, path
from rest_framework.permissions import IsAuthenticated
from rest_framework.routers import APIRootView, DefaultRouter

from apps.core.permissions import ModuleEnabled

from .views import (
    ConstructoraRulesView,
    ConstructoraSettingsView,
    ExchangeRateTodayView,
    ExchangeRateView,
    BuildingViewSet,
    CommissionViewSet,
    LeadViewSet,
    CommissionReceiptPdfView,
    PaymentReceiptPdfView,
    PlanPreviewView,
    ProjectViewSet,
    HoldImpactView,
    PromisePreviewView,
    RotatePublicKeyView,
    SaleBalancePdfView,
    SaleDraftViewSet,
    SalePaymentViewSet,
    SalePromisePdfView,
    SaleStatementPdfView,
    SaleViewSet,
    SellerCandidatesView,
    SellerDetailView,
    SellerPhotoView,
    SellerListView,
    UnitTypeViewSet,
    UnitViewSet,
)

class ConstructoraRootView(APIRootView):
    """Raíz de la API: también 404 con el módulo apagado."""

    permission_classes = [IsAuthenticated, ModuleEnabled.de('constructora')]


class ConstructoraRouter(DefaultRouter):
    APIRootView = ConstructoraRootView


router = ConstructoraRouter()
router.register(r'projects', ProjectViewSet, basename='project')
router.register(r'buildings', BuildingViewSet, basename='building')
router.register(r'unit-types', UnitTypeViewSet, basename='unit-type')
router.register(r'units', UnitViewSet, basename='unit')
router.register(r'sales', SaleViewSet, basename='sale')
router.register(r'sale-drafts', SaleDraftViewSet, basename='sale-draft')
router.register(r'payments', SalePaymentViewSet, basename='sale-payment')
router.register(r'leads', LeadViewSet, basename='lead')
router.register(r'commissions', CommissionViewSet, basename='commission')

app_name = 'constructora'

urlpatterns = [
    path('exchange-rates/today/', ExchangeRateTodayView.as_view(), name='exchange-rate-today'),
    path('exchange-rates/', ExchangeRateView.as_view(), name='exchange-rates'),
    path('plan-preview/', PlanPreviewView.as_view(), name='plan-preview'),
    path('sellers/', SellerListView.as_view(), name='sellers'),
    path('sellers/candidates/', SellerCandidatesView.as_view(), name='seller-candidates'),
    path('sellers/<uuid:pk>/', SellerDetailView.as_view(), name='seller-detail'),
    path('sellers/<uuid:pk>/photo/', SellerPhotoView.as_view(), name='seller-photo'),
    path('settings/', ConstructoraSettingsView.as_view(), name='settings'),
    path('settings/rules/', ConstructoraRulesView.as_view(), name='settings-rules'),
    path('settings/promise-preview/', PromisePreviewView.as_view(), name='settings-promise-preview'),
    path('settings/hold-impact/', HoldImpactView.as_view(), name='settings-hold-impact'),
    path('settings/rotate-key/', RotatePublicKeyView.as_view(), name='settings-rotate-key'),
    # Impresos: rutas literales antes del router (su `sales/<pk>/…` no las alcanza).
    path('sales/<uuid:pk>/balance.pdf', SaleBalancePdfView.as_view(), name='sale-balance-pdf'),
    path('sales/<uuid:pk>/statement.pdf', SaleStatementPdfView.as_view(), name='sale-statement-pdf'),
    path('sales/<uuid:pk>/promise.pdf', SalePromisePdfView.as_view(), name='sale-promise-pdf'),
    path('payments/<uuid:pk>/receipt.pdf', PaymentReceiptPdfView.as_view(), name='payment-receipt-pdf'),
    path('commissions/<uuid:pk>/receipt.pdf', CommissionReceiptPdfView.as_view(), name='commission-receipt-pdf'),
    path('', include(router.urls)),
]
