"""Filtros de la API de préstamos (django-filter)."""
from django.core.validators import RegexValidator
from django.db.models import Q, Value
from django.db.models.functions import Replace
from django_filters import rest_framework as df

from .models import LoanPayment

MES = RegexValidator(r'^\d{4}-(0[1-9]|1[0-2])$', 'Usa el formato AAAA-MM.')


def parse_mes(valor):
    """'2026-12' → (2026, 12). Quien llama ya validó el formato con `MES`."""
    anio, mes = valor.split('-')
    return int(anio), int(mes)


class LoanPaymentFilter(df.FilterSet):
    """Lista de pagos: fechas por `payment_date`, mes, quién cobró y búsqueda por cliente.

    `search` busca en recibo, referencia, número de préstamo, nombre, apellido y cédula del
    cliente; la cédula se compara también sin guiones ni espacios (como `LoanViewSet`), así
    `00212345679` encuentra a `002-1234567-9`.
    """

    date_from = df.DateFilter(field_name='payment_date', lookup_expr='gte')
    date_to = df.DateFilter(field_name='payment_date', lookup_expr='lte')
    month = df.CharFilter(method='filtrar_mes', validators=[MES])
    created_by = df.NumberFilter(field_name='created_by')
    search = df.CharFilter(method='buscar')

    class Meta:
        model = LoanPayment
        fields = ['status', 'payment_method', 'loan', 'loan__customer']

    def filtrar_mes(self, queryset, name, value):
        if not value:
            return queryset
        anio, mes = parse_mes(value)
        return queryset.filter(payment_date__year=anio, payment_date__month=mes)

    def buscar(self, queryset, name, value):
        texto = (value or '').strip()
        if not texto:
            return queryset
        condicion = (
            Q(payment_number__icontains=texto)
            | Q(reference_number__icontains=texto)
            | Q(loan__loan_number__icontains=texto)
            | Q(loan__customer__first_name__icontains=texto)
            | Q(loan__customer__last_name__icontains=texto)
            | Q(loan__customer__id_number__icontains=texto)
        )
        digitos = ''.join(ch for ch in texto if ch.isalnum())
        if digitos:
            queryset = queryset.annotate(
                _cedula_normalizada=Replace(
                    Replace(Replace('loan__customer__id_number', Value('-'), Value('')), Value(' '), Value('')),
                    Value('_'), Value(''),
                )
            )
            condicion |= Q(_cedula_normalizada__icontains=digitos)
        return queryset.filter(condicion)
