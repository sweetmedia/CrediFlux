"""Rutas de la API pública de Constructora (montadas en `api/public/v1/` del host del tenant)."""
from django.urls import path

from .public import PublicProjectListView, PublicProjectUnitsView

urlpatterns = [
    path('projects/', PublicProjectListView.as_view(), name='constructora-public-projects'),
    path('projects/<str:code>/units/', PublicProjectUnitsView.as_view(), name='constructora-public-units'),
]
