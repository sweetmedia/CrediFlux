"""Resumen vivo del índice de configuración: alertas y estado de cada tarjeta.

Cada bloque sensible se recorta por permiso (`billing.view`, `team.view`): quien no lo tiene
recibe `None` y ninguna alerta de ese origen.
"""
from apps.core.crypto import SecretDecryptionError
from apps.users.authz import has_perm
from apps.users.models import Role, User

SECUENCIA_BAJA_UMBRAL = 50


def _decimal(valor):
    return None if valor is None else str(valor)


def _nombre(usuario):
    return usuario.get_full_name().strip() or usuario.email


def _politica(tenant):
    if tenant.late_fee_type == 'percentage':
        mora_valor = _decimal(tenant.late_fee_percentage)
    elif tenant.late_fee_type == 'fixed':
        mora_valor = _decimal(tenant.late_fee_fixed_amount.amount)
    else:
        mora_valor = None
    return {
        'tasa_min': _decimal(tenant.min_interest_rate),
        'tasa_max': _decimal(tenant.max_interest_rate),
        'mora_tipo': tenant.late_fee_type,
        'mora_valor': mora_valor,
        'gracia': tenant.grace_period_days,
        'moneda': tenant.default_currency,
    }


def _alertas_2fa(usuarios_activos):
    alertas = []
    en_riesgo = [
        u for u in usuarios_activos
        if (u.is_tenant_owner or u.role == 'admin') and not u.is_2fa_enabled
    ]
    for u in sorted(en_riesgo, key=lambda u: (not u.is_tenant_owner, _nombre(u).lower())):
        cargo = 'Dueño' if u.is_tenant_owner else 'Administrador'
        alertas.append({
            'tipo': 'sin_2fa',
            'severidad': 'urgente',
            'titulo': f'{_nombre(u)} ({cargo}) no tiene verificación en dos pasos',
            'detalle': 'Sin ella no puede autorizar reversiones de pagos.',
            'href': f'/users/{u.pk}',
        })
    return alertas


def _alertas_secuencias(tenant):
    if tenant.ecf_provider != 'direct':
        return []
    from apps.billing.models import FiscalSequence

    alertas = []
    for seq in FiscalSequence.objects.filter(is_active=True).order_by('prefix', 'range_from'):
        n = seq.available_count
        if n < SECUENCIA_BAJA_UMBRAL:
            alertas.append({
                'tipo': 'secuencia_baja',
                'severidad': 'revisar',
                'titulo': f'Secuencia e-NCF {seq.prefix} por debajo de {SECUENCIA_BAJA_UMBRAL}',
                'detalle': f'Quedan {n}. Hay que pedir un rango nuevo a la DGII.',
                'href': '/billing/sequences',
            })
    return alertas


def _alertas_nexconnect(tenant):
    if tenant.ecf_provider != 'nexconnect':
        return []
    from apps.billing.services.nexconnect.credentials import (
        NexConnectCredentialsError, credentials_for_tenant,
    )

    try:
        is_test_key = credentials_for_tenant(tenant).is_test_key
    except (NexConnectCredentialsError, SecretDecryptionError):
        # Sin key, formato no nxc_ o no descifrable: no hay key utilizable.
        return [{
            'tipo': 'ecf_sin_key',
            'severidad': 'urgente',
            'titulo': 'Falta la API key de NexConnect',
            'detalle': 'Sin ella no se emiten comprobantes.',
            'href': '/settings/ecf',
        }]
    if is_test_key and tenant.dgii_environment == 'ecf':
        return [{
            'tipo': 'ecf_key_prueba',
            'severidad': 'urgente',
            'titulo': 'La key de NexConnect es de pruebas',
            'detalle': 'En producción hace falta una key nxc_live_.',
            'href': '/settings/ecf',
        }]
    return []


def settings_summary(tenant, user):
    ve_billing = has_perm(user, 'billing.view')
    ve_equipo = has_perm(user, 'team.view')

    usuarios = list(User.objects.filter(tenant=tenant, is_active=True)) if ve_equipo else []

    alertas = []
    if ve_equipo:
        alertas += _alertas_2fa(usuarios)
    if ve_billing:
        alertas += _alertas_secuencias(tenant)
        alertas += _alertas_nexconnect(tenant)

    roles = None
    equipo = None
    seguridad = None
    if ve_equipo:
        propios = Role.objects.filter(tenant=tenant)
        roles = {'total': propios.count(), 'propios': propios.filter(is_system=False).count()}
        equipo = {'activos': len(usuarios), 'max_users': tenant.max_users}
        seguridad = {
            'activos': len(usuarios),
            'con_2fa': sum(1 for u in usuarios if u.is_2fa_enabled),
            'require_2fa': tenant.require_2fa,
        }

    return {
        'alertas': alertas,
        'politica': _politica(tenant),
        'organizacion': {'business_name': tenant.business_name, 'tax_id': tenant.tax_id or None},
        'apariencia': {'primary_color': tenant.primary_color or None, 'has_logo': bool(tenant.logo)},
        'canales': {
            'whatsapp': bool(tenant.whatsapp_phone_id and tenant.whatsapp_token),
            'correo': bool(tenant.smtp_host and tenant.smtp_password),
        },
        'ecf': {
            'proveedor': tenant.ecf_provider,
            'ambiente': tenant.dgii_environment,
            'has_api_key': bool(tenant.ecf_provider_api_key),
        } if ve_billing else None,
        'roles': roles,
        'equipo': equipo,
        'seguridad': seguridad,
    }
