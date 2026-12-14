"""
Datos de muestra coherentes para la financiera demo.

    python manage.py tenant_command seed_demo_data --schema=demo
    python manage.py tenant_command seed_demo_data --schema=demo --reset   # borra y vuelve a sembrar

`--reset` sólo vale en el tenant `demo` (o con `--no-es-produccion` en una financiera de prueba) y
pide escribir el nombre del schema para confirmar.

Nada se escribe a mano en la BD: cada cliente, préstamo, aprobación, firma, desembolso y pago
pasa por las mismas vistas de la API (serializers, políticas, contrato, cronograma y la
distribución real del pago: mora → interés → capital). Para que el demo tenga historia, cada
paso corre con el reloj de Django (`timezone.now`) puesto en su fecha: el préstamo se desembolsa
hace 95 días y sus cuotas se pagan el día que vencían. Al final la mora se calcula con el mismo
comando diario (`calculate_late_fees`).

Cada pago se registra con el alta de la API, así que sale con su reparto por cuota
(`PaymentAllocation`) y no hace falta correr `backfill_payment_allocations` después.

En el tenant `demo` (o con `--no-es-produccion`) la mora de la financiera queda como en el
prototipo de «Registrar pago»: RD$ 500 fijos por cuota vencida, una sola vez, tras 5 días de gracia.
Con eso el préstamo de Carlos Díaz (45,000 flat 3 %, cuotas 1–2 pagadas, 3–4 vencidas) da
al día 11,200, cuota más vieja 5,600 y saldar 46,600 (42,550 más el interés de las cuotas 6–8,
porque saldar antes cobra completas al menos las primeras 6 cuotas). En otra financiera no se
toca su política.

Para los dashboards de Gerencia y Cobranza hay gestiones de cobro con resultados variados (por
la API, a nombre del usuario que opera): dos promesas que vencen hoy, una rota ayer, una
escalada con una visita fallida después, un préstamo con más de 30 días de atraso y más de 7
sin gestión (el de Carlos Díaz), una cuota que vence hoy, una solicitud por aprobar y pagos en
cada uno de los últimos 6 meses.

Así los números cuadran: lo pagado de cada préstamo es la suma de sus pagos, ninguna cuota está
pagada sin un pago que la cubra y ningún préstamo saldado conserva balance.
"""
import io
import itertools
import secrets
from contextlib import contextmanager
from datetime import datetime, time, timedelta
from decimal import Decimal
from unittest import mock

from dateutil.relativedelta import relativedelta
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.db import connection, transaction
from django.db.models import ProtectedError
from django.http.request import validate_host
from django.utils import timezone
from rest_framework.test import APIRequestFactory, force_authenticate

from apps.audit.middleware import _thread_locals as _audit_locals
from apps.loans.models import Customer, Loan, LoanPayment
from apps.tenants.timezones import use_tenant_timezone

MARCA = 'maria.perez@demo.com'  # si este cliente existe, el demo ya está sembrado
DEMO_SCHEMA = 'demo'  # único tenant que --reset borra sin --no-es-produccion

# Equipo del demo (sin credenciales en el repo: la contraseña del cobrador es aleatoria).
COBRADOR_DEMO = {'email': 'cobrador@demo.com', 'first_name': 'Ramón', 'last_name': 'Cobrador'}
ROL_PROPIO_DEMO = {
    'key': 'supervisor-de-zona', 'name': 'Supervisor de zona', 'base': 'collection_supervisor',
    'description': 'Supervisa a los cobradores de una zona.',
}
SIN_COBRADOR_DEMO = 'francisca.espinal@demo.com'  # el préstamo en mora que queda sin cobrador

