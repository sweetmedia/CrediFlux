"""Serializers del inventario y las ventas de la constructora."""
import os
import re
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.exceptions import ObjectDoesNotExist
from django.db import connection
from django.db.models import Max
from django.utils import timezone
from rest_framework import serializers

from apps.core.media import SignedFilesModelSerializer, signed_media_url
from apps.loans.models import Customer
from apps.users.authz import has_perm

from apps.cashbox.models import BankAccount

from .models import (
    Building,
    Commission,
    ConstructoraSettings,
    ExchangeRate,
    Lead,
    PaymentAllocation,
    PlanItem,
    PlanRevision,
    Project,
    ProjectPhoto,
    Sale,
    SaleDraft,
    SaleNotification,
    SalePayment,
    SellerProfile,
    Unit,
    UnitType,
)
from .holds import configured_hold_days, hold_expires_on, is_hold_expired
from .drafts import DraftError, validate_data as validate_draft_data
from .plan import PlanError, PlanLine, _add_months, build_plan, validate_delivery, validate_plan
from .sales import CO_BUYER_SAME, MIN_DATE, MIN_DATE_MESSAGE, arrears_from_plan, initial_for
from .settings_api import normalize_origins
from .validators import validate_upload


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


# Campos del proyecto que sólo cambia quien tiene `constructora.settings` (ver ProjectViewSet).
PROJECT_SETTINGS_FIELDS = (
    'publish_price', 'notify_channel', 'commission_enabled', 'commission_type', 'commission_value',
    'commission_earned_on', 'notify_buyer',
)


class ProjectPhotoSerializer(serializers.ModelSerializer):
    """Foto de la galería: `{id, url, caption, order}` con la URL firmada (absoluta si hay `request`)."""

    url = serializers.SerializerMethodField()

    class Meta:
        model = ProjectPhoto
        fields = ['id', 'url', 'caption', 'order']
        read_only_fields = ['id', 'url', 'order']

    def get_url(self, obj):
        url = signed_media_url(obj.image.name, connection.schema_name)
        request = self.context.get('request')
        return request.build_absolute_uri(url) if request is not None else url


class ProjectPhotoUploadSerializer(serializers.Serializer):
    image = serializers.ImageField(error_messages={'invalid_image': 'El archivo no es una imagen válida.'})
    caption = serializers.CharField(max_length=120, allow_blank=True, required=False)

    def validate_image(self, value):
        validate_upload(value, kind='foto')
        return value


