"""Datos de demostración del módulo Constructora: Residencial Gabriel III con su venta canónica y
tres proyectos más (uno en pesos con comisión, uno en dólares en la costa y uno aún planificado).

    python manage.py constructora_demo --schema <schema>
    python manage.py constructora_demo --schema demo --produccion     # con DEBUG=False, sólo en «demo»

Es para desarrollo: con `DEBUG=False` se niega, salvo que se pida con `--produccion` y el schema sea
el de la empresa de demostración (`DEMO_SCHEMAS`); nunca entra en la empresa de un cliente.
Se puede repetir: lo que ya existe se reutiliza.
La venta pasa por los mismos servicios que la API (plan, alta, pagos, confirmación del depósito),
no se arma a mano. Nunca avisa al comprador: el proyecto y la venta quedan con avisos apagados.
"""
from datetime import date, timedelta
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
    SellerProfile,
    Unit,
    UnitType,
)
from apps.constructora.payments import confirm_deposit, register_payment
from apps.constructora.plan import build_plan
from apps.constructora.rates import PAIR
from apps.constructora.sales import create_sale, set_promise_signed
from apps.loans.models import Customer
from apps.tenants.models import Tenant

# Con DEBUG=False (producción) los datos sólo entran aquí, y pidiéndolo con --produccion.
DEMO_SCHEMAS = ('demo',)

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


# -- Proyectos adicionales ------------------------------------------------------------------------
# Cada venta: unidad, comprador, quién vende ('equipo' = el usuario de la demo, 'externo' = el
# vendedor sin usuario), fechas del plan, número de cuotas y cuántas van pagadas ('al_dia' = todas
# las vencidas a hoy). Separación y firma se pagan si su fecha ya pasó.
# Con `hold` la venta se queda `separada` (sale en «Separadas por confirmar»): 'sin_pago' no ha pagado
# la separación; 'deposito' la transfirió y falta confirmar el depósito. Se separó hace `days_ago` días.
EXTERNAL_SELLER = dict(
    name='Rafael Tejada', kind=SellerProfile.Kind.EXTERNO, id_type='cedula', id_number='001-0000077-1',
    phone='809-555-0177', email='rafael.tejada@example.com', bank_name='Banreservas',
    bank_account_type='ahorros', bank_account_number='9600000077', notes='Corredor independiente (demo).',
)

