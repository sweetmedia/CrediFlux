"""
Serializers for user authentication and management
"""
import logging

from rest_framework import serializers
from django.contrib.auth import get_user_model
from django.contrib.auth.tokens import default_token_generator
from django.utils.encoding import force_bytes, force_str
from django.utils.http import urlsafe_base64_encode, urlsafe_base64_decode
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.core.mail import send_mail
from django.conf import settings
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.serializers import TokenRefreshSerializer
from rest_framework_simplejwt.settings import api_settings as jwt_settings

from apps.core.admin_mixins import is_platform_admin
from apps.core.media import SignedFilesModelSerializer
from apps.core.permissions import user_matches_tenant
from . import lockout
from .authentication import token_revoked
from .authz import (
    codigo_que_falta, denegar, exigir_gestion, has_perm, invalidate_permissions, puede_dar_admin,
    puede_gestionar, user_permissions,
)
from .models_roles import Role
from .tokens import (
    PWD_TS_CLAIM,
    email_verification_token,
    issue_tokens,
    password_timestamp,
    revoke_user_credentials,
)
from dj_rest_auth.serializers import LoginSerializer as BaseLoginSerializer

User = get_user_model()
logger = logging.getLogger(__name__)


# ============================================================================
# AUTHENTICATION - TENANT-AWARE LOGIN
# ============================================================================

class TenantAwareLoginSerializer(BaseLoginSerializer):
    """
    Custom login serializer that validates user belongs to the current tenant.

    This prevents users from one tenant logging into another tenant's domain.
    Example: A user from caproinsa.localhost cannot login to amsfin.localhost
    """

    def validate(self, attrs):
        """
        Validate credentials and ensure user belongs to current tenant.
        """
        # Cuenta el intento y aplica el límite por cuenta y por IP antes de validar credenciales
        request = self.context.get('request')
        login_id = attrs.get('email') or attrs.get('username') or ''
        lockout.check_and_count(login_id, request)

        # First, validate credentials using parent class
        attrs = super().validate(attrs)
        lockout.reset(login_id, request)

        # Get authenticated user
        user = attrs.get('user')

        # Get current tenant from request
        current_tenant = getattr(request, 'tenant', None)

        # Superusers with no tenant can access any domain (system admins)
        if is_platform_admin(user):
            return attrs

        # Validate user belongs to current tenant
        if current_tenant and user.tenant != current_tenant:
            raise serializers.ValidationError(
                "Invalid credentials for this organization. "
                "Please ensure you are using the correct login portal."
            )

        # If no tenant in request (public schema), only allow system admins
        if not current_tenant and user.tenant is not None:
            raise serializers.ValidationError(
                "Invalid credentials for this portal. "
                "Please use your organization's specific domain."
            )

        return attrs


class UserSerializer(SignedFilesModelSerializer):
    """Basic user serializer for displaying user information"""
    full_name = serializers.CharField(source='get_full_name', read_only=True)
    tenant_name = serializers.CharField(read_only=True)
    # Sólo del usuario actual (perfil y login): el equipo usa TeamMemberListSerializer, sin esto.
    permissions = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            'id', 'email', 'username', 'first_name', 'last_name', 'full_name',
            'phone', 'avatar', 'bio', 'job_title', 'department', 'role',
            'tenant', 'tenant_name', 'is_tenant_owner', 'is_staff',
            'is_superuser', 'email_verified', 'receive_notifications',
            'is_2fa_enabled', 'created_at', 'last_login_at', 'permissions',
        ]
        read_only_fields = [
            'id', 'email', 'username', 'role', 'tenant', 'is_tenant_owner',
            'is_staff', 'is_superuser', 'email_verified', 'is_2fa_enabled',
            'created_at', 'last_login_at'
        ]

    def get_permissions(self, obj):
        return sorted(user_permissions(obj))


def _frontend_url_for(user):
    """URL del frontend para los enlaces del usuario: la de su tenant (por su Domain) o FRONTEND_URL."""
    if user.tenant_id:
        from apps.tenants.links import tenant_frontend_url
        return tenant_frontend_url(user.tenant)
    return getattr(settings, 'FRONTEND_URL', 'http://localhost:3000')


def user_on_request_host(user, request):
    """True si el usuario puede canjear un token en el host de `request`.

    Usuario de tenant: `user_matches_tenant` (activo, su tenant activo y es el del host).
    Usuario sin tenant, también el superusuario de plataforma: sólo en el host público (sus
    enlaces van a FRONTEND_URL). No se cambia `user_matches_tenant`, que da al admin de
    plataforma acceso a cualquier host para el admin. Inactivo: nunca.

    Es la única regla de host para canjear un enlace: la usan los confirm de reset y verificación
    (`_token_user`) y la confirmación de correo de allauth (`CustomConfirmEmailView`).
    """
    tenant = getattr(request, 'tenant', None)
    if user.tenant_id is None:
        return user.is_active and (tenant is None or tenant.schema_name == 'public')
    return user_matches_tenant(user, tenant)


