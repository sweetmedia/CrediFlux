"""Utilidades reutilizables para serializers."""

from collections.abc import Mapping

from rest_framework import serializers

_BLANKABLE = (
    serializers.DateField,
    serializers.DateTimeField,
    serializers.DecimalField,
    serializers.IntegerField,
    serializers.FloatField,
)


class BlankAsNullMixin:
    """Los formularios mandan "" en fechas y números opcionales.

    En los campos no requeridos de tipo fecha, decimal, entero o dinero, un ""
    se trata como «no enviado»: pasa a None si el campo admite nulo y, si no lo
    admite, se omite para que rija el valor por defecto del modelo.
    """

    def to_internal_value(self, data):
        if isinstance(data, Mapping):
            blanks = [
                name
                for name, field in self.fields.items()
                if not field.read_only
                and not field.required
                and isinstance(field, _BLANKABLE)
                and name in data
                and data[name] == ''
            ]
            if blanks:
                data = data.copy()
                for name in blanks:
                    if self.fields[name].allow_null:
                        data[name] = None
                    else:
                        data.pop(name)
        return super().to_internal_value(data)
