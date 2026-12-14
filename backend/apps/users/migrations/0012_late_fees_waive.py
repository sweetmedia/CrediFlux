"""Da `late_fees.waive` (Condonar mora) a cada rol que ya tiene `payments.void`.

Los roles viven en la base (editables por financiera): un código nuevo del catálogo no llega
solo a los existentes. Se sigue a `payments.void` del propio rol, así un rol editado conserva
su criterio. Idempotente.
"""
from django.db import migrations


def dar_condonar_mora(apps, schema_editor):
    Role = apps.get_model('users', 'Role')
    for rol in Role.objects.all().iterator():
        permisos = list(rol.permissions or [])
        if 'payments.void' in permisos and 'late_fees.waive' not in permisos:
            rol.permissions = sorted(set(permisos) | {'late_fees.waive'})
            rol.save(update_fields=['permissions'])


def quitar_condonar_mora(apps, schema_editor):
    Role = apps.get_model('users', 'Role')
    for rol in Role.objects.all().iterator():
        permisos = list(rol.permissions or [])
        if 'late_fees.waive' in permisos:
            rol.permissions = sorted(set(permisos) - {'late_fees.waive'})
            rol.save(update_fields=['permissions'])


class Migration(migrations.Migration):

    dependencies = [
        ('users', '0011_role_sin_choices'),
    ]

    operations = [
        migrations.RunPython(dar_condonar_mora, quitar_condonar_mora),
    ]