DEMO_CUSTOMERS = [
    {
        'first_name': 'María', 'last_name': 'Pérez Gómez',
        'email': 'maria.perez@demo.com', 'phone': '+18095551001',
        'id_type': 'cedula', 'id_number': '001-1234567-8',
        'date_of_birth': '1985-03-15', 'gender': 'F',
        'address_line1': 'Av. Winston Churchill #45', 'city': 'Santo Domingo',
        'state': 'Distrito Nacional', 'postal_code': '10101',
        'employment_status': 'employed', 'employer_name': 'Grupo Ramos',
        'occupation': 'Contadora', 'monthly_income': 65000,
    },
    {
        'first_name': 'Juan Carlos', 'last_name': 'Rodríguez Marte',
        'email': 'jc.rodriguez@demo.com', 'phone': '+18295552002',
        'id_type': 'cedula', 'id_number': '002-1234567-9',
        'date_of_birth': '1990-07-22', 'gender': 'M',
        'address_line1': 'Calle El Sol #12', 'city': 'Santiago',
        'state': 'Santiago', 'postal_code': '51000',
        'employment_status': 'self_employed', 'employer_name': 'Taller Rodríguez',
        'occupation': 'Mecánico', 'monthly_income': 45000,
    },
    {
        'first_name': 'Ana', 'last_name': 'Martínez Santana',
        'email': 'ana.martinez@demo.com', 'phone': '+18495553003',
        'id_type': 'cedula', 'id_number': '003-1234568-0',
        'date_of_birth': '1988-11-03', 'gender': 'F',
        'address_line1': 'Calle Duarte #78', 'city': 'La Vega',
        'state': 'La Vega', 'postal_code': '41000',
        'employment_status': 'employed', 'employer_name': 'Hospital Regional',
        'occupation': 'Enfermera', 'monthly_income': 55000,
    },
    {
        'first_name': 'Pedro', 'last_name': 'García Méndez',
        'email': 'pedro.garcia@demo.com', 'phone': '+18095554004',
        'id_type': 'cedula', 'id_number': '004-1234568-1',
        'date_of_birth': '1978-01-30', 'gender': 'M',
        'address_line1': 'Av. Independencia #234', 'city': 'San Cristóbal',
        'state': 'San Cristóbal', 'postal_code': '91000',
        'employment_status': 'self_employed', 'employer_name': 'Colmado Don Pedro',
        'occupation': 'Comerciante', 'monthly_income': 80000,
    },
    {
        'first_name': 'Luisa', 'last_name': 'De los Santos Reyes',
        'email': 'luisa.santos@demo.com', 'phone': '+18295555005',
        'id_type': 'cedula', 'id_number': '005-1234568-2',
        'date_of_birth': '1992-05-18', 'gender': 'F',
        'address_line1': 'Calle Mella #56', 'city': 'Puerto Plata',
        'state': 'Puerto Plata', 'postal_code': '57000',
        'employment_status': 'employed', 'employer_name': 'Barceló Hotels',
        'occupation': 'Recepcionista', 'monthly_income': 35000,
    },
    {
        'first_name': 'Rafael', 'last_name': 'Peña Castillo',
        'email': 'rafael.pena@demo.com', 'phone': '+18495556006',
        'id_type': 'cedula', 'id_number': '006-1234568-3',
        'date_of_birth': '1982-09-12', 'gender': 'M',
        'address_line1': 'Calle Sánchez #89', 'city': 'San Pedro de Macorís',
        'state': 'San Pedro de Macorís', 'postal_code': '21000',
        'employment_status': 'employed', 'employer_name': 'Central Romana',
        'occupation': 'Ingeniero', 'monthly_income': 95000,
    },
    {
        'first_name': 'Carmen', 'last_name': 'Núñez Feliz',
        'email': 'carmen.nunez@demo.com', 'phone': '+18095557007',
        'id_type': 'cedula', 'id_number': '007-1234568-4',
        'date_of_birth': '1995-12-25', 'gender': 'F',
        'address_line1': 'Av. 27 de Febrero #123', 'city': 'Santo Domingo Este',
        'state': 'Santo Domingo', 'postal_code': '11604',
        'employment_status': 'employed', 'employer_name': 'Claro RD',
        'occupation': 'Ejecutiva de ventas', 'monthly_income': 50000,
    },
    {
        'first_name': 'Miguel', 'last_name': 'Torres Bautista',
        'email': 'miguel.torres@demo.com', 'phone': '+18295558008',
        'id_type': 'cedula', 'id_number': '008-1234568-5',
        'date_of_birth': '1975-06-08', 'gender': 'M',
        'address_line1': 'Calle Principal #45', 'city': 'Higüey',
        'state': 'La Altagracia', 'postal_code': '23000',
        'employment_status': 'self_employed', 'employer_name': 'Transporte Torres',
        'occupation': 'Transportista', 'monthly_income': 70000,
    },
    {
        'first_name': 'Francisca', 'last_name': 'Espinal Vargas',
        'email': 'francisca.espinal@demo.com', 'phone': '+18495559009',
        'id_type': 'cedula', 'id_number': '009-1234568-6',
        'date_of_birth': '1987-04-02', 'gender': 'F',
        'address_line1': 'Calle Las Mercedes #67', 'city': 'Bonao',
        'state': 'Monseñor Nouel', 'postal_code': '42000',
        'employment_status': 'employed', 'employer_name': 'Falconbridge',
        'occupation': 'Administrativa', 'monthly_income': 40000,
    },
    {
        'first_name': 'Roberto', 'last_name': 'Jiménez Rosario',
        'email': 'roberto.jimenez@demo.com', 'phone': '+18095550010',
        'id_type': 'cedula', 'id_number': '010-1234568-7',
        'date_of_birth': '1983-08-20', 'gender': 'M',
        'address_line1': 'Av. Máximo Gómez #156', 'city': 'Santo Domingo',
        'state': 'Distrito Nacional', 'postal_code': '10204',
        'employment_status': 'employed', 'employer_name': 'Banco Popular',
        'occupation': 'Analista financiero', 'monthly_income': 85000,
    },
    {
        'first_name': 'Carlos', 'last_name': 'Díaz Mora',
        'email': 'carlos.diaz@demo.com', 'phone': '+18095550089',
        'id_type': 'cedula', 'id_number': '001-9876543-2',
        'date_of_birth': '1980-10-14', 'gender': 'M',
        'address_line1': 'Calle Respaldo Los Robles #9', 'city': 'Santo Domingo Oeste',
        'state': 'Santo Domingo', 'postal_code': '10901',
        'employment_status': 'self_employed', 'employer_name': 'Repuestos Díaz',
        'occupation': 'Comerciante', 'monthly_income': 42000,
    },
]

