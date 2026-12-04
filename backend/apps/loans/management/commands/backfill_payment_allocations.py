"""Da su reparto por cuota a los pagos completados que no tienen líneas.

Los pagos anteriores al reparto por cuota (F3b) no tienen `PaymentAllocation`, y
como el estado de las cuotas se reconstruye sólo con las líneas, dejarían de contar.
Este comando los reproduce, por préstamo y en orden (`payment_date, created_at`),
con la política de cada financiera y la fecha de cada pago como «hoy»; guarda sus
líneas, deja sus tres montos = Σ líneas y reconcilia el préstamo.

Es idempotente: sólo toca pagos completados sin líneas. Debe correr justo después de
`migrate_schemas` y antes de que la app reciba pagos.
"""
from django.core.management.base import BaseCommand
from django.db import transaction
from django_tenants.utils import schema_context

from apps.loans.models import Loan
from apps.loans.services.payment_allocation import (
    MontoExcedido,
    PoliticaReparto,
    allocate,
    guardar_reparto,
    open_installments,
)
from apps.loans.signals import reconcile_loan_from_payments
from apps.tenants.models import Tenant


class _DryRun(Exception):
    pass


class Command(BaseCommand):
    help = 'Crea las líneas de reparto por cuota de los pagos completados que no las tienen.'

    def add_arguments(self, parser):
        parser.add_argument('--schema', type=str, help='Schema de una financiera; sin él, todas.')
        parser.add_argument('--dry-run', action='store_true', help='Calcula y reporta sin escribir.')

    def handle(self, *args, **options):
        schema = options.get('schema')
        dry_run = options['dry_run']

        if schema:
            tenants = list(Tenant.objects.filter(schema_name=schema))
            if not tenants:
                self.stdout.write(self.style.ERROR(f'Schema "{schema}" no encontrado'))
                return
        else:
            tenants = list(Tenant.objects.provisioned())

        pagos = prestamos = diferencias = 0
        for tenant in tenants:
            with schema_context(tenant.schema_name):
                p, m, k = self._tenant(tenant, dry_run)
            self.stdout.write(f'{tenant.schema_name}: {p} pagos, {m} préstamos, {k} con diferencia')
            pagos, prestamos, diferencias = pagos + p, prestamos + m, diferencias + k

        prefijo = '[dry-run] ' if dry_run else ''
        self.stdout.write(
            self.style.SUCCESS(
                f'{prefijo}{pagos} pagos, {prestamos} préstamos, {diferencias} con diferencia'
            )
        )

    def _tenant(self, tenant, dry_run):
        politica = PoliticaReparto.de_tenant(tenant)
        ids = (
            Loan.objects.filter(payments__status='completed', payments__allocations__isnull=True)
            .values_list('id', flat=True)
            .distinct()
        )
        pagos = prestamos = diferencias = 0
        for loan_id in list(ids):
            try:
                with transaction.atomic():
                    p, k = self._prestamo(loan_id, politica)
                    if dry_run:
                        raise _DryRun
            except _DryRun:
                pass
            if p:
                pagos, prestamos, diferencias = pagos + p, prestamos + 1, diferencias + k
        return pagos, prestamos, diferencias

    def _prestamo(self, loan_id, politica):
        loan = Loan.objects.select_for_update().get(pk=loan_id)
        viejos = list(
            loan.payments.filter(status='completed', allocations__isnull=True).order_by(
                'payment_date', 'created_at'
            )
        )
        diferencias = 0
        for pago in viejos:
            antes = pago.principal_paid.amount
            cuotas = open_installments(loan, pago.payment_date)
            try:
                reparto = allocate(cuotas, pago.amount.amount, politica)
            except MontoExcedido as exc:
                # Pagó más de lo que se debía en su momento: se reparte hasta saldar.
                reparto = allocate(cuotas, exc.saldar, politica)
                diferencias += 1
                guardar_reparto(pago, reparto)
                continue
            guardar_reparto(pago, reparto)
            if pago.principal_paid.amount != antes:
                diferencias += 1
        reconcile_loan_from_payments(loan)
        return len(viejos), diferencias