def _token_user(uid, request):
    """Usuario del `uid` si existe y pertenece al tenant del host; None en cualquier otro caso.

    Se decide antes de mirar el token: uid inválido, usuario inexistente y host ajeno dan el
    mismo error que un token inválido (sin oráculo de existencia ni de tenant).
    """
    try:
        user = User.objects.select_related('tenant').get(pk=force_str(urlsafe_base64_decode(uid)))
    except (TypeError, ValueError, OverflowError, User.DoesNotExist):
        return None
    return user if user_on_request_host(user, request) else None


def _active_users_with_email(email):
    """Usuarios activos con ese correo (búsqueda exacta), para los envíos de enlaces.

    `email` es único en la tabla, así que hay como mucho uno; quien lo usa itera (nunca `get()`)
    para que una tabla con duplicados no dé `MultipleObjectsReturned` ni elija a ciegas.
    """
    return User.objects.select_related('tenant').filter(email=email, is_active=True)


def _recipient_on_host(candidates, request):
    """Primer candidato que pasa `user_on_request_host` en el host de `request`; None si ninguno.

    Sin request no hay host contra el que comprobar: no hay destinatario (sin esta guarda,
    `user_on_request_host` dejaría pasar a todo usuario sin tenant).
    """
    if request is None:
        return None
    return next((u for u in candidates if user_on_request_host(u, request)), None)


def _send_with_cooldown(prefix, user, seconds, send):
    """Enfriamiento silencioso por destinatario: llama a `send(user)` si no se le envió nada en
    los últimos `seconds` segundos, aunque se roten IPs.

    La clave se toma antes de enviar (`cache.add` es atómico: dos peticiones a la vez no envían
    dos correos) y sólo con un destinatario real. Si el envío falla (`send_mail` con
    `fail_silently=True` devuelve 0, o hay excepción) se libera, para que un fallo de SMTP no
    bloquee el siguiente intento. Sólo un 0 explícito cuenta como fallo: un backend que devuelve
    `None` conserva el enfriamiento.

    Cualquier excepción del envío (un backend de terceros, un error al armar el mensaje) se
    registra y no sale de aquí: si llegara a la vista daría un 500 sólo cuando la cuenta existe
    en este host. La respuesta no cambia.

    Se registra sólo el tipo de la excepción, sin traceback ni su texto: los frames de `send`
    guardan el enlace con el token vivo, y un traceback con variables locales (Sentry) lo
    publicaría.
    """
    key = f'{prefix}:{user.pk}'
    if not cache.add(key, 1, seconds):
        return
    try:
        sent = send(user)
    except Exception as exc:
        logger.error('Fallo al enviar el correo (%s) al usuario %s: %s', prefix, user.pk, type(exc).__name__)
        sent = 0
    if sent == 0:
        cache.delete(key)


# ============================================================================
# EMAIL VERIFICATION
# ============================================================================

VERIFICATION_SEND_MESSAGE = (
    'If an account with this email needs verification, a verification link has been sent.'
)


def _verification_candidates(email):
    """Usuarios activos y sin verificar con ese correo (búsqueda exacta, como la del reset)."""
    return _active_users_with_email(email).filter(email_verified=False)


class EmailVerificationSendSerializer(serializers.Serializer):
    """Pide el enlace de verificación sin oráculo de cuentas.

    Cualquier correo con formato válido recibe la misma respuesta. Sólo se envía el enlace a un
    usuario activo, sin verificar y que pasa `user_on_request_host` en el host de la petición
    (la misma regla que el canje): un usuario de tenant lo pide desde el host de su tenant y uno
    sin tenant, desde el público. Necesita `request` en el contexto.
    """
    email = serializers.EmailField(required=True)

    def save(self):
        """Envía el enlace si hay un destinatario válido; la respuesta es siempre la misma."""
        # Sin request no hay destinatario (ver `_recipient_on_host`): no se envía nada.
        user = _recipient_on_host(
            _verification_candidates(self.validated_data['email']), self.context.get('request'),
        )
        if user is not None:
            _send_with_cooldown(
                'verify_email_send_cooldown', user, settings.VERIFY_EMAIL_SEND_COOLDOWN, self._send,
            )
        return {'message': VERIFICATION_SEND_MESSAGE}

    def _send(self, user):
        """Genera el token de verificación y envía el correo; devuelve `send_mail` (0 si falló)."""
        token = email_verification_token.make_token(user)
        uid = urlsafe_base64_encode(force_bytes(user.pk))

        # Host del dominio del tenant (nunca su schema_name); sin tenant, FRONTEND_URL.
        frontend_url = _frontend_url_for(user)

        verification_url = f"{frontend_url}/verify-email?uid={uid}&token={token}"

        # Send email
        subject = 'Verify your email - CrediFlux'
        message = f"""
        Hello {user.get_full_name()},

        Please click the link below to verify your email address:

        {verification_url}

        If you did not create an account, please ignore this email.

        Best regards,
        The CrediFlux Team
        """

        return send_mail(
            subject,
            message,
            settings.DEFAULT_FROM_EMAIL,
            [user.email],
            # Un fallo de SMTP no puede dar un 500 sólo cuando la cuenta existe.
            fail_silently=True,
        )


