"""Política del tenant en % mensual y sin tope por defecto."""
from decimal import Decimal
from importlib import import_module

import pytest
from moneyed import Money
from rest_framework.exceptions import ValidationError

from apps.loans.policy import validate_origination

pytestmark = pytest.mark.django_db


def _attrs(rate='5'):
    return {
        'principal_amount': Money(800000, 'DOP'), 'interest_rate': Decimal(rate),
        'interest_type': 'french', 'payment_frequency': 'monthly', 'term_months': 36,
    }


@pytest.fixture
def tenant_defaults(tenant_schema):
    fields = ('default_interest_rate', 'min_interest_rate', 'max_interest_rate',
              'min_loan_amount', 'max_loan_amount', 'max_loan_term_months', 'max_active_loans_per_customer')
    snapshot = {f: getattr(tenant_schema, f) for f in fields}
    tenant_schema.default_interest_rate = Decimal('5.00')
    tenant_schema.min_interest_rate = None
    tenant_schema.max_interest_rate = None
    tenant_schema.max_loan_amount = None
    tenant_schema.max_loan_term_months = 60
    tenant_schema.max_active_loans_per_customer = 99
    tenant_schema.save()
    yield tenant_schema
    for f, v in snapshot.items():
        setattr(tenant_schema, f, v)
    tenant_schema.save()


def test_campos_nuevos_por_defecto_sin_tope(tenant_defaults):
    from apps.tenants.models import Tenant
    assert Tenant._meta.get_field('default_interest_rate').default == Decimal('5.00')
    for name in ('min_interest_rate', 'max_interest_rate', 'max_loan_amount'):
        field = Tenant._meta.get_field(name)
        assert field.null and field.blank and field.default is None


def test_politica_por_defecto_acepta_prestamo_rd(tenant_defaults):
    validate_origination(_attrs('5'), None)


def test_tope_mensual_rechaza_con_mensaje_mensual(tenant_defaults):
    tenant_defaults.max_interest_rate = Decimal('4')
    tenant_defaults.save()
    with pytest.raises(ValidationError) as exc:
        validate_origination(_attrs('5'), None)
    message = str(exc.value.detail['interest_rate'])
    assert '5.00% mensual' in message
    assert 'máximo de 4.00% mensual' in message


def test_minimo_mensual_rechaza(tenant_defaults):
    tenant_defaults.min_interest_rate = Decimal('2')
    tenant_defaults.save()
    with pytest.raises(ValidationError) as exc:
        validate_origination(_attrs('1'), None)
    assert 'mínimo de 2.00% mensual' in str(exc.value.detail['interest_rate'])


def test_monto_sin_tope_solo_valida_minimo(tenant_defaults):
    tenant_defaults.min_loan_amount = Money(1000, 'DOP')
    tenant_defaults.save()
    attrs = _attrs()
    attrs['principal_amount'] = Money(500, 'DOP')
    with pytest.raises(ValidationError) as exc:
        validate_origination(attrs, None)
    assert 'principal_amount' in exc.value.detail


def test_migracion_convierte_anual_a_mensual():
    migration = import_module('apps.tenants.migrations.0022_politica_mensual_sin_tope')
    convert = migration.convertir_valores
    assert convert(Decimal('5'), Decimal('36'), Decimal('50000'), Decimal('12')) == (None, None, None, Decimal('5'))
    assert convert(Decimal('12'), Decimal('60'), Decimal('2000000'), Decimal('3')) == (
        Decimal('1.00'), Decimal('5.00'), Decimal('2000000'), Decimal('3'))


def test_migracion_centinela_0017_pasa_a_sin_tope():
    convert = import_module('apps.tenants.migrations.0022_politica_mensual_sin_tope').convertir_valores
    assert convert(Decimal('0'), Decimal('600'), Decimal('100000000'), Decimal('12')) == (
        None, None, None, Decimal('5'))


def test_migracion_convierte_campo_por_campo():
    convert = import_module('apps.tenants.migrations.0022_politica_mensual_sin_tope').convertir_valores
    assert convert(Decimal('5'), Decimal('48'), Decimal('50000'), Decimal('3')) == (
        None, Decimal('4.00'), None, Decimal('3'))


def test_migracion_default_anual_con_tope_se_vuelve_mensual():
    """(mín 8, máx 30, default 15) anuales: el default 15 quedaría sobre el tope de 2.50."""
    convert = import_module('apps.tenants.migrations.0022_politica_mensual_sin_tope').convertir_valores
    assert convert(Decimal('8'), Decimal('30'), None, Decimal('15')) == (
        Decimal('0.67'), Decimal('2.50'), None, Decimal('1.25'))


def test_migracion_default_queda_dentro_de_los_topes():
    convert = import_module('apps.tenants.migrations.0022_politica_mensual_sin_tope').convertir_valores
    # Tras dividir sigue sobre el tope: se usa el tope.
    assert convert(None, Decimal('12'), None, Decimal('36'))[3] == Decimal('1.00')
    # Bajo el mínimo mensual: se usa el mínimo.
    assert convert(Decimal('24'), None, None, Decimal('1'))[3] == Decimal('2.00')
    # Dentro del rango: no se toca.
    assert convert(Decimal('12'), Decimal('60'), None, Decimal('3'))[3] == Decimal('3')


def test_serializer_de_actualizacion_acepta_null(tenant_defaults):
    from apps.tenants.serializers import TenantUpdateSerializer
    ser = TenantUpdateSerializer(tenant_defaults, data={
        'max_interest_rate': None, 'min_interest_rate': None, 'max_loan_amount': None}, partial=True)
    assert ser.is_valid(), ser.errors
    ser.save()
    tenant_defaults.refresh_from_db()
    assert tenant_defaults.max_interest_rate is None and tenant_defaults.max_loan_amount is None


def test_serializer_de_lectura_devuelve_null_sin_tope(tenant_defaults):
    from apps.tenants.serializers import TenantSerializer
    data = TenantSerializer(tenant_defaults).data
    assert data['max_interest_rate'] is None
    assert data['min_interest_rate'] is None
    assert data['max_loan_amount'] is None
    assert data['default_interest_rate'] == '5.00'
