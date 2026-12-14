from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


def ventas_al_vendedor(apps, schema_editor):
    """Cada usuario que figura en una venta o en una comisión pasa a ser un vendedor (su ficha, si
    ya la tenía) y la venta y la comisión apuntan a él."""
    Seller = apps.get_model('constructora', 'SellerProfile')
    for name in ('Sale', 'Commission'):
        Model = apps.get_model('constructora', name)
        for user_id in Model.objects.order_by().values_list('seller_id', flat=True).distinct():
            seller, _ = Seller.objects.get_or_create(user_id=user_id)
            Model.objects.filter(seller_id=user_id).update(seller_ref=seller)


def ventas_al_usuario(apps, schema_editor):
    for name in ('Sale', 'Commission'):
        Model = apps.get_model('constructora', name)
        if Model.objects.filter(seller_ref__user__isnull=True).exists():
            raise RuntimeError('Hay ventas de vendedores sin usuario: no se puede volver atrás.')
        for row in Model.objects.select_related('seller_ref'):
            Model.objects.filter(pk=row.pk).update(seller_id=row.seller_ref.user_id)


IMMEDIATE = 'SET CONSTRAINTS ALL IMMEDIATE'
DEFERRED = 'SET CONSTRAINTS ALL DEFERRED'


class Migration(migrations.Migration):

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ('constructora', '0018_foto_y_correo_del_vendedor'),
    ]

    operations = [
        # Esta migración quita y vuelve a poner llaves hacia `users`. Si corre dentro de una
        # transacción que ya tocó usuarios (alta de una empresa nueva), Postgres la rechaza con
        # «pending trigger events»: se validan ya las llaves diferidas y al final se vuelven a diferir.
        migrations.RunSQL(IMMEDIATE, DEFERRED),
        migrations.AddField(
            model_name='sellerprofile', name='name',
            field=models.CharField(blank=True, default='', max_length=150),
        ),
        migrations.AddField(
            model_name='sellerprofile', name='is_active', field=models.BooleanField(default=True),
        ),
        migrations.AlterField(
            model_name='sellerprofile', name='user',
            field=models.OneToOneField(
                blank=True, null=True, on_delete=django.db.models.deletion.CASCADE,
                related_name='constructora_seller_profile', to=settings.AUTH_USER_MODEL,
            ),
        ),
        migrations.AddConstraint(
            model_name='sellerprofile',
            constraint=models.CheckConstraint(
                check=models.Q(('user__isnull', False), models.Q(('name', ''), _negated=True), _connector='OR'),
                name='constructora_vendedor_con_usuario_o_nombre',
            ),
        ),
        migrations.AddField(
            model_name='sale', name='seller_ref',
            field=models.ForeignKey(
                null=True, on_delete=django.db.models.deletion.PROTECT, related_name='+',
                to='constructora.sellerprofile',
            ),
        ),
        migrations.AddField(
            model_name='commission', name='seller_ref',
            field=models.ForeignKey(
                null=True, on_delete=django.db.models.deletion.PROTECT, related_name='+',
                to='constructora.sellerprofile',
            ),
        ),
        migrations.AlterField(
            model_name='sale', name='seller',
            field=models.ForeignKey(
                null=True, on_delete=django.db.models.deletion.PROTECT, related_name='constructora_sales',
                to=settings.AUTH_USER_MODEL,
            ),
        ),
        migrations.AlterField(
            model_name='commission', name='seller',
            field=models.ForeignKey(
                null=True, on_delete=django.db.models.deletion.PROTECT, related_name='constructora_commissions',
                to=settings.AUTH_USER_MODEL,
            ),
        ),
        migrations.RunSQL(migrations.RunSQL.noop, IMMEDIATE),
        migrations.RunPython(ventas_al_vendedor, ventas_al_usuario),
        migrations.RunSQL(IMMEDIATE, migrations.RunSQL.noop),
        migrations.RemoveField(model_name='sale', name='seller'),
        migrations.RemoveField(model_name='commission', name='seller'),
        migrations.RenameField(model_name='sale', old_name='seller_ref', new_name='seller'),
        migrations.RenameField(model_name='commission', old_name='seller_ref', new_name='seller'),
        migrations.AlterField(
            model_name='sale', name='seller',
            field=models.ForeignKey(
                on_delete=django.db.models.deletion.PROTECT, related_name='sales', to='constructora.sellerprofile',
            ),
        ),
        migrations.AlterField(
            model_name='commission', name='seller',
            field=models.ForeignKey(
                on_delete=django.db.models.deletion.PROTECT, related_name='commissions',
                to='constructora.sellerprofile',
            ),
        ),
        migrations.RunSQL(DEFERRED, IMMEDIATE),
    ]
