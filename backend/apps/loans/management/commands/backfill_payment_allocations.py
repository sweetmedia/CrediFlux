"""Da su reparto por cuota a los pagos completados que no tienen líneas.

Los pagos anteriores al reparto por cuota (F3b) no tienen `PaymentAllocation`, y
como el estado de las cuotas se reconstruye sólo con las líneas, dejarían de contar.
Este comando los reproduce, por préstamo y en orden (`payment_date, created_at`),
con la política de cada financiera y la fecha de cada pago como «hoy»; guarda sus
líneas, deja sus tres montos = Σ líneas y reconcilia el préstamo. El mínimo de
cuotas al saldar antes del plazo no se aplica (los pagos viejos son anteriores).

Es idempotente: sólo toca pagos completados sin líneas. Debe correr justo después de
`migrate_schemas` y antes de que la app reciba pagos.

No toca los préstamos sin cuotas vigentes (sin cronograma o con todo castigado): su
pago se reparte sin líneas. Un pago que a su fecha ya no encuentra cuotas abiertas
(préstamo saldado) tampoco se toca: conserva sus montos y su cuota y se cuenta
aparte como «sin cuotas abiertas» para revisarlo a mano.
"""
from dataclasses import replace

from django.core.management.base import BaseCommand
from django.db import transaction
from django.db.models import Exists, OuterRef
from django_tenants.utils import schema_context

from apps.loans.models import Loan, LoanSchedule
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

        total = [0, 0, 0, 0]
        for tenant in tenants:
            with schema_context(tenant.schema_name):
                cuenta = self._tenant(tenant, dry_run)
            self.stdout.write(f'{tenant.schema_name}: {self._resumen(*cuenta)}')
            total = [a + b for a, b in zip(total, cuenta, strict=True)]

        prefijo = '[dry-run] ' if dry_run else ''
        self.stdout.write(self.style.SUCCESS(f'{prefijo}{self._resumen(*total)}'))

    @staticmethod
    def _resumen(pagos, prestamos, diferencias, sin_cuotas):
        return (
            f'{pagos} pagos, {prestamos} préstamos, {diferencias} con diferencia, '
            f'{sin_cuotas} sin cuotas abiertas'
        )

    def _tenant(self, tenant, dry_run):
        # Los pagos viejos son anteriores a la cláusula del mínimo de cuotas al saldar:
        # se repiten sin ella, para que un saldo de entonces siga saldando.
        politica = replace(PoliticaReparto.de_tenant(tenant), minimo_saldar=0)
        # Sin cuotas vigentes (sin cronograma o todas castigadas) el pago no lleva líneas.
        vigentes = LoanSchedule.objects.filter(loan=OuterRef('pk')).exclude(status='written_off')
        ids = (
            Loan.objects.filter(payments__status='completed', payments__allocations__isnull=True)
            .filter(Exists(vigentes))
            .values_list('id', flat=True)
            .distinct()
        )
        pagos = prestamos = diferencias = sin_cuotas = 0
        for loan_id in list(ids):
            try:
                with transaction.atomic():
                    p, k, s = self._prestamo(loan_id, politica)
                    if dry_run:
                        raise _DryRun
            except _DryRun:
                pass
            pagos, diferencias, sin_cuotas = pagos + p, diferencias + k, sin_cuotas + s
            if p:
                prestamos += 1
        return pagos, prestamos, diferencias, sin_cuotas

    def _prestamo(self, loan_id, politica):
        loan = Loan.objects.select_for_update().get(pk=loan_id)
        viejos = list(
            loan.payments.filter(status='completed', allocations__isnull=True).order_by(
                'payment_date', 'created_at'
            )
        )
        repartidos = diferencias = sin_cuotas = 0
        for pago in viejos:
            antes = pago.principal_paid.amount
            cuotas = open_installments(loan, pago.payment_date)
            try:
                reparto = allocate(cuotas, pago.amount.amount, politica, pago.amount.currency.code)
            except MontoExcedido as exc:
                # Pagó más de lo que se debía en su momento: se reparte hasta saldar.
                reparto = allocate(cuotas, exc.saldar, politica, pago.amount.currency.code)
                if not reparto.lineas:
                    # Ya no quedaba nada abierto (préstamo saldado): sus montos y su
                    # cuota se quedan como estaban, nunca en cero.
                    sin_cuotas += 1
                    continue
                diferencias += 1
                guardar_reparto(pago, reparto)
                repartidos += 1
                continue
            guardar_reparto(pago, reparto)
            repartidos += 1
            if pago.principal_paid.amount != antes:
                diferencias += 1
        if repartidos:
            reconcile_loan_from_payments(loan)
        return repartidos, diferencias, sin_cuotas
