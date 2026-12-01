"""Serializers del inventario de la constructora."""
from decimal import Decimal

from django.db import connection
from django.db.models import Max
from rest_framework import serializers

from apps.core.media import SignedFilesModelSerializer, signed_media_url

from .models import Building, Project, Unit, UnitType


class MoneyAmountField(serializers.DecimalField):
    """DecimalField que serializa un Money de djmoney como su monto."""

    def to_representation(self, value):
        return super().to_representation(getattr(value, "amount", value))


def _positivo(value):
    if value is not None and value <= 0:
        raise serializers.ValidationError("Debe ser mayor que 0.")
    return value


def _no_negativo(value):
    if value is not None and value < 0:
        raise serializers.ValidationError("No puede ser negativo.")
    return value


def _proyecto_inmutable(serializer, attrs):
    instance = serializer.instance
    if instance is not None and "project" in attrs and attrs["project"].pk != instance.project_id:
        raise serializers.ValidationError({"project": "No se puede cambiar el proyecto."})


class ProjectSerializer(SignedFilesModelSerializer):
    code = serializers.CharField(max_length=10)

    class Meta:
        model = Project
        fields = [
            'id', 'name', 'code', 'location', 'photo', 'currency', 'status', 'delivery_date',
            'default_initial_pct', 'default_reservation', 'default_signing', 'default_installments',
            'base_price', 'price_per_floor', 'min_installment', 'notify_buyer',
            'created_at', 'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def validate_code(self, value):
        value = value.strip().upper()
        existentes = Project.objects.filter(code=value)
        if self.instance is not None:
            existentes = existentes.exclude(pk=self.instance.pk)
        if existentes.exists():
            raise serializers.ValidationError('Ya existe un proyecto con ese código.')
        return value

    def validate_default_initial_pct(self, value):
        if not Decimal('0') < value <= Decimal('100'):
            raise serializers.ValidationError('El porcentaje de inicial debe ser mayor que 0 y no pasar de 100.')
        return value

    def validate_base_price(self, value):
        return _positivo(value)

    def validate_price_per_floor(self, value):
        return _no_negativo(value)

    def validate_default_reservation(self, value):
        return _no_negativo(value)

    def validate_default_signing(self, value):
        return _no_negativo(value)

    def validate_min_installment(self, value):
        return _no_negativo(value)

    def validate_default_installments(self, value):
        if value < 1:
            raise serializers.ValidationError('Debe haber al menos una cuota.')
        return value

    def validate_currency(self, value):
        # La moneda de las ventas es la del proyecto: no cambia con unidades ya cargadas.
        cambia = self.instance is not None and value != self.instance.currency
        if cambia and Unit.objects.filter(building__project=self.instance).exists():
            raise serializers.ValidationError(
                'No se puede cambiar la moneda de un proyecto con unidades.'
            )
        return value


class BuildingSerializer(serializers.ModelSerializer):
    class Meta:
        model = Building
        fields = ['id', 'project', 'name', 'floors', 'created_at', 'updated_at']
        read_only_fields = ['id', 'created_at', 'updated_at']

    def validate_floors(self, value):
        if value < 1:
            raise serializers.ValidationError("Debe tener al menos un piso.")
        if self.instance is not None:
            maximo = self.instance.units.aggregate(m=Max("floor"))["m"]
            if maximo is not None and value < maximo:
                raise serializers.ValidationError(f"El edificio tiene unidades hasta el piso {maximo}.")
        return value

    def validate(self, attrs):
        _proyecto_inmutable(self, attrs)
        return attrs


class UnitTypeSerializer(SignedFilesModelSerializer):
    class Meta:
        model = UnitType
        fields = [
            'id', 'project', 'name', 'area_m2', 'bedrooms', 'bathrooms',
            'floor_plan', 'thumbnail', 'created_at', 'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def validate_area_m2(self, value):
        return _positivo(value)

    def validate(self, attrs):
        _proyecto_inmutable(self, attrs)
        return attrs


class UnitSerializer(SignedFilesModelSerializer):
    list_price = MoneyAmountField(max_digits=14, decimal_places=2, required=False)
    currency = serializers.CharField(source='building.project.currency', read_only=True)
    project = serializers.UUIDField(source='building.project_id', read_only=True)
    building_name = serializers.CharField(source='building.name', read_only=True)
    unit_type_name = serializers.CharField(source='unit_type.name', read_only=True)
    effective_floor_plan = serializers.SerializerMethodField()

    class Meta:
        model = Unit
        fields = [
            'id', 'project', 'building', 'building_name', 'floor', 'number', 'unit_type',
            'unit_type_name', 'area_m2', 'list_price', 'currency', 'photo', 'floor_plan',
            'effective_floor_plan', 'status', 'created_at', 'updated_at',
        ]
        # El estado lo mueven las ventas, nunca la API de inventario.
        read_only_fields = ['id', 'status', 'created_at', 'updated_at']
        validators = []  # la unicidad (edificio, número) se valida abajo, con mensaje en español

    def validate_area_m2(self, value):
        return _positivo(value)

    def validate_list_price(self, value):
        return _positivo(value)

    def get_effective_floor_plan(self, obj):
        plano = obj.effective_floor_plan
        if not plano:
            return None
        url = signed_media_url(plano.name, connection.schema_name)
        request = self.context.get('request')
        return request.build_absolute_uri(url) if request is not None else url

    def validate(self, attrs):
        instance = self.instance
        building = attrs.get('building', getattr(instance, 'building', None))
        number = attrs.get('number', getattr(instance, 'number', None))
        floor = attrs.get('floor', getattr(instance, 'floor', None))
        unit_type = attrs.get('unit_type', getattr(instance, 'unit_type', None))

        if building is not None and number is not None:
            repetidas = Unit.objects.filter(building=building, number=number)
            if instance is not None:
                repetidas = repetidas.exclude(pk=instance.pk)
            if repetidas.exists():
                raise serializers.ValidationError(
                    {'number': 'Ya existe una unidad con ese número en el edificio.'}
                )
        if building is not None and floor is not None and floor > building.floors:
            raise serializers.ValidationError(
                {'floor': f'El edificio sólo tiene {building.floors} pisos.'}
            )
        if building is not None and unit_type is not None and unit_type.project_id != building.project_id:
            raise serializers.ValidationError(
                {'unit_type': 'El tipo de unidad pertenece a otro proyecto.'}
            )
        if instance is None and attrs.get('list_price') is None:
            precio = building.project.price_for_floor(floor)
            if precio is None:
                raise serializers.ValidationError(
                    {'list_price': 'Indique el precio o configure el precio base del proyecto.'}
                )
            attrs['list_price'] = precio
        return attrs
