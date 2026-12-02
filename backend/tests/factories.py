"""Fábricas factory_boy compartidas por la suite.

Las fábricas NO activan schemas: úsalas desde un test que ya tenga el
schema correcto (fixture `tenant_schema` o `public_schema`).
"""

from decimal import Decimal

import factory
from django.contrib.auth import get_user_model
from djmoney.money import Money


class UserFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = get_user_model()
        django_get_or_create = ("email",)

    email = factory.Sequence(lambda n: f"usuario{n}@crediflux.test")
    username = factory.Sequence(lambda n: f"usuario{n}")
    first_name = factory.Faker("first_name", locale="es_ES")
    last_name = factory.Faker("last_name", locale="es_ES")
    role = "viewer"
    is_active = True
    password = factory.django.Password("clave-de-prueba-123")


class ProjectFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = "constructora.Project"

    name = factory.Sequence(lambda n: f"Proyecto {n}")
    code = factory.Sequence(lambda n: f"PRJ{n}")
    currency = "USD"


class BuildingFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = "constructora.Building"

    project = factory.SubFactory(ProjectFactory)
    name = factory.Sequence(lambda n: f"Torre {n}")
    floors = 10


class UnitTypeFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = "constructora.UnitType"

    project = factory.SubFactory(ProjectFactory)
    name = factory.Sequence(lambda n: f"Tipo {n}")
    area_m2 = "85.50"
    bedrooms = 2
    bathrooms = "2.0"


class UnitFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = "constructora.Unit"

    building = factory.SubFactory(BuildingFactory)
    unit_type = factory.SubFactory(
        UnitTypeFactory, project=factory.SelfAttribute("..building.project")
    )
    floor = 1
    number = factory.Sequence(lambda n: f"{100 + n}")
    area_m2 = "85.50"
    list_price = 120000


class LeadFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = "constructora.Lead"

    project = factory.SubFactory(ProjectFactory)
    name = factory.Sequence(lambda n: f"Prospecto {n}")
    phone = factory.Sequence(lambda n: f"809-555-{n % 10000:04d}")
    source = "web"


class CommissionFactory(factory.django.DjangoModelFactory):
    """Comisión suelta para una venta ya creada: `CommissionFactory(sale=venta)`.

    Lo normal es que nazca con la venta (proyecto con `commission_enabled`); ésta sirve para
    preparar estados a mano en tests.
    """

    class Meta:
        model = "constructora.Commission"

    seller = factory.SelfAttribute("sale.seller")
    kind = "porcentaje"
    value = "2.00"
    base = factory.SelfAttribute("sale.agreed_price")
    amount = factory.LazyAttribute(
        lambda o: Money(
            (o.sale.agreed_price.amount * Decimal(o.value) / 100).quantize(Decimal("0.01")),
            o.sale.currency,
        )
    )
    earned_on = "al_firmar"
    status = "pendiente"


class CustomerFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = "loans.Customer"

    first_name = factory.Faker("first_name", locale="es_ES")
    last_name = factory.Faker("last_name", locale="es_ES")
    date_of_birth = "1990-01-01"
    gender = "F"
    email = factory.Sequence(lambda n: f"cliente{n}@crediflux.test")
    phone = "+18095550000"
    address_line1 = "Calle 1"
    city = "Santo Domingo"
    state = "DN"
    postal_code = "10101"
    id_type = "cedula"
    id_number = factory.Sequence(lambda n: f"402-{n:07d}-0")
    employment_status = "employed"