# Mora del prototipo de «Registrar pago» (sólo en el demo o con --no-es-produccion).
MORA_DEMO = {
    'late_fee_type': 'fixed',
    'late_fee_fixed_amount': Decimal('500.00'),
    'late_fee_fixed_amount_currency': 'DOP',
    'late_fee_frequency': 'one_time',
    'grace_period_days': 5,
}

# Cartera del demo. `hace` = días desde el desembolso (None: no se desembolsa); `atraso` = en vez
# de `hace`, días de atraso de la primera cuota sin pagar (el desembolso se calcula para eso);
# `meses` = en vez de `hace`, meses desde el desembolso (una cuota vence hoy y una cada mes antes).
# `cuotas_pagadas` = cuotas que se pagan completas el día que vencen; `abono` = pago parcial
# adelantado (días antes de hoy, monto) sobre la cuota siguiente.
DEMO_LOANS = [
    {   # Al día: pagó todas las cuotas vencidas.
        'cliente': 0, 'loan_type': 'personal', 'principal': '150000', 'rate': '5.00',
        'interest_type': 'french', 'term': 12, 'hace': 95, 'cuotas_pagadas': 'vencidas',
        'purpose': 'Remodelación de cocina', 'method': 'bank_transfer',
    },
    {   # En mora: pagó la primera cuota y dejó de pagar.
        'cliente': 1, 'loan_type': 'business', 'principal': '500000', 'rate': '4.00',
        'interest_type': 'german', 'term': 24, 'hace': 100, 'cuotas_pagadas': 1,
        'purpose': 'Compra de herramientas para el taller', 'method': 'cash',
        'garante': {
            'first_name': 'Carlos', 'last_name': 'Medina Fernández',
            'id_type': 'cedula', 'id_number': '402-1234569-9', 'phone': '+18095551234',
            'email': 'carlos.medina@demo.com', 'relationship': 'business_partner',
            'employer_name': 'Ferretería Medina', 'monthly_income': 90000,
            'address': 'Calle Restauración #34', 'city': 'Santiago', 'province': 'Santiago',
        },
    },
    {   # Saldado: seis cuotas pagadas.
        'cliente': 2, 'loan_type': 'personal', 'principal': '75000', 'rate': '6.00',
        'interest_type': 'flat', 'term': 6, 'hace': 200, 'cuotas_pagadas': 'todas',
        'purpose': 'Gastos médicos', 'method': 'mobile_payment',
    },
    {   # Al día con un abono parcial a la próxima cuota.
        'cliente': 3, 'loan_type': 'auto', 'principal': '800000', 'rate': '3.00',
        'interest_type': 'french', 'term': 36, 'hace': 125, 'cuotas_pagadas': 'vencidas',
        'abono': (2, '10000'), 'purpose': 'Camión de reparto', 'method': 'bank_transfer',
    },
    {   # Por aprobar.
        'cliente': 4, 'loan_type': 'personal', 'principal': '50000', 'rate': '5.00',
        'interest_type': 'french', 'term': 6, 'hace': None, 'etapa': 'pending',
        'purpose': 'Inscripción universitaria',
    },
    {   # Aprobado y firmado: por desembolsar.
        'cliente': 5, 'loan_type': 'personal', 'principal': '120000', 'rate': '4.50',
        'interest_type': 'french', 'term': 18, 'hace': None, 'etapa': 'approved',
        'purpose': 'Consolidación de deudas',
    },
    {   # Recién desembolsado, sin cuotas vencidas.
        'cliente': 6, 'loan_type': 'personal', 'principal': '30000', 'rate': '5.00',
        'interest_type': 'french', 'term': 12, 'hace': 10, 'cuotas_pagadas': 0,
        'purpose': 'Equipo de oficina', 'method': 'cash',
    },
    {   # El de «Registrar pago»: cuotas 1–2 pagadas, 3–4 vencidas con mora (la 3, 54 días).
        'cliente': 10, 'loan_type': 'personal', 'principal': '45000', 'rate': '3.00',
        'interest_type': 'flat', 'term': 12, 'atraso': 54, 'cuotas_pagadas': 2,
        'purpose': 'Mercancía para el negocio', 'method': 'cash',
        # Firmado con el pagaré notarial: su SEXTO fija el mínimo de 6 cuotas al saldar.
        'plantilla': 'Pagaré notarial con co-deudor',
    },
    # Los que siguen dan qué gestionar en Cobranza; los de arriba no cambian (las pruebas de
    # punta a punta cobran los de Carlos Díaz y Juan Carlos Rodríguez).
    {   # En mora 12 días: prometió pagar hoy.
        'cliente': 7, 'loan_type': 'business', 'principal': '60000', 'rate': '4.00',
        'interest_type': 'french', 'term': 12, 'atraso': 12, 'cuotas_pagadas': 3,
        'purpose': 'Repuestos para el camión', 'method': 'cash',
    },
    {   # En mora 25 días: no contestó, luego prometió pagar hoy.
        'cliente': 8, 'loan_type': 'personal', 'principal': '35000', 'rate': '3.00',
        'interest_type': 'flat', 'term': 10, 'atraso': 25, 'cuotas_pagadas': 2,
        'purpose': 'Útiles escolares', 'method': 'mobile_payment',
    },
    {   # Al día desde hace 7 meses: un pago cada mes y la cuota 7 vence hoy.
        'cliente': 9, 'loan_type': 'business', 'principal': '200000', 'rate': '3.50',
        'interest_type': 'french', 'term': 18, 'meses': 7, 'cuotas_pagadas': 'vencidas',
        'purpose': 'Mobiliario de la oficina', 'method': 'bank_transfer',
    },
]

