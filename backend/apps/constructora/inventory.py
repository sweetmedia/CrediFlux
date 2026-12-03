"""Alta de unidades en bloque: piso × posición, con el precio por piso del proyecto.

Lo usan la API (`buildings/{id}/units/bulk/`) y el comando de datos de demostración.
"""
from django.db import transaction
from djmoney.money import Money

from .models import Building, Unit

MAX_BULK_UNITS = 500


class BulkUnitsError(ValueError):
    """El alta en bloque no procede; el mensaje es para el usuario."""


def bulk_create_units(building, positions, floors=None, user=None) -> dict:
    """Crea `piso × posiciones` unidades en `building`, en una transacción, y salta las que ya existen.

    `positions` es una lista de `(sufijo, tipo de unidad)` con sufijo de dos dígitos; el número de la
    unidad es `f'{piso}{sufijo}'`. Sin `floors` son todos los pisos del edificio. El área sale del tipo
    y el precio de `project.price_for_floor(piso)`. Devuelve `{'created': n, 'skipped': n}`.
    """
    project = building.project
    floors = sorted(set(floors)) if floors else list(range(1, building.floors + 1))
    if not positions:
        raise BulkUnitsError('Indique al menos una posición.')
    if any(piso < 1 or piso > building.floors for piso in floors):
        raise BulkUnitsError(f'Los pisos deben estar entre 1 y {building.floors}, los del edificio.')
    if len(floors) * len(positions) > MAX_BULK_UNITS:
        raise BulkUnitsError(f'Son demasiadas unidades: el máximo por operación es {MAX_BULK_UNITS}.')
    if len({suffix for suffix, _ in positions}) != len(positions):
        raise BulkUnitsError('Hay posiciones repetidas.')
    if any(unit_type.project_id != project.pk for _, unit_type in positions):
        raise BulkUnitsError('Un tipo de unidad es de otro proyecto.')
    if project.base_price is None:
        raise BulkUnitsError('El proyecto no tiene precio base: defínalo antes de crear unidades en bloque.')

    wanted = [(piso, f'{piso}{suffix}', unit_type) for piso in floors for suffix, unit_type in positions]
    with transaction.atomic():
        # El edificio se bloquea: dos altas en bloque simultáneas se ordenan y la segunda salta lo ya creado.
        Building.objects.select_for_update(of=('self',)).get(pk=building.pk)
        existing = set(
            Unit.objects.filter(building=building, number__in=[number for _, number, _ in wanted])
            .values_list('number', flat=True)
        )
        new = [
            Unit(
                building=building, floor=piso, number=number, unit_type=unit_type, area_m2=unit_type.area_m2,
                list_price=Money(project.price_for_floor(piso), project.currency),
                created_by=user, updated_by=user,
            )
            for piso, number, unit_type in wanted if number not in existing
        ]
        # `bulk_create` no llama a `Unit.save`: la moneda ya va puesta arriba, la del proyecto.
        Unit.objects.bulk_create(new)
    return {'created': len(new), 'skipped': len(wanted) - len(new)}
