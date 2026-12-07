"""Cobrador asignado al préstamo (F4a).

Elegible = usuario activo de la financiera cuyo rol concede `collections.mobile` (el dueño y
el superusuario lo tienen todo). La regla es única: la usan la lista de cobradores y la
validación al asignar.
"""
from __future__ import annotations

from django.db import transaction
from django.db.models import Q
from rest_framework.exceptions import ValidationError

from apps.users.models import Role, User

CODIGO_COBRADOR = 'collections.mobile'
MENSAJE_NO_ELEGIBLE = 'El usuario no puede ser cobrador: debe estar activo, ser de esta financiera y tener el permiso de cobrador móvil.'


def cobradores_elegibles(tenant):
    """Usuarios activos de `tenant` cuyo rol concede `collections.mobile`."""
    claves = [
        r.key for r in Role.objects.filter(tenant=tenant).only('key', 'permissions')
        if CODIGO_COBRADOR in (r.permissions or [])
    ]
    return User.objects.filter(tenant=tenant, is_active=True).filter(
        Q(is_tenant_owner=True) | Q(is_superuser=True) | Q(role__in=claves)
    )


def asignar_cobrador(loan_ids, collector, actor, request=None) -> int:
    """Asigna (o quita con `None`) el cobrador de los préstamos. Atómico: si `collector` no es
    elegible o algún id no existe, `ValidationError` y no cambia nada. Devuelve cuántos
    préstamos cambiaron; cada uno queda en AuditLog como `update`."""
    from apps.audit.middleware import get_client_ip, get_user_agent
    from apps.audit.models import AuditLog
    from apps.loans.models import Loan

    ids = list(dict.fromkeys(loan_ids))
    if collector is not None and not cobradores_elegibles(actor.tenant).filter(pk=collector.pk).exists():
        raise ValidationError({'collector_id': MENSAJE_NO_ELEGIBLE})

    cambiados = 0
    with transaction.atomic():
        loans = list(Loan.objects.select_for_update().filter(pk__in=ids).order_by('pk'))
        if len(loans) != len(ids):
            raise ValidationError({'loan_ids': 'Algún préstamo no existe.'})
        nuevo_id = collector.pk if collector else None
        for loan in loans:
            if loan.collector_id == nuevo_id:
                continue
            anterior = loan.collector_id
            Loan.objects.filter(pk=loan.pk).update(collector=collector)
            cambiados += 1
            AuditLog.log(
                tenant=actor.tenant, user=actor, action='update', model_name='Loan',
                object_id=loan.id, object_repr=str(loan.loan_number),
                changes={'collector': {'old': anterior, 'new': nuevo_id}},
                ip_address=get_client_ip(request) if request else None,
                user_agent=get_user_agent(request) if request else None,
            )
    return cambiados