# Gestiones de cobro: (cliente, días antes de hoy, tipo, resultado, extra). `promesa` = días
# después de la gestión en que vence lo prometido; `cumplida` = se marca cumplida (True) o
# rota (False) al vencer; sin `cumplida` queda abierta.
DEMO_GESTIONES = [
    # María (al día): prometió pagar su última cuota el día que vencía y cumplió.
    (0, 'ultima_cuota', 'phone_call', 'promise_to_pay', {'promesa': 0, 'cumplida': True,
        'notes': 'Recordatorio de la cuota; paga hoy en la oficina.'}),
    # Juan Carlos (en mora): dificultad económica; luego prometió pagar ayer y no pagó.
    (1, 20, 'phone_call', 'hardship', {'notes': 'Bajaron los trabajos del taller este mes.'}),
    (1, 5, 'phone_call', 'promise_to_pay', {'promesa': 4, 'cumplida': False,
        'notes': 'Promete ponerse al día con lo que cobre esta semana.'}),
    # Carlos Díaz (más de 30 días): se negó, se escaló, y la visita no lo encontró; sin
    # gestión desde hace 10 días.
    (10, 15, 'phone_call', 'refused_to_pay', {'requires_escalation': True,
        'notes': 'Dice que no puede pagar nada hasta nuevo aviso.'}),
    (10, 10, 'home_visit', 'not_reachable', {'notes': 'Nadie en la casa; vecino dice que viaja.'}),
    # Miguel: contestó, prometió pagar hoy.
    (7, 1, 'phone_call', 'promise_to_pay', {'promesa': 1, 'notes': 'Paga mañana al cobrar un flete.'}),
    # Francisca: no contestó; por WhatsApp prometió pagar hoy.
    (8, 6, 'phone_call', 'no_answer', {'notes': 'Timbra y no contesta.'}),
    (8, 2, 'whatsapp', 'promise_to_pay', {'promesa': 2, 'notes': 'Responde que paga en dos días.'}),
]