class ProjectSerializer(SignedFilesModelSerializer):
    code = serializers.CharField(max_length=10)
    photos = serializers.SerializerMethodField()
    # Con `default`, un multipart sin el campo no lo vuelve False (semántica de checkbox HTML de DRF).
    publish_price = serializers.BooleanField(default=True)
    commission_enabled = serializers.BooleanField(default=False)
    notify_buyer = serializers.BooleanField(default=True)

    class Meta:
        model = Project
        fields = [
            'id', 'name', 'code', 'location', 'photo', 'currency', 'status', 'delivery_date',
            'default_initial_pct', 'default_reservation', 'default_signing', 'default_installments',
            'base_price', 'price_per_floor', 'min_installment',
            *PROJECT_SETTINGS_FIELDS,
            'photos', 'created_at', 'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def get_photos(self, obj):
        # La galería va precargada en las vistas (`prefetch_related('photos')`): sin consulta por fila.
        return ProjectPhotoSerializer(obj.photos.all(), many=True, context=self.context).data

    def validate(self, attrs):
        if self.instance is not None:
            # En un update (PUT o PATCH) la configuración que no viene en el cuerpo no se toca: sin
            # esto, un PUT aplicaría los `default` (publish_price=True, commission_enabled=False,
            # notify_buyer=True) o el False de un checkbox HTML ausente, y un gerente la cambiaría
            # sin pasar por el 403.
            for campo in PROJECT_SETTINGS_FIELDS:
                if campo not in self.initial_data:
                    attrs.pop(campo, None)

        # Lo que no viene se toma de lo guardado: la regla mira el resultado final.
        def final(campo):
            if campo in attrs:
                return attrs[campo]
            return getattr(self.instance, campo) if self.instance is not None else Project._meta.get_field(campo).get_default()

        tipo, valor = final('commission_type'), final('commission_value')
        errores = {}
        if valor is not None and valor <= 0:
            errores['commission_value'] = 'El valor de la comisión debe ser mayor que 0.'
        elif valor is not None and tipo == Project.CommissionType.PORCENTAJE and valor > Decimal('100'):
            errores['commission_value'] = 'El porcentaje de comisión no puede pasar de 100.'
        if final('commission_enabled'):
            if not tipo:
                errores['commission_type'] = 'Indica el tipo de comisión.'
            if valor is None:
                errores.setdefault('commission_value', 'Indica el valor de la comisión.')
            if not final('commission_earned_on'):
                errores['commission_earned_on'] = 'Indica cuándo se gana la comisión.'
        if errores:
            raise serializers.ValidationError(errores)
        return attrs

    def validate_photo(self, value):
        validate_upload(value, kind='foto')
        return value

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

    def validate_floor_plan(self, value):
        validate_upload(value, kind='plano')
        return value

    def validate_thumbnail(self, value):
        validate_upload(value, kind='foto')
        return value

    def validate(self, attrs):
        _proyecto_inmutable(self, attrs)
        return attrs


class BulkUnitPositionSerializer(serializers.Serializer):
    suffix = serializers.RegexField(
        r'^[0-9]{2}\Z', error_messages={'invalid': 'El sufijo debe tener exactamente dos dígitos (01, 02…).'},
    )
    unit_type = serializers.PrimaryKeyRelatedField(queryset=UnitType.objects.all())


class BulkUnitsSerializer(serializers.Serializer):
    """Cuerpo de `buildings/{id}/units/bulk/`: posiciones por piso y, opcional, los pisos a crear."""

    positions = BulkUnitPositionSerializer(many=True, allow_empty=False)
    floors = serializers.ListField(child=serializers.IntegerField(min_value=1), required=False, allow_empty=False)


class HoldFieldsMixin:
    """`hold_expires_on` y `hold_expired` de la separación, con `hold_days` leído una vez por serializador."""

    def _hold_days(self):
        if not hasattr(self, '_hold_days_cache'):
            self._hold_days_cache = configured_hold_days()
        return self._hold_days_cache

    def _hold_sale(self, obj):
        raise NotImplementedError

    def get_hold_expires_on(self, obj):
        sale = self._hold_sale(obj)
        expires = hold_expires_on(sale, self._hold_days()) if sale is not None else None
        return expires.isoformat() if expires else None

    def get_hold_expired(self, obj):
        sale = self._hold_sale(obj)
        return sale is not None and is_hold_expired(sale, self._hold_days())


class UnitSerializer(HoldFieldsMixin, SignedFilesModelSerializer):
    hold_expires_on = serializers.SerializerMethodField()
    hold_expired = serializers.SerializerMethodField()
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
            'effective_floor_plan', 'status', 'hold_expires_on', 'hold_expired', 'created_at', 'updated_at',
        ]
        # El estado lo mueven las ventas, nunca la API de inventario.
        read_only_fields = ['id', 'status', 'created_at', 'updated_at']
        validators = []  # la unicidad (edificio, número) se valida abajo, con mensaje en español

    def validate_area_m2(self, value):
        return _positivo(value)

    def validate_list_price(self, value):
        return _positivo(value)

    def validate_photo(self, value):
        validate_upload(value, kind='foto')
        return value

    def validate_floor_plan(self, value):
        validate_upload(value, kind='plano')
        return value

    def _hold_sale(self, obj):
        # Las vistas precargan la separación viva en `open_holds`; sin eso, una consulta sólo si está bloqueada.
        if hasattr(obj, 'open_holds'):
            return obj.open_holds[0] if obj.open_holds else None
        if obj.status != Unit.Status.BLOQUEADA:
            return None
        return Sale.objects.filter(unit_id=obj.pk, status=Sale.Status.SEPARADA).first()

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
        if instance is not None and instance.sales.exists():
            # La venta se pactó sobre esta unidad: no se mueve de edificio ni cambia de tipo.
            for campo, actual, texto in (
                ('building', instance.building_id, 'de edificio'),
                ('unit_type', instance.unit_type_id, 'de tipo'),
            ):
                nuevo = attrs.get(campo)
                if nuevo is not None and nuevo.pk != actual:
                    raise serializers.ValidationError(
                        {campo: f'La unidad tiene ventas registradas; no se puede cambiar {texto}.'}
                    )
        if instance is None and attrs.get('list_price') is None:
            precio = building.project.price_for_floor(floor)
            if precio is None:
                raise serializers.ValidationError(
                    {'list_price': 'Indique el precio o configure el precio base del proyecto.'}
                )
            attrs['list_price'] = precio
        return attrs


# ---------------------------------------------------------------------------
# Ventas
# ---------------------------------------------------------------------------


class PlanExtraSerializer(serializers.Serializer):
    due_date = serializers.DateField()
    amount = serializers.DecimalField(max_digits=14, decimal_places=2)


class PlanLineSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=PlanItem.Kind.choices)
    order = serializers.IntegerField(min_value=1)
    due_date = serializers.DateField()
    amount = serializers.DecimalField(max_digits=14, decimal_places=2)


