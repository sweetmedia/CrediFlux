"""Política de préstamos en % mensual y sin tope por defecto.

Antes los límites eran ANUALES al estilo EE. UU. (mín 5 %, máx 36 %, monto máx 50,000).
Cada valor que sigue siendo un default viejo o un centinela de la 0017 pasa a «sin tope» (NULL);
los editados se dividen entre 12. La tasa predeterminada 12 (anual) pasa a 5 (mensual); otra
predeterminada sobre el tope mensual nuevo también era anual y se divide entre 12, y al final
queda dentro de [mín, máx] para que los préstamos con la tasa predeterminada no se rechacen.

No es reversible una vez existen NULL: para volver atrás se restaura el respaldo previo.
"""
from decimal import Decimal

import djmoney.models.fields
from django.db import migrations, models

# Valores que significan «sin tope»: los defaults viejos y los centinelas permisivos de la 0017.
SIN_TOPE_MIN = (Decimal('5'), Decimal('0'))
SIN_TOPE_MAX = (Decimal('36'), Decimal('600'))
SIN_TOPE_MONTO = (Decimal('50000'), Decimal('100000000'))


def convertir_valores(min_rate, max_rate, max_amount, default_rate):
    """(min, max, monto máx, default) anuales → mensuales/sin tope, campo por campo.

    Un valor igual a un default viejo o a un centinela de la 0017 pasa a None; los demás
    topes de tasa se dividen entre 12 (2 decimales) y el monto se conserva.
    La predeterminada: 12 → 5; sobre el tope mensual nuevo → ÷ 12; luego se ajusta a [mín, máx].
    """
    def monthly(value):
        return (value / 12).quantize(Decimal('0.01'))

    min_new = None if min_rate is None or min_rate in SIN_TOPE_MIN else monthly(min_rate)
    max_new = None if max_rate is None or max_rate in SIN_TOPE_MAX else monthly(max_rate)
    amount_new = None if max_amount is None or max_amount in SIN_TOPE_MONTO else max_amount
    if default_rate == Decimal('12'):
        default_new = Decimal('5')
    elif max_new is not None and default_rate > max_new:
        default_new = monthly(default_rate)
    else:
        default_new = default_rate
    if max_new is not None and default_new > max_new:
        default_new = max_new
    if min_new is not None and default_new < min_new:
        default_new = min_new
    return min_new, max_new, amount_new, default_new


def convertir_politica(apps, schema_editor):
    Tenant = apps.get_model('tenants', 'Tenant')
    for tenant in Tenant.objects.all():
        amount = tenant.max_loan_amount
        amount = None if amount is None else Decimal(str(getattr(amount, 'amount', amount)))
        min_new, max_new, amount_new, default_new = convertir_valores(
            tenant.min_interest_rate, tenant.max_interest_rate, amount, tenant.default_interest_rate)
        Tenant.objects.filter(pk=tenant.pk).update(
            min_interest_rate=min_new, max_interest_rate=max_new,
            max_loan_amount=amount_new, default_interest_rate=default_new,
        )


class Migration(migrations.Migration):

    dependencies = [
        ('tenants', '0021_tenant_require_2fa'),
    ]

    operations = [
        migrations.AlterField(
            model_name='tenant', name='default_interest_rate',
            field=models.DecimalField(decimal_places=2, default=Decimal('5.00'), max_digits=5,
                                      help_text='Tasa de interés predeterminada, % mensual (ej: 5.00 = 5% mensual)'),
        ),
        migrations.AlterField(
            model_name='tenant', name='min_interest_rate',
            field=models.DecimalField(blank=True, decimal_places=2, default=None, max_digits=5, null=True,
                                      help_text='Tasa mínima permitida, % mensual. Vacío = sin mínimo'),
        ),
        migrations.AlterField(
            model_name='tenant', name='max_interest_rate',
            field=models.DecimalField(blank=True, decimal_places=2, default=None, max_digits=5, null=True,
                                      help_text='Tasa máxima permitida, % mensual. Vacío = sin tope'),
        ),
        migrations.AlterField(
            model_name='tenant', name='max_loan_amount',
            field=djmoney.models.fields.MoneyField(blank=True, decimal_places=2, default=None,
                                                   default_currency='DOP', max_digits=14, null=True,
                                                   help_text='Monto máximo de préstamo. Vacío = sin tope'),
        ),
        migrations.AlterField(
            model_name='tenant', name='max_loan_amount_currency',
            field=djmoney.models.fields.CurrencyField(
                choices=[('DOP', 'Dominican Peso'), ('EUR', 'Euro'), ('USD', 'US Dollar')],
                default='DOP', editable=False, max_length=3, null=True),
        ),
        migrations.RunPython(convertir_politica, migrations.RunPython.noop),
    ]
