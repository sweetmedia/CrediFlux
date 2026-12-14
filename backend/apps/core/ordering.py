"""Orden de la API con desempate por pk: paginar por una columna con valores repetidos
(estado, tipo…) no repite ni salta filas entre páginas."""
from rest_framework.filters import OrderingFilter


class StableOrderingFilter(OrderingFilter):
    """`OrderingFilter` que siempre termina en `pk`, en la dirección de la última columna."""

    def get_ordering(self, request, queryset, view):
        ordering = super().get_ordering(request, queryset, view)
        if not ordering:
            return ordering
        ordering = list(ordering)
        if any(field.lstrip('-') in ('pk', 'id') for field in ordering):
            return ordering
        ordering.append('-pk' if ordering[-1].startswith('-') else 'pk')
        return ordering