class EmailVerificationConfirmSerializer(serializers.Serializer):
    """Serializer to verify email with token"""
    uid = serializers.CharField(required=True)
    token = serializers.CharField(required=True)

    def validate(self, attrs):
        """Validate token and uid"""
        # uid inválido, usuario de otro tenant y token inválido: el mismo error.
        # `email_verified` está en el hash del token: uno ya usado (correo verificado) también
        # da este error, así que no hay rama aparte de "ya verificado".
        user = _token_user(attrs['uid'], self.context.get('request'))
        if user is None or not email_verification_token.check_token(user, attrs['token']):
            raise serializers.ValidationError({
                'token': 'Invalid or expired verification token.'
            })

        attrs['user'] = user
        return attrs

    def save(self):
        """Mark email as verified"""
        user = self.validated_data['user']
        user.email_verified = True
        user.save(update_fields=['email_verified'])

        return {
            'message': 'Email verified successfully.',
            'email': user.email,
            'email_verified': True,
        }


# ============================================================================
# PASSWORD RESET
# ============================================================================

PASSWORD_RESET_REQUEST_MESSAGE = (
    'If an account exists with this email, a password reset link has been sent.'
)


class PasswordResetRequestSerializer(serializers.Serializer):
    """Pide el enlace de reset sin oráculo de cuentas (como `EmailVerificationSendSerializer`).

    Cualquier correo con formato válido recibe la misma respuesta. Sólo se envía el enlace a un
    usuario activo que pasa `user_on_request_host` en el host de la petición (la misma regla que
    el canje): un usuario de tenant lo pide desde el host de su tenant y uno sin tenant, desde el
    público. Necesita `request` en el contexto; sin él no se envía nada.
    """
    email = serializers.EmailField(required=True)

    def save(self):
        """Envía el enlace si hay un destinatario válido; la respuesta es siempre la misma."""
        user = _recipient_on_host(
            _active_users_with_email(self.validated_data['email']), self.context.get('request'),
        )
        if user is not None:
            _send_with_cooldown(
                'password_reset_request_cooldown', user, settings.PASSWORD_RESET_REQUEST_COOLDOWN,
                self._send,
            )
        return {'message': PASSWORD_RESET_REQUEST_MESSAGE}

    def _send(self, user):
        """Genera el token de reset y envía el correo; devuelve `send_mail` (0 si falló)."""
        token = default_token_generator.make_token(user)
        uid = urlsafe_base64_encode(force_bytes(user.pk))

        # Host del dominio del tenant (nunca su schema_name); sin tenant, FRONTEND_URL.
        frontend_url = _frontend_url_for(user)

        reset_url = f"{frontend_url}/reset-password?uid={uid}&token={token}"

        # Send email
        subject = 'Reset your password - CrediFlux'
        message = f"""
        Hello {user.get_full_name()},

        You requested to reset your password. Click the link below to create a new password:

        {reset_url}

        If you did not request a password reset, please ignore this email.

        This link will expire in 24 hours.

        Best regards,
        The CrediFlux Team
        """

        return send_mail(
            subject,
            message,
            settings.DEFAULT_FROM_EMAIL,
            [user.email],
            # Un fallo de SMTP no puede dar un 500 sólo cuando la cuenta existe.
            fail_silently=True,
        )