class PlanParamsSerializer(serializers.Serializer):
    """Parámetros del plan de una venta, o la lista de líneas ya editada.

    Lo omitido toma el valor de la unidad (precio de lista) o de su proyecto (% de inicial,
    separación, firma, cuotas, entrega). Fechas por defecto: separación hoy, firma el mismo día
    y primera cuota un mes después. Con `lines` se usa ese plan tal cual, validado contra el
    inicial; si no, se genera con `build_plan`.
    """

    unit = serializers.PrimaryKeyRelatedField(queryset=Unit.objects.select_related('building__project'))
    agreed_price = serializers.DecimalField(max_digits=14, decimal_places=2, required=False)
    initial_pct = serializers.DecimalField(max_digits=5, decimal_places=2, required=False)
    reservation = serializers.DecimalField(max_digits=14, decimal_places=2, required=False)
    signing = serializers.DecimalField(max_digits=14, decimal_places=2, required=False)
    extras = PlanExtraSerializer(many=True, required=False)
    installments = serializers.IntegerField(min_value=0, required=False)
    reservation_date = serializers.DateField(required=False)
    signing_date = serializers.DateField(required=False)
    first_due = serializers.DateField(required=False)
    delivery_date = serializers.DateField(required=False, allow_null=True)
    lines = PlanLineSerializer(many=True, required=False)

    def validate_agreed_price(self, value):
        return _positivo(value)

    def validate_initial_pct(self, value):
        if not Decimal('0') < value <= Decimal('100'):
            raise serializers.ValidationError('El porcentaje de inicial debe ser mayor que 0 y no pasar de 100.')
        return value

    def validate_reservation_date(self, value):
        if value < MIN_DATE:
            raise serializers.ValidationError(MIN_DATE_MESSAGE)
        return value

    def validate(self, attrs):
        unit = attrs['unit']
        project = unit.building.project
        price = attrs.setdefault('agreed_price', unit.list_price.amount)
        pct = attrs.setdefault('initial_pct', project.default_initial_pct)
        reservation_date = attrs.setdefault('reservation_date', timezone.localdate())
        attrs['currency'] = project.currency
        try:
            if 'lines' in attrs:
                lines = [PlanLine(**line) for line in attrs['lines']]
                initial = initial_for(price, pct)
                validate_plan(lines, initial)
                validate_delivery(lines, price, initial)
            else:
                lines = build_plan(
                    price=price,
                    initial_pct=pct,
                    reservation=attrs.get('reservation', project.default_reservation),
                    signing=attrs.get('signing', project.default_signing),
                    extras=[(e['due_date'], e['amount']) for e in attrs.get('extras', [])],
                    installments=attrs.get('installments', project.default_installments),
                    first_due=attrs.get('first_due') or _add_months(reservation_date, 1),
                    reservation_date=reservation_date,
                    signing_date=attrs.get('signing_date') or reservation_date,
                    delivery_date=attrs.get('delivery_date', project.delivery_date),
                )
        except PlanError as exc:
            raise serializers.ValidationError({'plan': [str(exc)]}) from exc
        attrs['plan_lines'] = lines
        return attrs


class SaleCreateSerializer(PlanParamsSerializer):
    customer = serializers.PrimaryKeyRelatedField(queryset=Customer.objects.all())
    seller = serializers.PrimaryKeyRelatedField(
        queryset=SellerProfile.objects.select_related('user'), required=False,
    )
    # Prospecto que se convierte con esta venta (Q10); el estado y el proyecto se validan en
    # `convert_lead`, dentro de la transacción de la venta.
    lead = serializers.PrimaryKeyRelatedField(queryset=Lead.objects.all(), required=False, allow_null=True)
    # Segundo comprador (opcional) y borrador del asistente que esta venta reemplaza (se borra al crearla).
    co_buyer = serializers.PrimaryKeyRelatedField(queryset=Customer.objects.all(), required=False, allow_null=True)
    draft = serializers.PrimaryKeyRelatedField(queryset=SaleDraft.objects.all(), required=False, allow_null=True)

    def validate_draft(self, value):
        request = self.context.get('request')
        if value is not None and (request is None or value.owner_id != request.user.pk):
            raise serializers.ValidationError('El borrador no existe.')
        return value

    def validate(self, attrs):
        attrs = super().validate(attrs)
        co_buyer = attrs.get('co_buyer')
        if co_buyer is not None and co_buyer.pk == attrs['customer'].pk:
            raise serializers.ValidationError({'co_buyer': [CO_BUYER_SAME]})
        return attrs

    def validate_seller(self, value):
        tenant = getattr(self.context.get('request'), 'tenant', None)
        ajeno = value.user_id is not None and value.user.tenant_id != tenant.pk if tenant is not None else True
        if ajeno or not value.active:
            raise serializers.ValidationError('El vendedor no está activo.')
        return value


class PlanPreviewLineSerializer(serializers.Serializer):
    kind = serializers.CharField()
    order = serializers.IntegerField()
    due_date = serializers.DateField()
    amount = serializers.DecimalField(max_digits=14, decimal_places=2)


class PlanItemSerializer(serializers.ModelSerializer):
    amount = MoneyAmountField(max_digits=14, decimal_places=2)
    paid_amount = MoneyAmountField(max_digits=14, decimal_places=2)
    pending = MoneyAmountField(max_digits=14, decimal_places=2)

    class Meta:
        model = PlanItem
        fields = ['id', 'kind', 'order', 'due_date', 'amount', 'paid_amount', 'pending', 'status']
        read_only_fields = fields




