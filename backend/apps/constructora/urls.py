"""URLs del módulo Constructora."""
from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import (
    BuildingViewSet,
    PlanPreviewView,
    ProjectViewSet,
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

app_name = 'constructora'

urlpatterns = [
    path('plan-preview/', PlanPreviewView.as_view(), name='plan-preview'),
    path('', include(router.urls)),
]
