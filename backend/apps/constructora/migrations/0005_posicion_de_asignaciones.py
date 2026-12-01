from django.db import migrations, models


class Migration(migrations.Migration):
    """Orden explícito del reparto de un pago (`position`, desde 1).

    No hay asignaciones fuera de esta rama (0004 todavía no se desplegó), así que el valor por
    defecto 1 sólo sirve para crear la columna.
    """

    dependencies = [
        ("constructora", "0004_pagos_de_ventas"),
    ]

    operations = [
        migrations.AlterModelOptions(
            name="paymentallocation",
            options={"ordering": ["payment_id", "position"]},
        ),
        migrations.AddField(
            model_name="paymentallocation",
            name="position",
            field=models.PositiveIntegerField(
                default=1, help_text="Orden de aplicación dentro del pago (desde 1)"
            ),
            preserve_default=False,
        ),
        migrations.AddConstraint(
            model_name="paymentallocation",
            constraint=models.UniqueConstraint(
                fields=("payment", "position"), name="constructora_asignacion_posicion_unica"
            ),
        ),
    ]