class SaleSerializer(HoldFieldsMixin, serializers.ModelSerializer):
    seller_kind = serializers.CharField(source='seller.kind', read_only=True)
    hold_expires_on = serializers.SerializerMethodField()
    hold_expired = serializers.SerializerMethodField()
    agreed_price = MoneyAmountField(max_digits=14, decimal_places=2)
    initial_amount = MoneyAmountField(max_digits=14, decimal_places=2)
    delivery_balance = MoneyAmountField(max_digits=14, decimal_places=2)
    customer_name = serializers.CharField(source='customer.get_full_name', read_only=True)
    seller_name = serializers.CharField(source='seller.display_name', read_only=True)
    unit_number = serializers.CharField(source='unit.number', read_only=True)
    building_name = serializers.CharField(source='unit.building.name', read_only=True)
    project = serializers.UUIDField(source='unit.building.project_id', read_only=True)
    project_code = serializers.CharField(source='unit.building.project.code', read_only=True)
    project_name = serializers.CharField(source='unit.building.project.name', read_only=True)
    paid_total = serializers.SerializerMethodField()
    pending_total = serializers.SerializerMethodField()
    overdue_amount = serializers.SerializerMethodField()
    overdue_count = serializers.SerializerMethodField()
    next_due_date = serializers.SerializerMethodField()
    co_buyer_detail = serializers.SerializerMethodField()

    class Meta:
        model = Sale
        fields = [
            'id', 'number', 'customer', 'customer_name', 'co_buyer', 'co_buyer_detail', 'promise_signed_on', 'unit', 'unit_number', 'building_name',
            'project', 'project_code', 'project_name', 'seller', 'seller_name', 'seller_kind', 'reservation_date', 'agreed_price',
            'initial_pct', 'initial_amount', 'delivery_balance', 'currency', 'status',
            'paid_total', 'pending_total', 'overdue_amount', 'overdue_count', 'next_due_date',
            'hold_expires_on', 'hold_expired',
            'cancel_reason', 'cancelled_at', 'cancelled_by', 'created_at', 'updated_at',
        ]
        read_only_fields = fields

    def _hold_sale(self, obj):
        return obj

    def get_co_buyer_detail(self, obj):
        co_buyer = obj.co_buyer
        if co_buyer is None:
            return None
        return {
            'id': str(co_buyer.pk),
            'name': co_buyer.get_full_name(),
            'id_type': co_buyer.id_type,
            'id_number': co_buyer.id_number,
            'phone': str(co_buyer.phone) if co_buyer.phone else '',
            'email': co_buyer.email or '',
        }

    def _total(self, obj, name):
        # El listado anota los totales (una consulta); el detalle los calcula del plan.
        value = getattr(obj, f'{name}_annotated', None)
        if value is None:
            value = getattr(obj, name)
        return f'{Decimal(value):.2f}'

    def get_paid_total(self, obj):
        return self._total(obj, 'paid_total')

    def get_pending_total(self, obj):
        return self._total(obj, 'pending_total')

    def _arrears(self, obj):
        # El listado anota el atraso (una consulta); el detalle lo calcula del plan precargado.
        if hasattr(obj, 'overdue_count_annotated'):
            return obj.overdue_amount_annotated, obj.overdue_count_annotated, obj.next_due_date_annotated
        return arrears_from_plan(obj)

    def get_overdue_amount(self, obj):
        return f'{Decimal(self._arrears(obj)[0]):.2f}'

    def get_overdue_count(self, obj):
        return self._arrears(obj)[1]

    def get_next_due_date(self, obj):
        fecha = self._arrears(obj)[2]
        return fecha.isoformat() if fecha else None


class PaymentAllocationSerializer(serializers.ModelSerializer):
    item_kind = serializers.CharField(source='item.kind', read_only=True)
    item_order = serializers.IntegerField(source='item.order', read_only=True)
    amount = MoneyAmountField(max_digits=14, decimal_places=2, read_only=True)

    class Meta:
        model = PaymentAllocation
        fields = ['position', 'item', 'item_kind', 'item_order', 'amount']
        read_only_fields = fields


class SalePaymentSerializer(serializers.ModelSerializer):
    amount = MoneyAmountField(max_digits=14, decimal_places=2, read_only=True)
    currency = serializers.CharField(source='amount_currency', read_only=True)
    converted_amount = MoneyAmountField(max_digits=14, decimal_places=2, read_only=True)
    converted_currency = serializers.CharField(source='converted_amount_currency', read_only=True)
    allocations = PaymentAllocationSerializer(many=True, read_only=True)
    has_voucher = serializers.SerializerMethodField()
    voucher_name = serializers.SerializerMethodField()

    def get_has_voucher(self, obj) -> bool:
        return bool(obj.voucher)

    def get_voucher_name(self, obj):
        # Sólo el nombre: el archivo se baja por `payments/{id}/voucher/`, nunca por la URL del medio.
        return os.path.basename(obj.voucher.name) if obj.voucher else None

    class Meta:
        model = SalePayment
        fields = [
            'id', 'number', 'sale', 'date', 'amount', 'currency', 'rate', 'rate_source', 'rate_edited',
            'rate_original', 'converted_amount', 'converted_currency', 'method', 'reference',
            'destination', 'bank_account', 'deposit_confirmed', 'deposit_confirmed_by',
            'deposit_confirmed_at', 'status', 'voided_at', 'void_reason', 'allocations',
            'created_by', 'created_at', 'has_voucher', 'voucher_name',
        ]
        read_only_fields = fields


class SalePaymentCreateSerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=14, decimal_places=2)
    currency = serializers.ChoiceField(choices=['USD', 'DOP'])
    date = serializers.DateField(required=False)
    method = serializers.ChoiceField(choices=SalePayment.Method.choices)
    destination = serializers.ChoiceField(choices=SalePayment.Destination.choices)
    bank_account = serializers.PrimaryKeyRelatedField(
        queryset=BankAccount.objects.all(), required=False, allow_null=True,
    )
    reference = serializers.CharField(max_length=100, required=False, allow_blank=True, default='')
    rate = serializers.DecimalField(max_digits=12, decimal_places=4, required=False, allow_null=True)
    item_ids = serializers.ListField(child=serializers.UUIDField(), required=False, allow_empty=True)
    # Comprobante (multipart). Lo valida `register_payment` (extensión, tamaño y firma PDF).
    voucher = serializers.FileField(required=False, allow_null=True, max_length=255)

    def validate_amount(self, value):
        if value <= 0:
            raise serializers.ValidationError('El monto debe ser mayor que cero.')
        return value

    def validate_rate(self, value):
        if value is not None and value <= 0:
            raise serializers.ValidationError('La tasa debe ser mayor que 0.')
        return value

    def validate_date(self, value):
        if value > timezone.localdate():
            raise serializers.ValidationError('La fecha del pago no puede ser futura.')
        if value < MIN_DATE:
            raise serializers.ValidationError(MIN_DATE_MESSAGE)
        return value


