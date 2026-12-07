"""Validación de archivos subidos (planos y fotos) de la constructora."""
import os

from rest_framework import serializers

MB = 1024 * 1024
RULES = {
    'plano': {'ext': ('pdf', 'png', 'jpg', 'jpeg', 'webp'), 'max': 10 * MB, 'label': 'El plano'},
    'comprobante': {
        'ext': ('pdf', 'png', 'jpg', 'jpeg', 'webp'), 'max': 10 * MB, 'label': 'El comprobante',
    },
    'foto': {'ext': ('png', 'jpg', 'jpeg', 'webp'), 'max': 5 * MB, 'label': 'La foto'},
}


def validate_upload(file, *, kind: str) -> None:
    """Valida extensión, tamaño y (en PDF) la firma `%PDF`. Lanza `serializers.ValidationError`.

    `kind='plano'`: pdf, png, jpg, jpeg, webp, máx. 10 MB. `kind='foto'`: png, jpg, jpeg, webp, máx. 5 MB.
    `kind='comprobante'`: como el plano (pdf, png, jpg, jpeg, webp, máx. 10 MB).
    """
    rule = RULES[kind]
    if not file:
        return
    name = getattr(file, 'name', '') or ''
    ext = os.path.splitext(name)[1].lower().lstrip('.')
    if ext not in rule['ext']:
        raise serializers.ValidationError(
            f"{rule['label']} debe ser un archivo {', '.join(rule['ext'])} (no .{ext or 'sin extensión'})."
        )
    size = getattr(file, 'size', None)
    if size is not None and size > rule['max']:
        raise serializers.ValidationError(f"{rule['label']} no puede pasar de {rule['max'] // MB} MB.")
    if ext == 'pdf':
        head = file.read(4)
        file.seek(0)
        if head != b'%PDF':
            raise serializers.ValidationError('El archivo no es un PDF válido.')
