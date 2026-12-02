"""Suma los 4 códigos de prospectos y comisiones de Constructora a los roles de sistema ya creados.

Admin recibe los cuatro; el gerente, todos menos `constructora.commissions.manage`; el cajero,
ninguno. Sólo AGREGA los que falten (mismo patrón que 0012): un rol de sistema que la financiera
ya editó conserva sus cambios. La tabla va copiada aquí (no se importa del catálogo). Idempotente.
"""
from django.db import migrations

_TODOS = [
    'constructora.leads.view', 'constructora.leads.manage',
    'constructora.commissions.view', 'constructora.commissions.manage',
]
_GERENTE = [c for c in _TODOS if c != 'constructora.commissions.manage']

CODIGOS_POR_ROL = {'admin': _TODOS, 'manager': _GERENTE}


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
        ('users', '0012_permisos_constructora'),
    ]

    operations = [
        # Sin reverso: quitar los códigos podría borrar los que un administrador asignó a mano.
        migrations.RunPython(sumar_codigos, migrations.RunPython.noop),
    ]