class CommissionSummarySerializer(serializers.ModelSerializer):
    """Resumen de la comisión dentro del detalle de la venta."""

    amount = MoneyAmountField(max_digits=14, decimal_places=2, read_only=True)
    currency = serializers.CharField(source='amount_currency', read_only=True)

    class Meta:
        model = Commission
        fields = [
            'id', 'seller', 'kind', 'value', 'amount', 'currency', 'amount_edited', 'earned_on',
            'status', 'earned_at', 'paid_at',
        ]
        read_only_fields = fields


class SaleDetailSerializer(SaleSerializer):
    items = PlanItemSerializer(many=True, read_only=True)
    payments = SalePaymentSerializer(many=True, read_only=True)
    commission = serializers.SerializerMethodField()
    next_reminder = serializers.SerializerMethodField()

    class Meta(SaleSerializer.Meta):
        fields = SaleSerializer.Meta.fields + ['notify_buyer', 'items', 'payments', 'commission', 'next_reminder']
        read_only_fields = fields

    def get_next_reminder(self, obj):
        """Cuándo sale el próximo recordatorio al comprador (`None` si no aplica). Sólo en el detalle."""
        from .notifications import next_reminder

        return next_reminder(obj)

    def get_commission(self, obj):
        # Quien ve la venta no ve por eso la comisión: hace falta `commissions.view`.
        request = self.context.get('request')
        if request is None or not has_perm(request.user, 'constructora.commissions.view'):
            return None
        try:
            commission = obj.commission
        except Commission.DoesNotExist:
            return None
        return CommissionSummarySerializer(commission).data


class SaleNotificationSerializer(serializers.ModelSerializer):
    """Aviso al comprador (lista de `sales/{id}/notifications/` y respuesta de `send-balance/`)."""

    payment_number = serializers.CharField(source='payment.number', read_only=True, default=None)
    item_label = serializers.SerializerMethodField()

    class Meta:
        model = SaleNotification
        fields = [
            'id', 'sale', 'payment', 'payment_number', 'item', 'item_label', 'kind', 'channel', 'status',
            'to', 'detail', 'created_by', 'created_at',
        ]
        read_only_fields = fields

    def get_item_label(self, obj):
        """Etiqueta de la cuota del recordatorio; el contexto trae `item_labels` de la venta."""
        return (self.context.get('item_labels') or {}).get(obj.item_id) if obj.item_id else None


class SendBalanceSerializer(serializers.Serializer):
    """`channels` vacío o ausente = los canales del proyecto."""

    channels = serializers.ListField(
        child=serializers.ChoiceField(
            choices=SaleNotification.Channel.choices,
            error_messages={'invalid_choice': 'Canal desconocido: {input}. Use email o whatsapp.'},
        ),
        required=False, allow_empty=True,
    )


class NotifyBuyerSerializer(serializers.Serializer):
    enabled = serializers.BooleanField()


class CommissionSerializer(serializers.ModelSerializer):
    """Fila de `commissions/`: venta, comprador, unidad, vendedor y la regla copiada."""

    sale_number = serializers.CharField(source='sale.number', read_only=True)
    customer_name = serializers.CharField(source='sale.customer.get_full_name', read_only=True)
    unit = serializers.UUIDField(source='sale.unit_id', read_only=True)
    unit_label = serializers.SerializerMethodField()
    project = serializers.UUIDField(source='sale.unit.building.project_id', read_only=True)
    project_name = serializers.CharField(source='sale.unit.building.project.name', read_only=True)
    seller_name = serializers.CharField(source='seller.display_name', read_only=True)
    seller_kind = serializers.CharField(source='seller.kind', read_only=True)
    base = MoneyAmountField(max_digits=14, decimal_places=2, read_only=True)
    amount = MoneyAmountField(max_digits=14, decimal_places=2, read_only=True)
    currency = serializers.CharField(source='amount_currency', read_only=True)

    class Meta:
        model = Commission
        fields = [
            'id', 'sale', 'sale_number', 'customer_name', 'unit', 'unit_label', 'project', 'project_name',
            'seller', 'seller_name', 'seller_kind', 'kind', 'value', 'base', 'amount', 'currency', 'amount_edited',
            'earned_on', 'status', 'earned_at', 'paid_at', 'paid_reference', 'paid_destination',
            'bank_account', 'cancel_reason', 'created_at', 'updated_at',
        ]
        read_only_fields = fields

    def get_unit_label(self, obj):
        from .leads import unit_label

        return unit_label(obj.sale.unit)


class CommissionAmountSerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=14, decimal_places=2)
    reason = serializers.CharField(required=False, allow_blank=True, default='')


class CommissionReasonSerializer(serializers.Serializer):
    reason = serializers.CharField(required=False, allow_blank=True, default='')


