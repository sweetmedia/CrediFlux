"""`default_loan_type`: «education» pasa a «student» (F4b)."""
from importlib import import_module

import pytest

from apps.tenants.models import Tenant

pytestmark = pytest.mark.django_db

MIGRATION = 'apps.tenants.migrations.0026_default_loan_type_student'


def test_choices_del_tipo_por_defecto():
    choices = dict(Tenant._meta.get_field('default_loan_type').choices)
    assert choices == {'personal': 'Personal', 'business': 'Empresarial', 'mortgage': 'Hipotecario',
                       'auto': 'Vehicular', 'student': 'Estudiantil'}


def test_migracion_education_a_student(public_schema):
    from django.apps import apps as django_apps

    migration = import_module(MIGRATION)
    Tenant.objects.bulk_create([
        Tenant(schema_name='dlt_edu', name='e', business_name='e', email='e@crediflux.test',
               default_loan_type='education'),
        Tenant(schema_name='dlt_auto', name='a', business_name='a', email='a@crediflux.test',
               default_loan_type='auto'),
    ])

    migration.education_a_student(django_apps, None)
    assert Tenant.objects.get(schema_name='dlt_edu').default_loan_type == 'student'
    assert Tenant.objects.get(schema_name='dlt_auto').default_loan_type == 'auto'

    migration.student_a_education(django_apps, None)  # reversible
    assert Tenant.objects.get(schema_name='dlt_edu').default_loan_type == 'education'


@pytest.mark.parametrize('valor,ok', [(0, True), (90, True), (-1, False), (91, False)])
def test_gracia_antes_del_primer_pago_va_de_0_a_90(auth_client, tenant, valor, ok):
    resp = auth_client.patch('/api/tenants/settings/', {'default_grace_period_days': valor}, format='json')

    if ok:
        assert resp.status_code == 200, resp.content
        assert Tenant.objects.get(pk=tenant.pk).default_grace_period_days == valor
    else:
        assert resp.status_code == 400
        assert 'La gracia antes del primer pago va de 0 a 90 días.' in str(resp.json()['default_grace_period_days'])


def test_tipo_por_defecto_student_se_guarda(auth_client, tenant):
    resp = auth_client.patch('/api/tenants/settings/', {'default_loan_type': 'student'}, format='json')
    assert resp.status_code == 200, resp.content
    assert auth_client.patch('/api/tenants/settings/', {'default_loan_type': 'education'},
                             format='json').status_code == 400