class PasswordResetConfirmSerializer(serializers.Serializer):
    """Serializer to confirm password reset with new password"""
    uid = serializers.CharField(required=True)
    token = serializers.CharField(required=True)
    new_password = serializers.CharField(
        required=True,
        write_only=True,
        min_length=8,
        style={'input_type': 'password'}
    )
    confirm_password = serializers.CharField(
        required=True,
        write_only=True,
        min_length=8,
        style={'input_type': 'password'}
    )

    class Meta:
        ref_name = 'CustomPasswordResetConfirm'

    def validate(self, attrs):
        """Validate token, uid, and password match"""
        # Check passwords match
        if attrs['new_password'] != attrs['confirm_password']:
            raise serializers.ValidationError({
                'confirm_password': 'Passwords do not match.'
            })

        # uid inválido, usuario de otro tenant y token inválido: el mismo error.
        user = _token_user(attrs['uid'], self.context.get('request'))
        if user is None or not default_token_generator.check_token(user, attrs['token']):
            raise serializers.ValidationError({
                'token': 'Invalid or expired reset token.'
            })

        # Un usuario inactivo ya no llega aquí: _token_user lo rechaza con el error genérico.

        try:
            lockout.validate_strength(attrs['new_password'], user=user)
        except serializers.ValidationError as exc:
            raise serializers.ValidationError({'new_password': exc.detail})

        attrs['user'] = user
        return attrs

    def save(self):
        """Set new password"""
        user = self.validated_data['user']
        new_password = self.validated_data['new_password']

        user.set_password(new_password)
        user.save()
        revoke_user_credentials(user)

        return {
            'message': 'Password has been reset successfully. You can now login with your new password.',
            'email': user.email,
        }


# ============================================================================
# TOKEN REFRESH
# ============================================================================

class TenantAwareTokenRefreshSerializer(TokenRefreshSerializer):
    """Refresh que exige que la credencial siga vigente en el tenant del host.

    Rechaza (401 `token_revoked`) si el usuario no existe o está inactivo, si
    `pwd_ts` falta o no coincide con `password_changed_at`, o si el usuario no
    puede operar en `request.tenant`. Rota siempre: el refresh usado queda en
    lista negra y se emite un par nuevo con `issue_tokens`. Responde con la
    misma forma que simplejwt (`access`, `refresh`).
    """

    def validate(self, attrs):
        # Firma, expiración y lista negra (TokenError -> 401 en la vista).
        refresh = self.token_class(attrs['refresh'])

        user = User.objects.select_related('tenant').filter(
            **{jwt_settings.USER_ID_FIELD: refresh.get(jwt_settings.USER_ID_CLAIM)}
        ).first()
        request = self.context.get('request')
        if (
            user is None
            or not user.is_active
            or PWD_TS_CLAIM not in refresh
            or refresh[PWD_TS_CLAIM] != password_timestamp(user)
            or not user_matches_tenant(user, getattr(request, 'tenant', None))
        ):
            raise token_revoked()

        refresh.blacklist()
        new_refresh = issue_tokens(user)
        return {'access': str(new_refresh.access_token), 'refresh': str(new_refresh)}


# ============================================================================
# LOGOUT
# ============================================================================

class LogoutSerializer(serializers.Serializer):
    """Serializer to logout user by blacklisting refresh token"""
    refresh_token = serializers.CharField(required=True)

    def validate_refresh_token(self, value):
        """Validate that refresh token is valid"""
        try:
            token = RefreshToken(value)
            # Try to blacklist (will raise error if invalid)
            return value
        except TokenError as e:
            raise serializers.ValidationError(f"Invalid or expired token: {str(e)}")

    def save(self):
        """Blacklist the refresh token"""
        try:
            token = RefreshToken(self.validated_data['refresh_token'])
            token.blacklist()

            return {
                'message': 'Successfully logged out.',
            }
        except Exception as e:
            raise serializers.ValidationError(f"Failed to logout: {str(e)}")


# ============================================================================
# PROFILE MANAGEMENT
# ============================================================================

class ProfileUpdateSerializer(SignedFilesModelSerializer):
    """Serializer to update user profile"""

    class Meta:
        model = User
        fields = [
            'first_name', 'last_name', 'phone', 'avatar',
            'bio', 'job_title', 'department', 'receive_notifications'
        ]

    def validate_phone(self, value):
        """Validate phone number format"""
        # PhoneNumberField handles validation automatically
        # Just return the value, Django will handle the conversion
        return value