# PNG mínimo (1×1) como documento de identidad de muestra.
_PNG = bytes.fromhex(
    '89504e470d0a1a0a0000000d4948445200000001000000010806000000'
    '1f15c4890000000d49444154789c63f8ffff3f0005fe02fea7d6a4c50000000049454e44ae426082'
)


class _Api:
    """Llama a las vistas de la API como lo haría la app, autenticado como `user`.

    Se salta el middleware (el tenant se pone en el request) y el throttle; todo lo demás
    — permisos, serializers, políticas, transacciones y señales — es el código de la API.
    """

    def __init__(self, user, tenant):
        self.user = user
        self.tenant = tenant
        # El host del request es un dominio del tenant (las URLs de archivos se arman con él).
        dominios = list(tenant.domains.order_by('-is_primary').values_list('domain', flat=True))
        host = next((d for d in dominios if validate_host(d, settings.ALLOWED_HOSTS)), None)
        if host is None:
            raise CommandError(f'Ningún dominio del tenant ({", ".join(dominios) or "ninguno"}) '
                               f'está en ALLOWED_HOSTS.')
        self.factory = APIRequestFactory(HTTP_HOST=host)

    def __call__(self, viewset, action, method='post', pk=None, data=None, fmt='json'):
        view = viewset.as_view({method: action}, throttle_classes=[])
        request = getattr(self.factory, method)('/api/seed-demo/', data or {}, format=fmt)
        request.tenant = self.tenant
        request.user = self.user  # la bitácora lee el autor del request (AuditMiddleware)
        force_authenticate(request, user=self.user)
        _audit_locals.request = request
        try:
            response = view(request, pk=str(pk)) if pk is not None else view(request)
        finally:
            if hasattr(_audit_locals, 'request'):
                del _audit_locals.request
        if response.status_code >= 400:
            raise CommandError(f'{viewset.__name__}.{action} respondió {response.status_code}: {response.data}')
        return response.data


@contextmanager
def _reloj(dia):
    """Pone el reloj de Django en `dia` (10:00 en la zona activa); cada lectura avanza 1 ms."""
    base = timezone.make_aware(datetime.combine(dia, time(10, 0)), timezone.get_current_timezone())
    pasos = itertools.count()
    with mock.patch('django.utils.timezone.now', side_effect=lambda: base + timedelta(milliseconds=next(pasos))):
        yield


def _dinero(valor):
    return f'{Decimal(valor):.2f}'