EXTRA_PROJECTS = [
    dict(
        code='ALT1', name='Altos de Arroyo Hondo', location='Arroyo Hondo, Distrito Nacional', currency='DOP',
        status=Project.Status.EN_VENTA, delivery_date=date(2028, 3, 31),
        base_price=D('6250000.00'), price_per_floor=D('150000.00'),
        initial_pct=D('20'), reservation=D('50000'), signing=D('150000'), installments=15,
        commission=(Project.CommissionType.PORCENTAJE, D('3.00'), Project.CommissionEarnedOn.AL_FIRMAR),
        buildings=['Torre A', 'Torre B'], floors=5,
        types={
            '01': ('Tipo A · 2 hab', D('92.00'), 2, D('2.0')),
            '02': ('Tipo B · 3 hab', D('124.50'), 3, D('2.5')),
            '03': ('Tipo C · 3 hab', D('131.00'), 3, D('3.0')),
            '04': ('Tipo D · 1 hab', D('64.00'), 1, D('1.5')),
        },
        account=('Banreservas', 'Cuenta Arroyo Hondo RD$', '1184'),
        sales=[
            dict(
                building='Torre A', unit='104', seller='externo', installments=18,
                reservation_date=date(2026, 2, 16), signing_date=date(2026, 3, 16), first_due=date(2026, 4, 30),
                paid=3,                                           # se atrasó: quedan cuotas vencidas
                customer=('001-0000051-6', 'Miguel Ángel', 'Santana Reyes', 'M', date(1979, 9, 3), '+18095550151'),
            ),
            dict(
                building='Torre A', unit='301', seller='equipo', installments=15,
                reservation_date=date(2026, 6, 8), signing_date=date(2026, 7, 8), first_due=date(2026, 8, 30),
                paid='al_dia',
                customer=('001-0000052-4', 'José Manuel', 'Peña Castillo', 'M', date(1985, 1, 22), '+18095550152'),
            ),
            dict(
                building='Torre B', unit='502', seller='equipo', installments=15,
                reservation_date=date(2026, 11, 20), signing_date=date(2027, 1, 20), first_due=date(2027, 2, 28),
                paid=0,                                           # recién separada: la firma aún no vence
                customer=('001-0000053-2', 'María Fernanda', 'Rosario Díaz', 'F', date(1991, 6, 15), '+18095550153'),
            ),
            # Separadas por confirmar: fechas relativas a hoy para que no nazcan vencidas.
            dict(
                building='Torre B', unit='203', seller='equipo', installments=15, days_ago=2, hold='sin_pago',
                customer=('001-0000056-5', 'Ramón Emilio', 'Vargas Lora', 'M', date(1982, 7, 19), '+18095550156'),
            ),
            dict(
                building='Torre A', unit='402', seller='externo', installments=15, days_ago=4, hold='deposito',
                customer=('001-0000057-3', 'Altagracia', 'Mejía Suero', 'F', date(1977, 12, 2), '+18095550157'),
            ),
        ],
        leads=[
            ('Pedro Guzmán', '809-555-0161', 'pedro.guzman@example.com', Lead.Source.WEB, Lead.Status.NUEVO,
             '¿Aceptan financiamiento con el banco para el saldo contra entrega?'),
            ('Yolanda Marte', '849-555-0162', '', Lead.Source.WHATSAPP, Lead.Status.CONTACTADO,
             'Preguntó por el Tipo B en un piso alto de la Torre B.'),
        ],
    ),
    dict(
        code='BRB', name='Brisas de Bávaro', location='Bávaro, Punta Cana', currency='USD',
        status=Project.Status.EN_VENTA, delivery_date=date(2028, 9, 30),
        base_price=D('168000.00'), price_per_floor=D('3500.00'),
        initial_pct=D('30'), reservation=D('2000'), signing=D('5000'), installments=24,
        commission=(Project.CommissionType.FIJO, D('2500.00'), Project.CommissionEarnedOn.AL_SALDAR_INICIAL),
        buildings=['Torre 1'], floors=8,
        types={
            '01': ('Tipo A · 1 hab', D('58.00'), 1, D('1.0')),
            '02': ('Tipo B · 2 hab', D('86.50'), 2, D('2.0')),
            '03': ('Tipo B · 2 hab', D('86.50'), 2, D('2.0')),
            '04': ('Tipo C · 3 hab', D('122.00'), 3, D('2.5')),
            '05': ('Tipo B · 2 hab', D('86.50'), 2, D('2.0')),
            '06': ('Tipo A · 1 hab', D('58.00'), 1, D('1.0')),
        },
        account=('Banco BHD', 'Cuenta Brisas de Bávaro US$', '6630'),
        sales=[
            dict(
                building='Torre 1', unit='804', seller='equipo', installments=24,
                reservation_date=date(2026, 4, 6), signing_date=date(2026, 5, 6), first_due=date(2026, 6, 30),
                paid='al_dia',
                customer=('001-0000054-0', 'Roberto', 'Almonte Núñez', 'M', date(1974, 11, 8), '+18095550154'),
            ),
            dict(
                building='Torre 1', unit='502', seller='externo', installments=24,
                reservation_date=date(2026, 9, 14), signing_date=date(2026, 10, 14), first_due=date(2026, 11, 30),
                paid='al_dia',
                customer=('001-0000055-7', 'Carolina', 'Jiménez Polanco', 'F', date(1989, 3, 27), '+18095550155'),
            ),
            dict(
                building='Torre 1', unit='301', seller='equipo', installments=24, days_ago=9, hold='sin_pago',
                customer=('001-0000058-1', 'Daniel', 'Hernández Paulino', 'M', date(1993, 5, 30), '+18095550158'),
            ),
            dict(
                building='Torre 1', unit='605', seller='equipo', installments=24, days_ago=1, hold='deposito',
                customer=('001-0000059-9', 'Patricia', 'Liriano Báez', 'F', date(1986, 10, 11), '+18095550159'),
            ),
        ],
        leads=[
            ('Thomas Becker', '809-555-0163', 'thomas.becker@example.com', Lead.Source.WEB, Lead.Status.NUEVO,
             'Busco un apartamento de 2 habitaciones para alquiler vacacional.'),
            ('Luisa Fermín', '829-555-0164', 'luisa.fermin@example.com', Lead.Source.OFICINA, Lead.Status.DESCARTADO,
             'Buscaba entrega inmediata.'),
        ],
    ),
    dict(
        code='VJ2', name='Villas del Jardín II', location='Santiago de los Caballeros', currency='DOP',
        status=Project.Status.PLANIFICADO, delivery_date=date(2029, 6, 30),
        base_price=D('4800000.00'), price_per_floor=D('90000.00'),
        initial_pct=D('25'), reservation=D('25000'), signing=D('100000'), installments=30,
        commission=None,
        buildings=['Bloque A', 'Bloque B'], floors=4,
        types={
            '01': ('Tipo A · 2 hab', D('84.00'), 2, D('2.0')),
            '02': ('Tipo B · 3 hab', D('110.00'), 3, D('2.0')),
            '03': ('Tipo B · 3 hab', D('110.00'), 3, D('2.0')),
            '04': ('Tipo A · 2 hab', D('84.00'), 2, D('2.0')),
        },
        account=None, sales=[],
        leads=[
            ('Franklin Cabrera', '809-555-0165', '', Lead.Source.OFICINA, Lead.Status.NUEVO,
             'Quiere que le avisen cuando abra la venta.'),
        ],
    ),
]


