"""Datos de demostración del módulo Constructora: Residencial Gabriel III y su venta canónica.

    python manage.py constructora_demo --schema <schema>

Sólo para desarrollo (se niega con `DEBUG=False`) y se puede repetir: lo que ya existe se reutiliza.
La venta pasa por los mismos servicios que la API (plan, alta, pagos, confirmación del depósito),
no se arma a mano. Nunca avisa al comprador: el proyecto y la venta quedan con avisos apagados.
"""
from datetime import date
from decimal import Decimal as D

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone
from django_tenants.utils import tenant_context
from djmoney.money import Money

from apps.cashbox.models import BankAccount
from apps.constructora.inventory import bulk_create_units
from apps.constructora.models import (
    Building,
    ExchangeRate,
    Lead,
    Project,
    Sale,
    SaleSequence,
    Unit,
    UnitType,
)
from apps.constructora.payments import confirm_deposit, register_payment
from apps.constructora.plan import build_plan
from apps.constructora.rates import PAIR
from apps.constructora.sales import create_sale
from apps.loans.models import Customer
from apps.tenants.models import Tenant

PROJECT_CODE = 'GAB3'
BUILDINGS = ['Edificio 1', 'Edificio 2', 'Edificio 3']
FLOORS = 6
# Posición (sufijo) → tipo de unidad: nombre, m², habitaciones y baños.
TYPES = {
    '01': ('Tipo A · 2 hab', D('96.40'), 2, D('2.0')),
    '02': ('Tipo B · 2 hab', D('88.50'), 2, D('2.0')),
    '03': ('Tipo C · 3 hab', D('118.00'), 3, D('2.5')),
    '04': ('Tipo D · 3 hab', D('105.25'), 3, D('2.0')),
}

SALE_NUMBER_YEAR, SALE_NUMBER_LAST = 2025, 41            # el alta toma el 42 → VT-2025-0042
PRICE = D('133894.00')
RESERVATION_DATE = date(2025, 11, 3)
SIGNING_DATE = date(2025, 12, 1)
FIRST_DUE = date(2026, 1, 30)
EXTRAS = [(date(2027, 6, 15), D('5000')), (date(2027, 12, 15), D('5000'))]
DELIVERY_DATE = date(2029, 1, 31)
PAID_INSTALLMENTS = 5
DOP_INSTALLMENT = 3                                      # la tercera cuota se paga en pesos
DOP_RATE = D('62.50')