class Command(BaseCommand):
    help = 'Siembra datos de muestra coherentes (clientes, préstamos, pagos) con los servicios reales'

    def add_arguments(self, parser):
        parser.add_argument('--reset', action='store_true',
                            help='Borra TODOS los clientes, préstamos y pagos del tenant y vuelve a sembrar')
        parser.add_argument('--no-input', action='store_true', dest='no_input',
                            help='No pedir confirmación para --reset (pruebas; no usar en producción)')
        parser.add_argument('--no-es-produccion', action='store_true', dest='no_es_produccion',
                            help=f'Permite --reset en un tenant que no es «{DEMO_SCHEMA}» '
                                 f'(una financiera de prueba). Nunca en una financiera real.')
        parser.add_argument('--usuario', help='Email del usuario que opera (por defecto, el dueño del tenant)')

    def handle(self, *args, **options):
        tenant = getattr(connection, 'tenant', None)
        if tenant is None or tenant.schema_name == 'public':
            raise CommandError('Corre este comando en el schema de una financiera: '
                               'manage.py tenant_command seed_demo_data --schema=<schema>')

        if options['reset'] and tenant.schema_name != DEMO_SCHEMA and not options['no_es_produccion']:
            raise CommandError(
                f'--reset borra todos los clientes, préstamos y pagos: sólo se permite en el tenant '
                f'«{DEMO_SCHEMA}». «{tenant.schema_name}» no es el demo; si es una financiera de prueba, '
                f'añade --no-es-produccion.'
            )

        if Customer.objects.filter(email=MARCA).exists() and not options['reset']:
            self.stdout.write(self.style.WARNING('El demo ya está sembrado; usa --reset para rehacerlo.'))
            return

        if options['reset'] and not options['no_input']:
            respuesta = input(f'Se borrarán todos los clientes, préstamos y pagos de «{tenant.schema_name}». '
                              f'Escribe el schema para confirmar: ')
            if respuesta.strip() != tenant.schema_name:
                raise CommandError('Cancelado.')

        user = self._usuario(tenant, options.get('usuario'))
        api = _Api(user, tenant)

        with use_tenant_timezone(tenant), transaction.atomic():
            if options['reset']:
                self._borrar()
            es_demo = tenant.schema_name == DEMO_SCHEMA or options['no_es_produccion']
            if es_demo:
                self._mora_demo(tenant)
            self._sembrar(api, tenant)
            if es_demo:
                self._equipo_demo(tenant)

    # ------------------------------------------------------------------ helpers

    def _usuario(self, tenant, email):
        User = get_user_model()
        qs = User.objects.filter(tenant=tenant, is_active=True)
        user = qs.filter(email=email).first() if email else (
            qs.filter(is_tenant_owner=True).first() or qs.filter(role='admin').first()
        )
        if user is None:
            raise CommandError('No hay un usuario activo (dueño o admin) del tenant para operar; usa --usuario.')
        return user

    def _mora_demo(self, tenant):
        # Por queryset: `calculate_late_fees` lee el tenant de la BD y el objeto en memoria
        # (el de la conexión) no cambia.
        type(tenant).objects.filter(pk=tenant.pk).update(**MORA_DEMO)
        self.stdout.write('Mora del demo: RD$ 500 por cuota vencida, tras 5 días de gracia.')

    def _equipo_demo(self, tenant):
        """Un cobrador y un rol propio para probar mora, equipo y roles (sólo en el demo).

        El cobrador entra con una contraseña aleatoria que no se imprime ni se guarda en ningún
        lado: para entrar como él, el dueño se la restablece desde Equipo. Tres de los préstamos
        en mora quedan a su nombre y uno sin cobrador.
        """
        from apps.loans.services.collectors import asignar_cobrador
        from apps.users.models import Role
        from apps.users.models_roles import ensure_system_roles
        from apps.users.permissions_catalog import DEFAULT_ROLE_PERMISSIONS

        ensure_system_roles(tenant)
        Role.objects.update_or_create(
            tenant=tenant, key=ROL_PROPIO_DEMO['key'],
            defaults={
                'name': ROL_PROPIO_DEMO['name'], 'description': ROL_PROPIO_DEMO['description'],
                'is_system': False,
                'permissions': sorted(DEFAULT_ROLE_PERMISSIONS[ROL_PROPIO_DEMO['base']]),
            },
        )

        User = get_user_model()
        cobrador, _ = User.objects.update_or_create(
            email=COBRADOR_DEMO['email'],
            defaults={
                'username': COBRADOR_DEMO['email'], 'first_name': COBRADOR_DEMO['first_name'],
                'last_name': COBRADOR_DEMO['last_name'], 'tenant': tenant, 'role': 'collector',
                'is_active': True, 'is_tenant_owner': False, 'is_superuser': False, 'is_staff': False,
                'email_verified': True,
            },
        )
        cobrador.set_password(secrets.token_urlsafe(24))
        cobrador.save(update_fields=['password', 'password_changed_at'])

        dueno = self._usuario(tenant, None)
        en_mora = list(
            Loan.objects.filter(status='active', payment_schedules__status='overdue')
            .distinct().order_by('-loan_number')
        )
        # El que queda sin cobrador es Francisca: los recorridos de pago cobran a los otros tres.
        asignados = [l for l in en_mora if l.customer.email != SIN_COBRADOR_DEMO][:3]
        asignar_cobrador([l.pk for l in asignados], cobrador, dueno)
        self.stdout.write(f'Cobrador del demo: {cobrador.email} con {len(asignados)} préstamos en mora.')

    def _borrar(self):
        try:
            # Primero los pagos (PROTECT hacia el préstamo); el préstamo arrastra contrato,
            # cuotas, garantes y garantías; el cliente, sus documentos.
            LoanPayment.objects.all().delete()
            Loan.objects.all().delete()
            Customer.objects.all().delete()
        except ProtectedError as exc:
            raise CommandError(f'No se puede borrar: hay registros que dependen de los datos ({exc.args[0]}).')
        self.stdout.write('Datos anteriores borrados.')

    def _sembrar(self, api, tenant):
        from apps.loans.services.contracts import seed_system_templates
        from apps.loans.views import CustomerDocumentViewSet, CustomerViewSet

        seed_system_templates()
        hoy = timezone.localdate()

        self.stdout.write('Clientes…')
        clientes = []
        for i, data in enumerate(DEMO_CUSTOMERS):
            alta = hoy - timedelta(days=240 - i * 3)
            with _reloj(alta):
                c = api(CustomerViewSet, 'create', data={**data, 'country': 'DO'})
                api(CustomerDocumentViewSet, 'create', fmt='multipart', data={
                    'customer': c['id'], 'document_type': 'id_card', 'title': 'Cédula (muestra)',
                    'document_file': SimpleUploadedFile('cedula.png', _PNG, content_type='image/png'),
                })
            clientes.append(c)
            self.stdout.write(f'  ✓ {c["full_name"]}')

        self.stdout.write('Préstamos…')
        for cfg in DEMO_LOANS:
            loan = self._prestamo(api, cfg, clientes[cfg['cliente']], hoy)
            loan.refresh_from_db()
            self.stdout.write(f'  ✓ {loan.loan_number} · {loan.customer.get_full_name()} · {loan.status}')

        # Mora de las cuotas vencidas: el mismo cálculo que corre cada día.
        call_command('calculate_late_fees', tenant=tenant.schema_name, stdout=io.StringIO())

        self.stdout.write('Gestiones de cobro…')
        gestiones = self._gestiones(api, clientes, hoy)

        self.stdout.write(self.style.SUCCESS(
            f'Demo sembrado: {len(clientes)} clientes, {len(DEMO_LOANS)} préstamos, '
            f'{LoanPayment.objects.count()} pagos, {gestiones} gestiones.'
        ))

    def _gestiones(self, api, clientes, hoy):
        """Gestiones de cobro por la API (a nombre del usuario que opera), cada una en su fecha."""
        from apps.loans.models import CollectionContact
        from apps.loans.views import CollectionContactViewSet

        for cliente, hace, tipo, resultado, extra in DEMO_GESTIONES:
            loan = Loan.objects.get(customer_id=clientes[cliente]['id'])
            if hace == 'ultima_cuota':
                ultima = loan.payment_schedules.filter(status='paid').order_by('-due_date').first()
                dia = ultima.due_date
            else:
                dia = hoy - timedelta(days=hace)
            momento = timezone.make_aware(datetime.combine(dia, time(9, 30)))
            data = {
                'loan': str(loan.pk), 'customer': str(loan.customer_id),
                'contact_date': momento.isoformat(), 'contact_type': tipo, 'outcome': resultado,
                'notes': extra['notes'], 'requires_escalation': extra.get('requires_escalation', False),
            }
            promesa = None
            if 'promesa' in extra:
                # Promete la cuota que vence ese día o, si no, la más vieja sin pagar.
                promesa = dia + timedelta(days=extra['promesa'])
                cuota = (loan.payment_schedules.filter(due_date=promesa).first()
                         or loan.payment_schedules.exclude(status='paid').order_by('due_date').first())
                data.update({
                    'promise_date': promesa.isoformat(),
                    'promise_amount': _dinero(cuota.total_amount.amount), 'promise_amount_currency': 'DOP',
                })
            with _reloj(dia):
                api(CollectionContactViewSet, 'create', data=data)
            if 'cumplida' in extra:
                # La respuesta del alta no trae el id: se busca por préstamo y momento.
                gestion = CollectionContact.objects.get(loan=loan, contact_date=momento)
                accion = 'mark_promise_kept' if extra['cumplida'] else 'mark_promise_broken'
                with _reloj(min(promesa + timedelta(days=1), hoy)):
                    api(CollectionContactViewSet, accion, pk=gestion.pk)
        return len(DEMO_GESTIONES)

    def _prestamo(self, api, cfg, cliente, hoy):
        from apps.loans.views import ContractViewSet, GuarantorViewSet, LoanPaymentViewSet, LoanViewSet

        if cfg.get('meses') is not None:
            desembolso = hoy - relativedelta(months=cfg['meses'])
        elif cfg.get('atraso') is not None:
            # La primera cuota sin pagar (la n.º cuotas_pagadas + 1) vence hace `atraso` días.
            desembolso = hoy - timedelta(days=cfg['atraso']) - relativedelta(months=cfg['cuotas_pagadas'] + 1)
        elif cfg['hace'] is not None:
            desembolso = hoy - timedelta(days=cfg['hace'])
        else:
            desembolso = hoy
        solicitud = desembolso - timedelta(days=3)
        payload = {
            'customer': cliente['id'],
            'loan_type': cfg['loan_type'],
            'principal_amount': _dinero(cfg['principal']), 'principal_amount_currency': 'DOP',
            'interest_rate': cfg['rate'],
            'interest_type': cfg['interest_type'],
            'term_months': cfg['term'],
            'payment_frequency': 'monthly',
            'payment_amount': '0.00', 'payment_amount_currency': 'DOP',
            'application_date': solicitud.isoformat(),
            'first_payment_date': (desembolso + relativedelta(months=1)).isoformat(),
            'purpose': cfg['purpose'],
        }
        if cfg.get('plantilla'):
            from apps.loans.models_contracts import ContractTemplate

            payload['contract_template'] = str(
                ContractTemplate.objects.get(name=cfg['plantilla'], is_active=True).pk
            )
        with _reloj(solicitud):
            creado = api(LoanViewSet, 'create', data=payload)
            if cfg.get('garante'):
                api(GuarantorViewSet, 'create', data={**cfg['garante'], 'loan': creado['id']})
        loan = Loan.objects.get(pk=creado['id'])
        if cfg.get('etapa') == 'pending':
            return loan

        with _reloj(solicitud + timedelta(days=1)):
            api(LoanViewSet, 'approve', pk=loan.pk, data={'notes': 'Ingresos verificados.'})
        with _reloj(solicitud + timedelta(days=2)):
            api(ContractViewSet, 'sign_customer', pk=creado['contract']['id'])
        if cfg.get('etapa') == 'approved':
            return loan

        with _reloj(desembolso):
            api(LoanViewSet, 'disburse', pk=loan.pk, data={'disbursement_method': 'bank_transfer'})

        # Pagos: cada cuota el día que vence, por el saldo que le queda (la API reparte).
        cuotas = list(loan.payment_schedules.order_by('installment_number'))
        a_pagar = cfg.get('cuotas_pagadas', 0)
        if a_pagar == 'todas':
            a_pagar = len(cuotas)
        elif a_pagar == 'vencidas':
            a_pagar = sum(1 for c in cuotas if c.due_date < hoy)
        for cuota in cuotas[:a_pagar]:
            cuota.refresh_from_db()
            self._pagar(api, LoanPaymentViewSet, loan, cuota.due_date, cuota.balance.amount, cfg['method'])

        if cfg.get('abono'):
            dias, monto = cfg['abono']
            self._pagar(api, LoanPaymentViewSet, loan, hoy - timedelta(days=dias), Decimal(monto), cfg['method'])
        return loan

    def _pagar(self, api, viewset, loan, dia, monto, metodo):
        with _reloj(dia):
            api(viewset, 'create', data={
                'loan': str(loan.pk),
                'payment_date': dia.isoformat(),
                'amount': _dinero(monto), 'amount_currency': 'DOP',
                'payment_method': metodo,
                'reference_number': f'DEMO-{loan.loan_number[-6:]}-{dia:%m%d}',
                'notes': 'Pago de muestra',
            })
