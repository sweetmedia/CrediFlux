"""Revisa (y con `--corregir` reescribe) los montos cuya moneda no es la de su préstamo.

Todo lo que cuelga de un préstamo (cuotas, pagos, líneas de reparto, condonaciones,
promesas y movimientos de caja con préstamo) va en la moneda del préstamo (`principal_amount_currency`). Antes de F4b-bis la
escritura caía a DOP por omisión: un pago a un préstamo en US$ quedaba en RD$ con las
mismas cifras. Este comando lista esos objetos y, con `--corregir`, deja el código de
moneda del préstamo SIN convertir cifras (el monto tecleado ya era el del préstamo).

Sin `--corregir` no escribe nada. Con él, cada financiera se corrige en una transacción y
se usa `update()` (sin señales ni auditoría por objeto).
"""
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.db.models import F, Q
from django_tenants.utils import schema_context

from apps.cashbox.models import CashMovement
from apps.loans.models import LateFeeWaiver, LoanPayment, LoanSchedule, PaymentAllocation
from apps.loans.models_collections import CollectionContact
from apps.tenants.models import Tenant

# (modelo, ruta al préstamo, campos Money, cómo nombrar el objeto)
OBJETOS = (
    (LoanPayment, 'loan', ('amount', 'principal_paid', 'interest_paid', 'late_fee_paid'),
     lambda o: f'pago {o.payment_number}'),
    (PaymentAllocation, 'payment__loan', ('late_fee_paid', 'interest_paid', 'principal_paid', 'interest_waived'),
     lambda o: f'línea de reparto del pago {o.payment.payment_number}'),
    (LoanSchedule, 'loan', (
        'total_amount', 'principal_amount', 'interest_amount', 'paid_amount',
        'late_fee_amount', 'late_fee_paid', 'interest_waived', 'late_fee_waived',
    ), lambda o: f'cuota {o.installment_number}'),
    (LateFeeWaiver, 'loan', ('amount',), lambda o: f'condonación de mora {o.pk}'),
    (CollectionContact, 'loan', ('promise_amount',), lambda o: f'promesa de pago {o.pk}'),
    # Sólo los que tienen préstamo (pago, mora, desembolso); los manuales no cuelgan de uno.
    (CashMovement, 'loan', ('amount',), lambda o: f'movimiento de caja {o.reference or o.pk}'),
)


def _moneda_del_prestamo(ruta):
    return F(f'{ruta}__principal_amount_currency')


def _desajustados(modelo, ruta, campos):
    """Objetos con préstamo y algún monto cuya moneda ≠ la de su préstamo.

    El préstamo se exige explícitamente: negar una comparación con `F()` sobre un join nulo
    (un movimiento de caja sin préstamo) no es una forma fiable de excluirlo.
    """
    desajuste = Q()
    for campo in campos:
        desajuste |= Q(**{f'{campo}__isnull': False}) & ~Q(**{f'{campo}_currency': _moneda_del_prestamo(ruta)})
    return modelo.objects.filter(**{f'{ruta}__isnull': False}).filter(desajuste)


class Command(BaseCommand):
    help = 'Lista los montos cuya moneda no es la de su préstamo; --corregir los reescribe a la del préstamo.'

    def add_arguments(self, parser):
        parser.add_argument('--schema', type=str, help='Schema de una financiera; sin él, todas.')
        parser.add_argument('--corregir', action='store_true', help='Reescribe la moneda al código del préstamo.')

    def handle(self, *args, **options):
        schema = options.get('schema')
        corregir = options['corregir']

        if schema:
            tenants = list(Tenant.objects.filter(schema_name=schema))
            if not tenants:
                raise CommandError(f'Schema "{schema}" no encontrado')
        else:
            tenants = list(Tenant.objects.provisioned())

        total = 0
        for tenant in tenants:
            with schema_context(tenant.schema_name):
                total += self._tenant(tenant, corregir)

        accion = 'corregidos' if corregir else 'con moneda distinta a la de su préstamo (usa --corregir)'
        self.stdout.write(self.style.SUCCESS(f'{total} objetos {accion}'))

    def _tenant(self, tenant, corregir):
        cuenta = 0
        with transaction.atomic():
            for modelo, ruta, campos, nombre in OBJETOS:
                consulta = _desajustados(modelo, ruta, campos)
                if not corregir:
                    for obj in consulta.select_related(ruta.split('__')[0]):
                        self._listar(tenant, nombre(obj), obj, ruta)
                        cuenta += 1
                    continue
                for prestamo_moneda in set(consulta.values_list(f'{ruta}__principal_amount_currency', flat=True)):
                    filas = consulta.filter(**{f'{ruta}__principal_amount_currency': prestamo_moneda})
                    cambios = {f'{campo}_currency': prestamo_moneda for campo in campos}
                    cuenta += modelo.objects.filter(pk__in=list(filas.values_list('pk', flat=True))).update(**cambios)
        return cuenta

    def _listar(self, tenant, nombre, obj, ruta):
        prestamo = obj
        for parte in ruta.split('__'):
            prestamo = getattr(prestamo, parte)
        self.stdout.write(
            f'{tenant.schema_name}: {nombre} (préstamo {prestamo.loan_number} en '
            f'{prestamo.principal_amount.currency.code})'
        )