class PasswordChangeSerializer(serializers.Serializer):
    """Serializer to change password (when user is logged in)"""
    current_password = serializers.CharField(
        required=True,
        write_only=True,
        style={'input_type': 'password'}
    )
    new_password = serializers.CharField(
        required=True,
        write_only=True,
        min_length=8,
        style={'input_type': 'password'}
    )
    confirm_password = serializers.CharField(
        required=True,
        write_only=True,
        min_length=8,
        style={'input_type': 'password'}
    )

    class Meta:
        ref_name = 'CustomPasswordChange'

    def validate(self, attrs):
        """Validate passwords"""
        # Check new passwords match
        if attrs['new_password'] != attrs['confirm_password']:
            raise serializers.ValidationError({
                'confirm_password': 'Passwords do not match.'
            })

        # Check current password
        user = self.context['request'].user
        if not lockout.check_reauth_password(user, attrs['current_password']):
            raise serializers.ValidationError({
                'current_password': 'Current password is incorrect.'
            })

        # Check new password is different
        if attrs['current_password'] == attrs['new_password']:
            raise serializers.ValidationError({
                'new_password': 'New password must be different from current password.'
            })

        try:
            lockout.validate_strength(attrs['new_password'], user=user)
        except serializers.ValidationError as exc:
            raise serializers.ValidationError({'new_password': exc.detail})

        return attrs

    def save(self):
        """Update password"""
        user = self.context['request'].user
        new_password = self.validated_data['new_password']

        user.set_password(new_password)
        user.save()
        revoke_user_credentials(user)

        return {
            'message': 'Password changed successfully.',
        }


# ============================================================================
# TEAM MANAGEMENT
# ============================================================================

ROL_INEXISTENTE = 'El rol no existe en esta financiera.'
CORREO_DUPLICADO = 'Ya existe un usuario con este correo.'


def _usuario_libre(base):
    """`base` (el correo) como nombre de usuario; si ya está tomado, `base-2`, `base-3`…"""
    max_len = User._meta.get_field('username').max_length
    candidato, n = base[:max_len], 1
    while User.objects.filter(username=candidato).exists():
        n += 1
        sufijo = f'-{n}'
        candidato = f'{base[:max_len - len(sufijo)]}{sufijo}'
    return candidato
ROL_DEL_DUENO = 'No se puede cambiar el rol del dueño de la financiera.'
SOLO_DUENO_DA_ADMIN = 'Sólo el dueño de la financiera puede asignar el rol de administrador.'


def validar_asignacion_de_rol(actor, tenant_id, key, destino_es_dueno=False):
    """Reglas para dar el rol `key` a un usuario de la financiera `tenant_id` (D6).

    En orden: exige team.assign_roles (403); el rol del dueño no cambia (400); el rol debe
    existir en ESA financiera, de sistema o propio (400); `admin` sólo lo da el dueño o el
    superusuario (R4, 400); y nadie da un rol con códigos que él no tiene (403 con el primero
    que le falta). Quien llama decide cuándo hay asignación (alta con rol explícito o cambio).
    """
    if not has_perm(actor, 'team.assign_roles'):
        denegar('team.assign_roles')
    if destino_es_dueno:
        raise serializers.ValidationError(ROL_DEL_DUENO)
    role = Role.objects.filter(tenant_id=tenant_id, key=key).first() if tenant_id else None
    if role is None:
        raise serializers.ValidationError(ROL_INEXISTENTE)
    if key == 'admin' and not puede_dar_admin(actor):
        raise serializers.ValidationError(SOLO_DUENO_DA_ADMIN)
    falta = codigo_que_falta(actor, role.permissions)
    if falta:
        denegar(falta)
    return key