class CommissionPaySerializer(serializers.Serializer):
    destination = serializers.ChoiceField(choices=Commission.Destination.choices)
    bank_account = serializers.PrimaryKeyRelatedField(
        queryset=BankAccount.objects.all(), required=False, allow_null=True,
    )
    reference = serializers.CharField(max_length=100, required=False, allow_blank=True, default='')
    date = serializers.DateField(required=False, allow_null=True)

    def validate_date(self, value):
        if value is None:
            return value
        if value > timezone.localdate():
            raise serializers.ValidationError('La fecha del pago no puede ser futura.')
        if value < MIN_DATE:
            raise serializers.ValidationError(MIN_DATE_MESSAGE)
        return value


MAX_BATCH = 100


class CommissionBatchPaySerializer(CommissionPaySerializer):
    """Pago en lote: los mismos campos que el pago individual más `ids` (1 a 100, sin repetidos)."""

    ids = serializers.ListField(
        child=serializers.UUIDField(), min_length=1, max_length=MAX_BATCH,
        error_messages={
            'min_length': 'Indique al menos una comisión.',
            'max_length': f'Como máximo {MAX_BATCH} comisiones por lote.',
            'empty': 'Indique al menos una comisión.',
        },
    )

    def validate_ids(self, value):
        if len(set(value)) != len(value):
            raise serializers.ValidationError('Hay comisiones repetidas en el lote.')
        return value


def _texto(max_length):
    return serializers.CharField(max_length=max_length, required=False, allow_blank=True, default='')


class SellerProfileSerializer(serializers.Serializer):
    """Vendedor completo: el POST lo crea y el PUT lo reemplaza entero (lo que no viene queda vacío)."""

    kind = serializers.ChoiceField(choices=SellerProfile.Kind.choices)
    notes = _texto(255)
    # Sin `user` (un usuario del equipo que aún no es vendedor) hace falta `name`: no entra al sistema.
    user = serializers.IntegerField(required=False, allow_null=True, default=None, min_value=1, max_value=2**31 - 1)
    name = _texto(150)
    is_active = serializers.BooleanField(required=False, default=True)
    id_type = serializers.ChoiceField(
        choices=SellerProfile.IdType.choices, required=False, allow_blank=True, default='',
    )
    id_number = _texto(30)
    phone = _texto(30)
    address = _texto(255)
    bank_name = _texto(100)
    bank_account_type = serializers.ChoiceField(
        choices=SellerProfile.AccountType.choices, required=False, allow_blank=True, default='',
    )
    bank_account_number = _texto(40)
    email = serializers.EmailField(required=False, allow_blank=True, default='', max_length=254)

    def validate(self, attrs):
        if attrs['id_number'] and not attrs['id_type']:
            raise serializers.ValidationError({'id_type': 'Indica el tipo de documento.'})
        if attrs['id_type'] and not attrs['id_number']:
            raise serializers.ValidationError({'id_number': 'Escribe el número del documento.'})
        if attrs['id_type'] in ('cedula', 'rnc'):
            digits = ''.join(ch for ch in attrs['id_number'] if ch.isdigit())
            largo = 11 if attrs['id_type'] == 'cedula' else 9
            if len(digits) != largo or not attrs['id_number'].replace('-', '').replace(' ', '').isdigit():
                nombre = 'La cédula' if attrs['id_type'] == 'cedula' else 'El RNC'
                raise serializers.ValidationError({'id_number': f'{nombre} lleva {largo} dígitos.'})
            attrs['id_number'] = digits
        if attrs['bank_account_number'] and not attrs['bank_name']:
            raise serializers.ValidationError({'bank_name': 'Indica el banco de la cuenta.'})
        return attrs


class TramoSerializer(serializers.Serializer):
    count = serializers.IntegerField(min_value=1)
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, allow_null=True, default=None)


class ReplanLineSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=[
        PlanItem.Kind.SEPARACION, PlanItem.Kind.FIRMA, PlanItem.Kind.ADICIONAL, PlanItem.Kind.CUOTA,
    ])
    due_date = serializers.DateField()
    amount = serializers.DecimalField(max_digits=14, decimal_places=2)


class ReplanSerializer(serializers.Serializer):
    """Reacomodo del plan: `tramos` (sólo las cuotas) o `lines` (todo lo pendiente), no ambos."""

    tramos = TramoSerializer(many=True, required=False)
    lines = ReplanLineSerializer(many=True, required=False)
    reason = serializers.CharField(required=False, allow_blank=True, default='')
    confirm_warnings = serializers.BooleanField(required=False, default=False)

    def validate(self, attrs):
        if ('tramos' in attrs) == ('lines' in attrs):
            raise serializers.ValidationError('Indique tramos o líneas (uno de los dos).')
        return attrs


class PlanRevisionSerializer(serializers.ModelSerializer):
    created_by_name = serializers.SerializerMethodField()

    class Meta:
        model = PlanRevision
        fields = ['id', 'version', 'reason', 'previous_items', 'created_by', 'created_by_name', 'created_at']
        read_only_fields = fields

    def get_created_by_name(self, obj):
        return obj.created_by.get_full_name() if obj.created_by else None


class SaleCancelSerializer(serializers.Serializer):
    reason = serializers.CharField(required=False, allow_blank=True, default='')


class CoBuyerSerializer(serializers.Serializer):
    """`PATCH sales/{id}/co-buyer/`: el cliente a poner o `null` para quitarlo."""

    co_buyer = serializers.PrimaryKeyRelatedField(queryset=Customer.objects.all(), allow_null=True)


