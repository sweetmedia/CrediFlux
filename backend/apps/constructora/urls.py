"""URLs del módulo Constructora."""
from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import (
    ExchangeRateTodayView,
    ExchangeRateView,
    BuildingViewSet,
    PlanPreviewView,
    ProjectViewSet,
    SalePaymentViewSet,
    SaleViewSet,
    UnitTypeViewSet,
    UnitViewSet,
)

router = DefaultRouter()
router.register(r'projects', ProjectViewSet, basename='project')
router.register(r'buildings', BuildingViewSet, basename='building')
router.register(r'unit-types', UnitTypeViewSet, basename='unit-type')
router.register(r'units', UnitViewSet, basename='unit')
router.register(r'sales', SaleViewSet, basename='sale')
router.register(r'payments', SalePaymentViewSet, basename='sale-payment')

app_name = 'constructora'

urlpatterns = [
    path('exchange-rates/today/', ExchangeRateTodayView.as_view(), name='exchange-rate-today'),
    path('exchange-rates/', ExchangeRateView.as_view(), name='exchange-rates'),
    path('plan-preview/', PlanPreviewView.as_view(), name='plan-preview'),
    path('', include(router.urls)),
]