class TeamMemberCreateSerializer(serializers.ModelSerializer):
    """Serializer for tenant owners to create staff users"""
    password = serializers.CharField(
        required=True,
        write_only=True,
        min_length=8,
        style={'input_type': 'password'}
    )

    class Meta:
        model = User
        fields = [
            'email', 'username', 'first_name', 'last_name', 'phone',
            'password', 'role', 'job_title', 'department'
        ]
        # La unicidad la validan validate_email/validate_username, con mensaje en español.
        # Sin «Usuario», el alta usa el correo (ver create).
        extra_kwargs = {
            'email': {'validators': []},
            'username': {'validators': [], 'required': False, 'allow_blank': True},
        }

    def validate_email(self, value):
        """Validate email is unique (sin distinguir mayúsculas)"""
        if User.objects.filter(email__iexact=value).exists():
            raise serializers.ValidationError(CORREO_DUPLICADO)
        return value

    def validate_username(self, value):
        """Validate username is unique"""
        if value and User.objects.filter(username=value).exists():
            raise serializers.ValidationError("Ya existe un usuario con este nombre de usuario.")
        return value

    def validate_role(self, value):
        """Un rol explícito en el alta es una asignación; sin rol queda `viewer` (team.create basta)."""
        tenant = self.context.get('tenant') or self.context['request'].user.tenant
        return validar_asignacion_de_rol(
            self.context['request'].user, getattr(tenant, 'pk', None), value
        )

    def validate_password(self, value):
        """Aplica los validadores de fortaleza de contraseña."""
        data = self.initial_data
        candidate = User(
            email=data.get('email', ''),
            username=data.get('username', ''),
            first_name=data.get('first_name', ''),
            last_name=data.get('last_name', ''),
        )
        lockout.validate_strength(value, user=candidate)
        return value

    def validate(self, attrs):
        """Respeta el cupo de usuarios activos del plan (Tenant.max_users)."""
        tenant = self.context.get('tenant') or self.context['request'].user.tenant
        if tenant is not None:
            active_users = User.objects.filter(tenant=tenant, is_active=True).count()
            if active_users >= tenant.max_users:
                raise serializers.ValidationError('Límite de usuarios del plan alcanzado.')
        return attrs

    def create(self, validated_data):
        """Create new staff user"""
        password = validated_data.pop('password')
        request_user = self.context['request'].user

        # Set tenant from request user
        validated_data['tenant'] = request_user.tenant
        validated_data['is_tenant_owner'] = False
        validated_data['is_staff'] = True  # Allow access to admin panel
        validated_data['email_verified'] = False  # Require email verification

        if not validated_data.get('username'):
            validated_data['username'] = _usuario_libre(validated_data['email'])

        # Create user. Una carrera con otra alta del mismo correo choca con la unicidad de la BD.
        try:
            with transaction.atomic():
                user = User.objects.create_user(password=password, **validated_data)
        except IntegrityError:
            raise serializers.ValidationError({'email': [CORREO_DUPLICADO]})

        return user


class TeamMemberUpdateSerializer(serializers.ModelSerializer):
    """Serializer for updating team member information"""

    class Meta:
        model = User
        fields = [
            'first_name', 'last_name', 'phone', 'role',
            'job_title', 'department', 'is_active'
        ]

    def validate_role(self, value):
        """Mandar el rol que ya tiene no es asignar (basta team.edit); cambiarlo, sí."""
        instance = self.instance
        if value == instance.role:
            return value
        return validar_asignacion_de_rol(
            self.context['request'].user, instance.tenant_id, value,
            destino_es_dueno=instance.is_tenant_owner,
        )

    def validate(self, attrs):
        """Tras validar los campos: sólo se edita a quien no tiene más permisos que uno (D6)."""
        exigir_gestion(self.context['request'].user, self.instance)
        return attrs

    def update(self, instance, validated_data):
        instance = super().update(instance, validated_data)
        if 'role' in validated_data:
            # El memo de permisos de las instancias en memoria ya no vale (D6).
            invalidate_permissions(instance)
            actor = self.context['request'].user
            if getattr(actor, 'pk', None) == instance.pk:
                invalidate_permissions(actor)
        return instance

    def validate_is_active(self, value):
        """Validate deactivation"""
        instance = self.instance

        # Can't deactivate tenant owner
        if instance.is_tenant_owner and not value:
            raise serializers.ValidationError(
                "No se puede desactivar al dueño de la financiera. Transfiere la propiedad primero."
            )

        # Reactivar ocupa un cupo del plan (la vista bloquea la fila del tenant).
        if value and not instance.is_active:
            tenant = self.context.get('tenant') or instance.tenant
            if tenant is not None:
                active_users = User.objects.filter(tenant=tenant, is_active=True).count()
                if active_users >= tenant.max_users:
                    raise serializers.ValidationError('Límite de usuarios del plan alcanzado.')

        return value


class TeamMemberListSerializer(serializers.ModelSerializer):
    """Serializer for listing team members"""
    full_name = serializers.CharField(source='get_full_name', read_only=True)
    role_name = serializers.SerializerMethodField()
    can_manage = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            'id', 'email', 'username', 'first_name', 'last_name', 'full_name',
            'phone', 'role', 'role_name', 'job_title', 'department', 'is_tenant_owner',
            'is_active', 'email_verified', 'is_2fa_enabled', 'last_login_at', 'created_at',
            'can_manage',
        ]
        read_only_fields = fields

    def get_can_manage(self, obj):
        """¿Puede quien consulta gestionar (editar, desactivar, resetear clave) a este usuario?
        Misma regla que el backend aplica al escribir (`authz.puede_gestionar`); sin request, False."""
        request = self.context.get('request')
        actor = getattr(request, 'user', None)
        if actor is None or not actor.is_authenticated:
            return False
        return puede_gestionar(actor, obj) is None

    def get_role_name(self, obj):
        """Nombre del rol en la financiera; el dueño siempre sale como «Dueño»."""
        if obj.is_tenant_owner:
            return 'Dueño'
        nombres = self.context.get('role_names')
        if nombres is not None:
            return nombres.get((obj.tenant_id, obj.role), obj.role)
        return obj.get_role_display()


