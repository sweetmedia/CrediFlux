"""Fábricas factory_boy compartidas por la suite.

Las fábricas NO activan schemas: úsalas desde un test que ya tenga el
schema correcto (fixture `tenant_schema` o `public_schema`).
"""

import factory
from django.contrib.auth import get_user_model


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