class Command(BaseCommand):
    help = 'Crea los datos de demostración de Constructora (Residencial Gabriel III) en un tenant. Sólo con DEBUG.'

    def add_arguments(self, parser):
        parser.add_argument('--schema', required=True, help='Schema del tenant (p. ej. demo)')

    def handle(self, *args, **options):
        if not settings.DEBUG:
            raise CommandError('Los datos de demostración sólo se crean con DEBUG=True (nunca en producción).')
        schema = options['schema']
        tenant = Tenant.objects.filter(schema_name=schema).first()
        if tenant is None:
            raise CommandError(f'El tenant «{schema}» no existe.')
        if not tenant.has_module('constructora'):
            self.stderr.write(self.style.WARNING(
                f'El módulo constructora no está encendido en «{schema}»: la API responderá 404 hasta encenderlo.'
            ))
        with tenant_context(tenant), transaction.atomic():
            user = self._user(tenant)
            project = self._project(user)
            unit = self._inventory(project, user)
            sale_created = self._sale(project, unit, user)
            leads = self._leads(project, user)
        self.stdout.write(self.style.SUCCESS(
            f'Listo en «{schema}»: {project.name} con {Unit.objects.filter(building__project=project).count()} unidades'
            f'{", venta nueva" if sale_created else ", la venta ya existía"} y {leads} prospectos.'
        ))

    # -- piezas ---------------------------------------------------------------------------------

    def _user(self, tenant):
        User = get_user_model()
        user = (
            User.objects.filter(tenant=tenant, is_tenant_owner=True, is_active=True).order_by('pk').first()
            or User.objects.filter(tenant=tenant, is_active=True).order_by('pk').first()
        )
        if user is None:
            raise CommandError('El tenant no tiene usuarios: cree uno antes (es el vendedor de la demo).')
        return user

    def _project(self, user):
        project, _ = Project.objects.get_or_create(
            code=PROJECT_CODE,
            defaults=dict(
                name='Residencial Gabriel III', location='Santo Domingo Este', currency='USD',
                status=Project.Status.EN_VENTA, delivery_date=DELIVERY_DATE,
                base_price=D('128894.00'), price_per_floor=D('2500.00'),
                notify_buyer=False, created_by=user, updated_by=user,
            ),
        )
        return project

    def _inventory(self, project, user):
        """3 edificios × 6 pisos × 4 posiciones; devuelve la unidad 302 del Edificio 3."""
        types = {}
        for suffix, (name, area, bedrooms, bathrooms) in TYPES.items():
            types[suffix], _ = UnitType.objects.get_or_create(
                project=project, name=name,
                defaults=dict(area_m2=area, bedrooms=bedrooms, bathrooms=bathrooms, created_by=user, updated_by=user),
            )
        positions = [(suffix, unit_type) for suffix, unit_type in types.items()]
        for name in BUILDINGS:
            building, _ = Building.objects.get_or_create(
                project=project, name=name, defaults=dict(floors=FLOORS, created_by=user, updated_by=user),
            )
            bulk_create_units(building, positions, user=user)
        return project.buildings.get(name='Edificio 3').units.select_related('building').get(number='302')

    def _account(self, currency, bank, name, last4, user):
        account, _ = BankAccount.objects.get_or_create(
            currency=currency, name=name,
            defaults=dict(bank_name=bank, number_last4=last4, created_by=user, updated_by=user),
        )
        return account

    def _sale(self, project, unit, user) -> bool:
        """La venta canónica con sus pagos; devuelve False si la unidad ya tenía una venta viva."""
        if unit.sales.exclude(status=Sale.Status.CANCELADA).exists():
            return False
        usd = self._account('USD', 'Banco Popular Dominicano', 'Cuenta Gabriel III US$', '4821', user)
        dop = self._account('DOP', 'Banco Popular Dominicano', 'Cuenta Gabriel III RD$', '7305', user)
        customer, _ = Customer.objects.get_or_create(
            id_number='001-0000042-5',
            defaults=dict(
                first_name='Laura', last_name='Méndez Ortiz', date_of_birth=date(1988, 4, 12), gender='F',
                email='laura.mendez@example.com', phone='+18095550142', address_line1='Calle Hostos 42',
                city='Santo Domingo', state='Distrito Nacional', postal_code='10101', id_type='cedula',
                employment_status='employed', created_by=user, updated_by=user,
            ),
        )
        lines = build_plan(
            price=PRICE, initial_pct=D('25'), reservation=D('1000'), signing=D('2000'), extras=EXTRAS,
            installments=40, first_due=FIRST_DUE, reservation_date=RESERVATION_DATE,
            signing_date=SIGNING_DATE, delivery_date=DELIVERY_DATE,
        )
        # El número lo da el contador del año: se deja en 41 para que esta venta sea la VT-2025-0042.
        sequence, _ = SaleSequence.objects.get_or_create(kind=SaleSequence.Kind.VENTA, year=SALE_NUMBER_YEAR)
        if sequence.last < SALE_NUMBER_LAST:
            sequence.last = SALE_NUMBER_LAST
            sequence.save(update_fields=['last', 'updated_at'])
        sale = create_sale(
            customer=customer, unit=unit, seller=user, agreed_price=PRICE, initial_pct=D('25'),
            lines=lines, reservation_date=RESERVATION_DATE, user=user,
        )
        Sale.objects.filter(pk=sale.pk).update(notify_buyer=False)

        items = list(sale.items.order_by('order'))
        by_kind = {kind: [i for i in items if i.kind == kind] for kind in ('separacion', 'firma', 'cuota')}
        today = timezone.localdate()
        payments = [(by_kind['separacion'][0], usd), (by_kind['firma'][0], usd)]
        for n, item in enumerate(by_kind['cuota'][:PAID_INSTALLMENTS], start=1):
            payments.append((item, dop if n == DOP_INSTALLMENT else usd))
        for item, account in payments:
            self._pay(sale, item, account, min(item.due_date, today), user)
        return True

    def _pay(self, sale, item, account, when, user):
        """Paga el ítem completo por transferencia a la cuenta (en pesos, a la tasa de la demo) y confirma el depósito."""
        amount = Money(item.amount.amount, 'USD')
        rate = None
        if account.currency == 'DOP':
            ExchangeRate.objects.get_or_create(
                date=when, pair=PAIR, defaults=dict(buy=DOP_RATE - D('0.70'), sell=DOP_RATE, set_by=user),
            )
            amount, rate = Money((item.amount.amount * DOP_RATE).quantize(D('0.01')), 'DOP'), DOP_RATE
        payment = register_payment(
            sale=sale, amount=amount, date=when, method='transfer', destination='banco', bank_account=account,
            reference=f'DEMO-{item.kind}-{item.order}', rate=rate, item_ids=[item.pk], user=user,
        )
        confirm_deposit(payment, user)

    def _leads(self, project, user) -> int:
        for name, phone, email, source, status, message in [
            ('Carlos Ramírez', '809-555-0188', 'carlos.ramirez@example.com', Lead.Source.WEB, Lead.Status.NUEVO,
             'Me interesa un apartamento de 3 habitaciones. ¿Qué plan de pago tienen?'),
            ('Ana Beltré', '829-555-0123', '', Lead.Source.OFICINA, Lead.Status.CONTACTADO,
             'Vino a la oficina; quiere ver el Edificio 2.'),
        ]:
            Lead.objects.get_or_create(
                project=project, name=name,
                defaults=dict(
                    phone=phone, email=email, source=source, status=status, message=message,
                    contacted_at=timezone.now() if status == Lead.Status.CONTACTADO else None,
                    assigned_to=user, created_by=user, updated_by=user,
                ),
            )
        return Lead.objects.filter(project=project).count()
