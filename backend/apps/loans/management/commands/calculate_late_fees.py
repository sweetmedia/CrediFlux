"""
Management command to calculate and update late fees for overdue schedules.

La regla de mora (y cómo conviven la configuración del Tenant con la Constance
LATE_PAYMENT_FEE / LATE_PAYMENT_GRACE_DAYS) está documentada en apps.loans.late_fees.
`late_fee_amount` es la mora acumulada: nunca baja de `late_fee_paid + late_fee_waived`, así
una condonación no se «recupera» al recalcular.
"""
from django.core.management.base import BaseCommand
from django.utils import timezone
from django_tenants.utils import schema_context
from apps.tenants.models import Tenant
from apps.loans.models import LoanSchedule
from apps.loans.late_fees import calculate_late_fee, policy_for
from apps.tenants.timezones import use_tenant_timezone


class Command(BaseCommand):
    help = 'Calculate and update late fees for overdue payment schedules'

    def add_arguments(self, parser):
        parser.add_argument(
            '--tenant',
            type=str,
            help='Tenant schema name (e.g., caproinsa). If not provided, processes all tenants.'
        )

    def handle(self, *args, **options):
        tenant_schema = options.get('tenant')

        if tenant_schema:
            try:
                tenant = Tenant.objects.get(schema_name=tenant_schema, provisioning_pending=False)
                tenants = [tenant]
            except Tenant.DoesNotExist:
                self.stdout.write(self.style.ERROR(f'Tenant "{tenant_schema}" not found'))
                return
        else:
            tenants = Tenant.objects.provisioned()

        total_updated = 0

        for tenant in tenants:
            self.stdout.write(f'\nProcessing tenant: {tenant.name} ({tenant.schema_name})')

            # Días de atraso contados con el "hoy" de la zona del tenant
            with schema_context(tenant.schema_name), use_tenant_timezone(tenant):
                updated_count = self._calculate_late_fees_for_tenant(tenant)
                total_updated += updated_count
                self.stdout.write(
                    self.style.SUCCESS(
                        f'  ✓ Updated {updated_count} overdue schedule(s) for {tenant.name}'
                    )
                )

        self.stdout.write(
            self.style.SUCCESS(
                f'\n✅ Total: Updated late fees for {total_updated} overdue schedule(s)'
            )
        )

    def _calculate_late_fees_for_tenant(self, tenant):
        """Calculate late fees for all overdue schedules in a tenant"""
        today = timezone.localdate()
        policies = {}  # una por moneda: la mora fija sale en la moneda del préstamo

        # Cuotas vencidas sin saldar (las parciales también generan mora)
        overdue_schedules = LoanSchedule.objects.filter(
            status__in=['pending', 'partial', 'overdue'],
            due_date__lt=today
        ).select_related('loan')

        updated_count = 0

        for schedule in overdue_schedules:
            days_overdue = (today - schedule.due_date).days
            if days_overdue <= 0:
                continue
            # Capital e interés cubiertos y sólo mora pendiente: la mora queda congelada
            # (recalcularla sobre un saldo 0 la borraría, y la fija seguiría creciendo).
            if schedule.balance.amount <= 0:
                continue

            currency = schedule.balance.currency.code
            if currency not in policies:
                policies[currency] = policy_for(tenant, currency)
            late_fee = calculate_late_fee(schedule.balance, days_overdue, policies[currency])
            # La mora nunca baja de lo ya pagado más lo condonado: lo condonado sigue
            # restando de la mora acumulada y sólo se cobra la que se genere después.
            piso = schedule.late_fee_paid + schedule.late_fee_waived
            if late_fee < piso:
                late_fee = piso

            if (
                late_fee != schedule.late_fee_amount
                or schedule.days_overdue != days_overdue
                or schedule.status != 'overdue'
            ):
                schedule.late_fee_amount = late_fee
                schedule.days_overdue = days_overdue
                schedule.status = 'overdue'
                schedule.save(update_fields=['late_fee_amount', 'days_overdue', 'status', 'updated_at'])
                updated_count += 1

                self.stdout.write(
                    f'    - Schedule #{schedule.installment_number} '
                    f'(Loan: {schedule.loan.loan_number}): '
                    f'{days_overdue} days overdue → Late fee: {late_fee}'
                )

        return updated_count

    def _calculate_late_fee(self, balance, days_overdue, tenant):
        """Mora para un saldo según la configuración del tenant (ver apps.loans.late_fees)."""
        return calculate_late_fee(balance, days_overdue, policy_for(tenant, balance.currency.code))