class TeamMemberSetPasswordSerializer(serializers.Serializer):
    """Contraseña temporal que un gestor fija a un miembro del equipo."""
    password = serializers.CharField(write_only=True, style={'input_type': 'password'})

    def validate_password(self, value):
        try:
            lockout.validate_strength(value, user=self.context.get('target'))
        except serializers.ValidationError as exc:
            raise serializers.ValidationError(exc.detail)
        return value


# ============================================================================
# TWO-FACTOR AUTHENTICATION (2FA)
# ============================================================================

class TwoFactorSetupSerializer(serializers.Serializer):
    """
    Serializer for initiating 2FA setup.
    Returns QR code and secret for Google Authenticator.
    """

    def create(self, validated_data):
        """Generate TOTP secret and QR code"""
        import pyotp
        import qrcode
        import io
        import base64

        user = self.context['request'].user

        # Generate new secret
        secret = pyotp.random_base32()

        # Create TOTP provisioning URI for Google Authenticator
        totp = pyotp.TOTP(secret)
        issuer = 'CrediFlux'
        provisioning_uri = totp.provisioning_uri(
            name=user.email,
            issuer_name=issuer
        )

        # Generate QR code as base64 image
        qr = qrcode.QRCode(version=1, box_size=10, border=5)
        qr.add_data(provisioning_uri)
        qr.make(fit=True)
        img = qr.make_image(fill_color="black", back_color="white")

        # Convert to base64
        buffer = io.BytesIO()
        img.save(buffer, format='PNG')
        qr_base64 = base64.b64encode(buffer.getvalue()).decode()

        # Store secret temporarily (not enabled yet)
        user.totp_secret = secret
        user.save(update_fields=['totp_secret'])

        return {
            'secret': secret,
            'qr_code': f'data:image/png;base64,{qr_base64}',
            'provisioning_uri': provisioning_uri,
        }


class TwoFactorVerifySerializer(serializers.Serializer):
    """
    Serializer for verifying TOTP code during 2FA setup.
    Once verified, 2FA is enabled for the user.
    """
    code = serializers.CharField(min_length=6, max_length=6)

    def validate_code(self, value):
        """Validate TOTP code format"""
        if not value.isdigit():
            raise serializers.ValidationError("Code must contain only digits.")
        return value

    def validate(self, attrs):
        """Verify the TOTP code against user's secret"""
        from .totp import verify_totp_once

        user = self.context['request'].user
        code = attrs['code']

        if not user.totp_secret:
            raise serializers.ValidationError({
                'code': 'Please setup 2FA first by calling the setup endpoint.'
            })

        # Verify TOTP code (un solo uso por paso)
        if not verify_totp_once(user, code):
            raise serializers.ValidationError({
                'code': 'Invalid verification code. Please try again.'
            })

        return attrs

    def save(self):
        """Enable 2FA and generate backup codes"""
        from .backup_codes import generate_backup_codes

        user = self.context['request'].user

        # 10 códigos: en claro sólo en esta respuesta; en BD, hashes.
        backup_codes, hashed = generate_backup_codes()

        # Enable 2FA
        user.is_2fa_enabled = True
        user.backup_codes = hashed
        user.save(update_fields=['is_2fa_enabled', 'backup_codes'])

        return {
            'message': 'Two-factor authentication enabled successfully.',
            'backup_codes': backup_codes,
        }