class PromiseSignedSerializer(serializers.Serializer):
    """`POST sales/{id}/promise-signed/`: fecha de firma de la promesa o `null` para borrarla."""

    date = serializers.DateField(allow_null=True)


class SaleDraftSerializer(serializers.ModelSerializer):
    """Borrador del asistente de venta; `data` es JSON opaco (un objeto de a lo sumo 20 KB)."""

    label = serializers.CharField(max_length=120, required=False, allow_blank=True, default='')
    data = serializers.JSONField()
    lead = serializers.PrimaryKeyRelatedField(queryset=Lead.objects.all(), required=False, allow_null=True)

    class Meta:
        model = SaleDraft
        fields = ['id', 'label', 'data', 'lead', 'created_at', 'updated_at']
        read_only_fields = ['id', 'created_at', 'updated_at']

    def validate_data(self, value):
        try:
            return validate_draft_data(value)
        except DraftError as exc:
            raise serializers.ValidationError(str(exc)) from exc


class ExchangeRateSerializer(serializers.ModelSerializer):
    """Tasa manual del tenant (compra y venta, 4 decimales, mayores que 0)."""

    date = serializers.DateField(required=False)
    buy = serializers.DecimalField(max_digits=12, decimal_places=4, min_value=Decimal('0.0001'), error_messages={
        'min_value': 'Debe ser mayor que 0.'})
    sell = serializers.DecimalField(max_digits=12, decimal_places=4, min_value=Decimal('0.0001'), error_messages={
        'min_value': 'Debe ser mayor que 0.'})

    class Meta:
        model = ExchangeRate
        fields = ['id', 'date', 'pair', 'buy', 'sell', 'set_by']
        read_only_fields = ['id', 'pair', 'set_by']
        validators = []  # la vista hace upsert por (date, pair); el UniqueTogether lo rechazaría


# ---------------------------------------------------------------------------
# Configuración del módulo
# ---------------------------------------------------------------------------

MAX_RECIPIENTS = 10
MAX_ORIGINS_INPUT = 100  # tope de entrada antes de normalizar (el guardado admite 20)
_PHONE_CHARS = re.compile(r'^[0-9+()\-. ]{7,30}$')


class ConstructoraSettingsSerializer(serializers.ModelSerializer):
    """GET devuelve la clave completa (es pública); PATCH sólo cambia orígenes y destinatarios."""

    allowed_origins = serializers.ListField(
        child=serializers.CharField(trim_whitespace=True), max_length=MAX_ORIGINS_INPUT, required=False,
        error_messages={'max_length': f'Como máximo {MAX_ORIGINS_INPUT} orígenes en la petición.'},
    )
    inquiry_emails = serializers.ListField(
        child=serializers.EmailField(), max_length=MAX_RECIPIENTS, required=False,
        error_messages={'max_length': f'Como máximo {MAX_RECIPIENTS} correos.'},
    )
    inquiry_phones = serializers.ListField(
        child=serializers.CharField(), max_length=MAX_RECIPIENTS, required=False,
        error_messages={'max_length': f'Como máximo {MAX_RECIPIENTS} teléfonos.'},
    )
    accepted_currencies = serializers.ListField(
        child=serializers.ChoiceField(
            choices=['DOP', 'USD'],
            error_messages={'invalid_choice': 'Moneda no aceptada: sólo RD$ (DOP) y US$ (USD).'},
        ),
        allow_empty=False, required=False,
        error_messages={'empty': 'Debe aceptarse al menos una moneda.'},
    )

    promise_clauses = serializers.CharField(max_length=20000, allow_blank=True, required=False, trim_whitespace=False)

    class Meta:
        model = ConstructoraSettings
        fields = [
            'public_key', 'public_key_rotated_at', 'allowed_origins', 'inquiry_emails', 'inquiry_phones',
            'accepted_currencies', 'allocate_oldest_first', 'rate_side',
            'promise_clauses', 'cancel_requires_totp', 'replan_requires_reason', 'hold_days',
            'reminder_enabled', 'reminder_days', 'commission_pay_requires_totp',
            'show_rate_credit',  # compatibilidad: ya no decide nada, manda `rates.credit_visible`
        ]
        read_only_fields = ['public_key', 'public_key_rotated_at']

    def validate_accepted_currencies(self, value):
        return list(dict.fromkeys(value))

    def validate_allowed_origins(self, value):
        try:
            return normalize_origins(value)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc)) from exc

    def validate_inquiry_emails(self, value):
        result = []
        for email in value:
            email = email.strip().lower()
            if email not in result:
                result.append(email)
        return result

    def validate_inquiry_phones(self, value):
        result = []
        for phone in value:
            phone = phone.strip()
            if not _PHONE_CHARS.match(phone) or sum(ch.isdigit() for ch in phone) < 7:
                raise serializers.ValidationError(f'Teléfono inválido: {phone!r} (al menos 7 dígitos).')
            if phone not in result:
                result.append(phone)
        return result


class PromisePreviewSerializer(serializers.Serializer):
    """`settings/promise-preview/`: las cláusulas a probar, con el mismo límite que el ajuste."""

    promise_clauses = serializers.CharField(max_length=20000, allow_blank=True, required=False, trim_whitespace=False)


# ---------------------------------------------------------------------------
# Prospectos
# ---------------------------------------------------------------------------

LEAD_MESSAGE_MAX = 1000
_LEAD_PHONE = re.compile(r'^[0-9+()\- ]+$')
PHONE_OR_EMAIL = 'Indique un teléfono o un correo.'


