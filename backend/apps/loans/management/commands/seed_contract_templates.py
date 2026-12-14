"""
Crea (o actualiza) las plantillas de contrato de sistema en uno o todos los tenants.

    python manage.py seed_contract_templates --schema caproinsa
    python manage.py seed_contract_templates --all
    python manage.py seed_contract_templates --all --overwrite   # pisa el contenido editado

Es idempotente: identifica cada plantilla por su nombre y, sin --overwrite,
no toca las que el tenant ya tiene (pudo haberlas editado).
"""
from django.core.management.base import BaseCommand, CommandError
from django_tenants.utils import get_tenant_model, schema_context


class Command(BaseCommand):
    help = 'Crea las plantillas de contrato de sistema en uno o todos los tenants'

    def add_arguments(self, parser):
        target = parser.add_mutually_exclusive_group(required=True)
        target.add_argument('--schema', help='Schema del tenant')
        target.add_argument('--all', action='store_true', help='Todos los tenants (excepto public)')
        parser.add_argument('--overwrite', action='store_true',
                            help='Reemplaza el contenido de las plantillas que ya existen')

    def handle(self, *args, **options):
        Tenant = get_tenant_model()
        if options['all']:
            schemas = list(
                Tenant.objects.provisioned()
                .values_list('schema_name', flat=True)
            )
        else:
            if not Tenant.objects.filter(schema_name=options['schema'], provisioning_pending=False).exists():
                raise CommandError(f"No existe el tenant con schema '{options['schema']}'")
            schemas = [options['schema']]

        for schema in schemas:
            with schema_context(schema):
                self._seed(schema, options['overwrite'])

    def _seed(self, schema, overwrite):
        from apps.loans.services.contracts import seed_system_templates

        def log(name, written):
            if written is None:
                self.stdout.write(f"[{schema}] '{name}' ya existe, sin cambios")
            else:
                self.stdout.write(self.style.SUCCESS(f"[{schema}] '{name}' guardada"))

        seed_system_templates(overwrite=overwrite, log=log)