class TwoFactorLoginSerializer(serializers.Serializer):
    """
    Serializer for verifying 2FA code during login.
    Supports both TOTP codes and backup codes.
    """
    code = serializers.CharField(required=False, allow_blank=True)
    backup_code = serializers.CharField(required=False, allow_blank=True)
    temp_token = serializers.CharField(required=True)

    def validate(self, attrs):
        """Validate either TOTP code or backup code"""
        from django.core.cache import cache

        from .lockout import check_and_count_2fa, reset_2fa
        from .totp import verify_totp_once

        code = attrs.get('code', '').strip()
        backup_code = attrs.get('backup_code', '').strip()
        temp_token = attrs['temp_token']

        if not code and not backup_code:
            raise serializers.ValidationError({
                'code': 'Please provide either a verification code or backup code.'
            })

        # Get user ID from temp token (stored in cache during login)
        user_id = cache.get(f'2fa_pending_{temp_token}')
        if not user_id:
            raise serializers.ValidationError({
                'temp_token': 'Invalid or expired session. Please login again.'
            })

        try:
            user = User.objects.get(pk=user_id)
        except User.DoesNotExist:
            raise serializers.ValidationError({
                'temp_token': 'Invalid session. Please login again.'
            })

        if not user.is_active or (user.tenant and not user.tenant.is_active):
            cache.delete(f'2fa_pending_{temp_token}')
            raise serializers.ValidationError({
                'temp_token': 'This account or its organization has been deactivated.'
            })

        # Límite de intentos de segundo factor: al superarlo se invalida el temp_token,
        # así hay que volver a hacer login (y gastar el contador de login).
        try:
            check_and_count_2fa(user)
        except serializers.ValidationError:
            cache.delete(f'2fa_pending_{temp_token}')
            raise

        # Verify TOTP code
        if code:
            if len(code) != 6 or not code.isdigit():
                raise serializers.ValidationError({
                    'code': 'Code must be 6 digits.'
                })

            if not verify_totp_once(user, code):
                raise serializers.ValidationError({
                    'code': 'Invalid verification code.'
                })

        # Verify backup code
        elif backup_code:
            from .backup_codes import consume_backup_code

            # Compara contra los hashes y lo gasta bajo select_for_update (un solo uso).
            if not consume_backup_code(user, backup_code):
                raise serializers.ValidationError({
                    'backup_code': 'Invalid backup code.'
                })

        reset_2fa(user)

        # Clear temp token from cache
        cache.delete(f'2fa_pending_{temp_token}')

        attrs['user'] = user
        return attrs


class TwoFactorDisableSerializer(serializers.Serializer):
    """Serializer for disabling 2FA"""
    password = serializers.CharField(write_only=True, style={'input_type': 'password'})
    code = serializers.CharField(min_length=6, max_length=6)

    def validate_code(self, value):
        """Validate TOTP code format"""
        if not value.isdigit():
            raise serializers.ValidationError("Code must contain only digits.")
        return value

    def validate(self, attrs):
        """Verify password and TOTP code"""
        from .lockout import check_and_count_2fa, check_reauth_password, reset_2fa
        from .totp import verify_totp_once

        user = self.context['request'].user
        password = attrs['password']
        code = attrs['code']

        # Verify password (con su propio límite de intentos, antes del contador 2FA)
        if not check_reauth_password(user, password):
            raise serializers.ValidationError({
                'password': 'Incorrect password.'
            })

        # Verify TOTP code
        if user.totp_secret:
            check_and_count_2fa(user)
            if not verify_totp_once(user, code):
                raise serializers.ValidationError({
                    'code': 'Invalid verification code.'
                })
            reset_2fa(user)

        return attrs

    def save(self):
        """Disable 2FA"""
        user = self.context['request'].user

        user.is_2fa_enabled = False
        user.totp_secret = None
        user.backup_codes = []
        user.save(update_fields=['is_2fa_enabled', 'totp_secret', 'backup_codes'])

        return {
            'message': 'Two-factor authentication disabled successfully.',
        }


class BackupCodesRegenerateSerializer(serializers.Serializer):
    """Serializer for regenerating backup codes (contraseña + TOTP vigente)."""
    password = serializers.CharField(write_only=True, style={'input_type': 'password'})
    code = serializers.CharField(
        required=False, allow_blank=True, write_only=True,
        help_text='Código TOTP vigente de la app autenticadora.',
    )

    def validate_password(self, value):
        """Verify password"""
        user = self.context['request'].user
        if not lockout.check_reauth_password(user, value):
            raise serializers.ValidationError("Incorrect password.")
        return value

    def validate(self, attrs):
        """Exige el segundo factor: con solo la contraseña no se regeneran los códigos."""
        from .lockout import check_and_count_2fa, reset_2fa
        from .totp import verify_totp_once

        user = self.context['request'].user
        code = (attrs.get('code') or '').strip()
        check_and_count_2fa(user)
        if not (len(code) == 6 and code.isdigit()) or not verify_totp_once(user, code):
            raise serializers.ValidationError({'code': 'Código de verificación inválido.'})
        reset_2fa(user)
        return attrs

    def save(self):
        """Generate new backup codes"""
        from .backup_codes import generate_backup_codes

        user = self.context['request'].user

        if not user.is_2fa_enabled:
            raise serializers.ValidationError({
                'non_field_errors': '2FA is not enabled for this account.'
            })

        # 10 códigos nuevos: en claro sólo en esta respuesta; en BD, hashes.
        backup_codes, hashed = generate_backup_codes()

        user.backup_codes = hashed
        user.save(update_fields=['backup_codes'])

        return {
            'message': 'Backup codes regenerated successfully.',
            'backup_codes': backup_codes,
        }
