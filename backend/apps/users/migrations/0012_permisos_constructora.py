"""Suma los 11 códigos de Constructora a los roles de sistema ya creados (admin, manager, cashier).

Sólo AGREGA los códigos que falten: no quita ni reemplaza nada, así que un rol de sistema que
la financiera ya editó conserva sus cambios. La tabla va copiada aquí (no se importa del
catálogo) para que la migración no cambie si el catálogo evoluciona. Idempotente.
"""
from django.db import migrations

_TODOS = [
    'constructora.projects.view', 'constructora.projects.manage',
    'constructora.sales.view', 'constructora.sales.create', 'constructora.sales.edit_plan',
    'constructora.sales.cancel', 'constructora.payments.create',
    'constructora.payments.confirm_deposit', 'constructora.payments.void',
    'constructora.rate.override', 'constructora.settings',
]
_CAJERO = ['constructora.projects.view', 'constructora.sales.view', 'constructora.payments.create']
_GERENTE = [c for c in _TODOS if c != 'constructora.settings']

CODIGOS_POR_ROL = {'admin': _TODOS, 'manager': _GERENTE, 'cashier': _CAJERO}


def sumar_codigos(apps, schema_editor):
    Role = apps.get_model('users', 'Role')
    for role in Role.objects.filter(is_system=True, key__in=CODIGOS_POR_ROL).iterator():
        actuales = list(role.permissions or [])
        faltan = [c for c in CODIGOS_POR_ROL[role.key] if c not in actuales]
        if faltan:
            role.permissions = sorted({*actuales, *faltan})
            role.save(update_fields=['permissions'])


class Migration(migrations.Migration):

    dependencies = [
        ('users', '0011_role_sin_choices'),
    ]

    operations = [
        # Sin reverso: quitar los códigos podría borrar los que un administrador asignó a mano.
        migrations.RunPython(sumar_codigos, migrations.RunPython.noop),
    ]