class Command(BaseCommand):
    help = (
        'Crea los datos de demostración de Constructora (Residencial Gabriel III y tres proyectos más) en un '
        'tenant. Con DEBUG=False sólo en la empresa de demostración y con --produccion.'
    )

    def add_arguments(self, parser):
        parser.add_argument('--schema', required=True, help='Schema del tenant (p. ej. demo)')
        parser.add_argument(
            '--produccion', action='store_true',
            help=f'Permite correr con DEBUG=False, sólo en la empresa de demostración ({", ".join(DEMO_SCHEMAS)}).',
        )

    def handle(self, *args, **options):
        schema = options['schema']
        if not settings.DEBUG:
            if not options.get('produccion'):
                raise CommandError(
                    'Los datos de demostración sólo se crean con DEBUG=True; con DEBUG=False hay que pedirlo '
                    'con --produccion y sólo valen para la empresa de demostración.'
                )
            if schema not in DEMO_SCHEMAS:
                raise CommandError(
                    f'Con DEBUG=False los datos de demostración sólo entran en {", ".join(DEMO_SCHEMAS)}: '
                    f'«{schema}» no es una empresa de demostración.'
                )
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
            extras = [self._extra_project(spec, user) for spec in EXTRA_PROJECTS]
            units = Unit.objects.filter(building__project=project).count()
        self.stdout.write(self.style.SUCCESS(
            f'Listo en «{schema}»: {project.name} con {units} unidades'
            f'{", venta nueva" if sale_created else ", la venta ya existía"} y {leads} prospectos.'
        ))
        for name, units, new_sales, sales in extras:
            self.stdout.write(self.style.SUCCESS(
                f'  {name}: {units} unidades, {sales} ventas ({new_sales} nuevas).'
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

    def _pay(self, sale, item, account, when, user, confirm=True):
        """Paga el ítem completo por transferencia a la cuenta (en pesos, a la tasa de la demo) y confirma el depósito."""
        amount = Money(item.amount.amount, sale.currency)
        rate = None
        if account.currency == 'DOP' and sale.currency != 'DOP':
            ExchangeRate.objects.get_or_create(
                date=when, pair=PAIR, defaults=dict(buy=DOP_RATE - D('0.70'), sell=DOP_RATE, set_by=user),
            )
            amount, rate = Money((item.amount.amount * DOP_RATE).quantize(D('0.01')), 'DOP'), DOP_RATE
        payment = register_payment(
            sale=sale, amount=amount, date=when, method='transfer', destination='banco', bank_account=account,
            reference=f'DEMO-{item.kind}-{item.order}', rate=rate, item_ids=[item.pk], user=user,
        )
        if confirm:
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

    # -- proyectos adicionales ------------------------------------------------------------------

    def _extra_project(self, spec, user):
        """Proyecto, inventario, ventas y prospectos de `spec`; devuelve (nombre, unidades, ventas nuevas, ventas)."""
        commission = spec['commission']
        project, _ = Project.objects.get_or_create(
            code=spec['code'],
            defaults=dict(
                name=spec['name'], location=spec['location'], currency=spec['currency'], status=spec['status'],
                delivery_date=spec['delivery_date'], base_price=spec['base_price'],
                price_per_floor=spec['price_per_floor'], default_initial_pct=spec['initial_pct'],
                default_reservation=spec['reservation'], default_signing=spec['signing'],
                default_installments=spec['installments'], notify_buyer=False,
                commission_enabled=commission is not None,
                commission_type=commission[0] if commission else '',
                commission_value=commission[1] if commission else None,
                commission_earned_on=commission[2] if commission else '',
                created_by=user, updated_by=user,
            ),
        )
        types = {}
        for suffix, (name, area, bedrooms, bathrooms) in spec['types'].items():
            types[suffix], _ = UnitType.objects.get_or_create(
                project=project, name=name,
                defaults=dict(area_m2=area, bedrooms=bedrooms, bathrooms=bathrooms, created_by=user, updated_by=user),
            )
        for name in spec['buildings']:
            building, _ = Building.objects.get_or_create(
                project=project, name=name, defaults=dict(floors=spec['floors'], created_by=user, updated_by=user),
            )
            bulk_create_units(building, list(types.items()), user=user)

        new_sales = 0
        if spec['sales']:
            bank, account_name, last4 = spec['account']
            account = self._account(project.currency, bank, account_name, last4, user)
            new_sales = sum(self._extra_sale(project, spec, sale, account, user) for sale in spec['sales'])
        for name, phone, email, source, status, message in spec['leads']:
            Lead.objects.get_or_create(
                project=project, name=name,
                defaults=dict(
                    phone=phone, email=email, source=source, status=status, message=message,
                    contacted_at=timezone.now() if status != Lead.Status.NUEVO else None,
                    assigned_to=user, created_by=user, updated_by=user,
                ),
            )
        return (
            project.name, Unit.objects.filter(building__project=project).count(), new_sales,
            Sale.objects.filter(unit__building__project=project).count(),
        )

    def _external_seller(self, user):
        seller, _ = SellerProfile.objects.get_or_create(
            user=None, name=EXTERNAL_SELLER['name'],
            defaults=dict(
                {k: v for k, v in EXTERNAL_SELLER.items() if k != 'name'}, created_by=user, updated_by=user,
            ),
        )
        return seller

    def _extra_sale(self, project, spec, data, account, user) -> bool:
        """Una venta de `spec` con lo pagado a hoy; False si la unidad ya tenía una venta viva."""
        unit = project.buildings.get(name=data['building']).units.select_related('building').get(number=data['unit'])
        if unit.sales.exclude(status=Sale.Status.CANCELADA).exists():
            return False
        id_number, first_name, last_name, gender, born, phone = data['customer']
        customer, _ = Customer.objects.get_or_create(
            id_number=id_number,
            defaults=dict(
                first_name=first_name, last_name=last_name, date_of_birth=born, gender=gender,
                email=f'cliente{id_number[9:11]}@example.com', phone=phone,
                address_line1='Av. Principal 10', city='Santo Domingo', state='Distrito Nacional',
                postal_code='10101', id_type='cedula', employment_status='employed',
                created_by=user, updated_by=user,
            ),
        )
        today = timezone.localdate()
        hold = data.get('hold')
        if hold:
            reserved = today - timedelta(days=data['days_ago'])
            data = dict(
                data, reservation_date=reserved, signing_date=reserved + timedelta(days=30),
                first_due=reserved + timedelta(days=60), paid=0,
            )
        price = unit.list_price.amount
        lines = build_plan(
            price=price, initial_pct=spec['initial_pct'], reservation=spec['reservation'], signing=spec['signing'],
            extras=[], installments=data['installments'], first_due=data['first_due'],
            reservation_date=data['reservation_date'], signing_date=data['signing_date'],
            delivery_date=spec['delivery_date'],
        )
        seller = self._external_seller(user) if data['seller'] == 'externo' else user
        sale = create_sale(
            customer=customer, unit=unit, seller=seller, agreed_price=price, initial_pct=spec['initial_pct'],
            lines=lines, reservation_date=data['reservation_date'], user=user,
        )
        Sale.objects.filter(pk=sale.pk).update(notify_buyer=False)

        items = list(sale.items.order_by('order'))
        if hold:
            if hold == 'deposito':                # transfirió la separación; el depósito sigue sin confirmar
                self._pay(sale, items[0], account, data['reservation_date'], user, confirm=False)
            return True
        cuotas = [i for i in items if i.kind == 'cuota']
        paid = [i for i in cuotas if i.due_date <= today] if data['paid'] == 'al_dia' else cuotas[:data['paid']]
        to_pay = [i for i in items if i.kind in ('separacion', 'firma') and i.due_date <= today] + paid
        for item in to_pay:
            self._pay(sale, item, account, min(item.due_date, today), user)
        if data['signing_date'] <= today:
            set_promise_signed(sale, data['signing_date'], user=user)
        return True