_SPACES = re.compile(r'\s+')


def clean_lead_name(value):
    """Nombre en una sola línea: espacios, tabuladores y saltos colapsados en un espacio."""
    value = _SPACES.sub(' ', value or '').strip()
    if not value:
        raise serializers.ValidationError('Indique el nombre.')
    return value


def validate_lead_phone(value):
    """Sólo dígitos, `+`, espacios, guiones y paréntesis, con al menos 7 dígitos (vacío vale)."""
    value = (value or '').strip()
    if value and (not _LEAD_PHONE.match(value) or sum(ch.isdigit() for ch in value) < 7):
        raise serializers.ValidationError(
            'Teléfono inválido: use dígitos, +, espacios, guiones o paréntesis (al menos 7 dígitos).'
        )
    return value


class PublicInquirySerializer(serializers.Serializer):
    """Solicitud que envía la web de la constructora (campos uno por uno)."""

    name = serializers.CharField(max_length=150)
    phone = serializers.CharField(max_length=30, required=False, allow_blank=True, default='')
    email = serializers.EmailField(max_length=254, required=False, allow_blank=True, default='')
    unit = serializers.UUIDField(required=False, allow_null=True, default=None)
    message = serializers.CharField(
        max_length=LEAD_MESSAGE_MAX, required=False, allow_blank=True, default='',
        trim_whitespace=True,
    )

    def validate_name(self, value):
        return clean_lead_name(value)

    def validate_phone(self, value):
        return validate_lead_phone(value)

    def validate_email(self, value):
        return (value or '').strip()

    def validate(self, attrs):
        if not attrs['phone'] and not attrs['email']:
            raise serializers.ValidationError({'detail': PHONE_OR_EMAIL})
        unit_id = attrs.pop('unit')
        attrs['unit'] = None
        if unit_id is not None:
            unit = (
                Unit.objects.select_related('building')
                .filter(pk=unit_id, building__project=self.context['project']).first()
            )
            if unit is None:
                raise serializers.ValidationError({'unit': 'La unidad no es de este proyecto.'})
            attrs['unit'] = unit
        return attrs


class LeadSerializer(serializers.ModelSerializer):
    """Prospecto en la app interna. `status=convertido` sólo lo pone la venta."""

    project_name = serializers.CharField(source='project.name', read_only=True)
    unit_label = serializers.SerializerMethodField()
    assigned_to_name = serializers.SerializerMethodField()
    sale_number = serializers.CharField(source='sale.number', read_only=True, default=None)
    status = serializers.ChoiceField(
        choices=[Lead.Status.NUEVO, Lead.Status.CONTACTADO, Lead.Status.DESCARTADO], required=False,
        error_messages={'invalid_choice': 'Estado inválido: «convertido» sólo lo pone la venta.'},
    )
    source = serializers.ChoiceField(
        choices=[Lead.Source.OFICINA, Lead.Source.WHATSAPP, Lead.Source.OTRO], required=False,
        error_messages={'invalid_choice': 'Origen inválido.'},
    )
    message = serializers.CharField(max_length=LEAD_MESSAGE_MAX, required=False, allow_blank=True)

    class Meta:
        model = Lead
        fields = [
            'id', 'project', 'project_name', 'unit', 'unit_label', 'name', 'phone', 'email', 'message',
            'source', 'origin', 'status', 'assigned_to', 'assigned_to_name', 'sale', 'sale_number',
            'contacted_at', 'discard_reason', 'created_at', 'updated_at',
        ]
        read_only_fields = ['id', 'origin', 'sale', 'contacted_at', 'created_at', 'updated_at']

    def get_unit_label(self, obj):
        from .leads import unit_label

        return unit_label(obj.unit) if obj.unit_id else None

    def get_assigned_to_name(self, obj):
        return obj.assigned_to.get_full_name() if obj.assigned_to_id else None

    def validate_name(self, value):
        return clean_lead_name(value)

    def validate_phone(self, value):
        return validate_lead_phone(value)

    def validate_assigned_to(self, value):
        tenant = getattr(self.context.get('request'), 'tenant', None)
        if value is not None and (not value.is_active or tenant is None or value.tenant_id != tenant.pk):
            raise serializers.ValidationError('El usuario no es un usuario activo de la financiera.')
        return value

    def validate(self, attrs):
        instance = self.instance
        if instance is not None and instance.status == Lead.Status.CONVERTIDO:
            raise serializers.ValidationError({'detail': 'Un prospecto convertido no se edita.'})
        _proyecto_inmutable(self, attrs)

        def final(campo):
            if campo in attrs:
                return attrs[campo]
            return getattr(instance, campo) if instance is not None else ''

        project = attrs.get('project') or getattr(instance, 'project', None)
        unit = attrs.get('unit')
        if unit is not None and project is not None and unit.building.project_id != project.pk:
            raise serializers.ValidationError({'unit': 'La unidad no es de este proyecto.'})
        if not final('phone') and not final('email'):
            raise serializers.ValidationError({'detail': PHONE_OR_EMAIL})
        if attrs.get('status') == Lead.Status.DESCARTADO and not (final('discard_reason') or '').strip():
            raise serializers.ValidationError({'discard_reason': 'Indique el motivo del descarte.'})
        if 'discard_reason' in attrs:
            attrs['discard_reason'] = attrs['discard_reason'].strip()
        return attrs
