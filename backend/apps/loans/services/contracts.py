"""Modelos de contrato de CrediFlux: toda financiera nace con ellos («sin contrato no hay préstamo»)."""
import re
from pathlib import Path

TEMPLATES_DIR = Path(__file__).resolve().parents[1] / 'contract_templates'

SYSTEM_TEMPLATES = [
    {
        'name': 'Contrato de préstamo (modelo CrediFlux)',
        'file': 'contrato_prestamo.txt',
        'description': (
            'Contrato genérico de préstamo personal con pagaré. Aplica a todos los tipos de '
            'préstamo; edítalo o crea otro por tipo en Contratos › Plantillas.'
        ),
        'includes_signatures': True,
        'is_default': True,
    },
    {
        'name': 'Pagaré notarial con co-deudor',
        'file': 'pagare_notarial_codeudor.txt',
        'description': (
            'Pagaré notarial con deudor y co-deudor solidarios por el monto total con interés. '
            'Usa el primer garante del préstamo como co-deudor. Completa los datos del notario '
            'y el estado civil antes de imprimir.'
        ),
        'includes_signatures': True,
        'is_default': False,
    },
]


def seed_system_templates(overwrite=False, log=None):
    """Crea (o con `overwrite`, repone) las plantillas de sistema en el schema activo.

    Idempotente por nombre: sin `overwrite` no toca las que ya existen (pudieron editarse).
    El modelo genérico sólo nace por defecto si el schema no tiene ya una plantilla activa por
    defecto: `ContractTemplate.save()` le quitaría la marca a la que eligió la financiera.
    `log(name, created)` se llama por cada plantilla escrita u omitida. Devuelve cuántas creó.
    """
    from apps.loans.models_contracts import ContractTemplate

    created = 0
    for spec in SYSTEM_TEMPLATES:
        template = ContractTemplate.objects.filter(name=spec['name']).first()
        if template and not overwrite:
            if log:
                log(spec['name'], None)
            continue
        if template is None:
            is_default = spec['is_default'] and not ContractTemplate.objects.filter(
                is_default=True, is_active=True).exists()
            template = ContractTemplate(name=spec['name'], is_active=True, loan_types=[],
                                        is_default=is_default)
            created += 1
        template.description = spec['description']
        template.content = (TEMPLATES_DIR / spec['file']).read_text(encoding='utf-8')
        template.includes_signatures = spec['includes_signatures']
        template.save()
        if log:
            log(spec['name'], True)
    return created


def seed_templates_for_tenant(tenant):
    """Siembra los modelos en el schema de un tenant recién creado; 0 si aún no tiene schema."""
    from django_tenants.utils import schema_context, schema_exists

    if not schema_exists(tenant.schema_name):
        return 0
    with schema_context(tenant.schema_name):
        return seed_system_templates()


# «… a un pago mínimo de SEIS (6) cuotas a título de indemnización» (SEXTO del pagaré), sea de
# `{{clausula_saldo_anticipado}}` o escrita a mano en una copia editada. La migración 0035 usa
# la misma expresión para los préstamos que ya tenían contrato.
CLAUSULA_MINIMO_SALDAR = re.compile(
    r'pago\s+m[ií]nimo\s+de\s+[^()]{0,80}\((\d{1,3})\)\s+cuotas?\s+a\s+t[ií]tulo\s+de\s+indemnizaci[oó]n',
    re.IGNORECASE,
)
MINIMO_SALDAR_MAXIMO = 60


def minimo_saldar_del_texto(content) -> int:
    """Cuotas mínimas al saldar que dice el texto de un contrato (0 si no trae la cláusula)."""
    m = CLAUSULA_MINIMO_SALDAR.search(content or '')
    return min(int(m.group(1)), MINIMO_SALDAR_MAXIMO) if m else 0


def fijar_minimo_saldar(loan, content):
    """Guarda en el préstamo el mínimo de cuotas al saldar del contrato recién generado.

    El préstamo cobra lo que dice su contrato, no lo que la financiera tenga configurado hoy:
    el contrato sin la cláusula deja 0. Si el préstamo ya tiene un contrato firmado (no
    cancelado), el número de ese contrato se queda.
    """
    from django.db.models import Q

    from apps.loans.models import Loan

    if loan is None or loan.pk is None:
        return
    firmado = (
        loan.contracts.exclude(status='cancelled')
        .filter(
            Q(customer_signed_at__isnull=False)
            | Q(officer_signed_at__isnull=False)
            | Q(status__in=('signed', 'active', 'completed'))
        )
        .exists()
    )
    if firmado:
        return
    n = minimo_saldar_del_texto(content)
    Loan.objects.filter(pk=loan.pk).update(early_payoff_min_installments=n)
    loan.early_payoff_min_installments = n


def fijar_minimo_del_contrato(contract):
    """El préstamo toma el mínimo de cuotas al saldar del contrato que se firma o se desembolsa.

    Es el momento que cuenta: si hubo varios borradores con plantillas distintas, vale el texto
    de éste, aunque otro se haya generado después.
    """
    from apps.loans.models import Loan

    n = minimo_saldar_del_texto(contract.content)
    Loan.objects.filter(pk=contract.loan_id).update(early_payoff_min_installments=n)
    loan = contract._state.fields_cache.get('loan')  # el préstamo ya cargado, si lo hay
    if loan is not None:
        loan.early_payoff_min_installments = n
    return n


def render_contract_content(template, loan, tenant=None):
    """Texto del contrato: la plantilla con las variables del préstamo ya sustituidas.

    Único camino para (re)generar el texto de un contrato: también fija en el préstamo el
    mínimo de cuotas al saldar que ese texto dice (`fijar_minimo_saldar`).
    """
    from apps.loans.utils_contracts import replace_contract_variables

    content = replace_contract_variables(template.content, loan, tenant)
    fijar_minimo_saldar(loan, content)
    return content


def create_contract_for_loan(loan, template, special_terms='', user=None, tenant=None):
    """Contrato inicial por firmar de un préstamo. Único camino de creación (API y admin).

    Llamar dentro de la transacción que crea el préstamo: si falla, no queda préstamo huérfano.
    """
    from apps.loans.models_contracts import Contract

    return Contract.objects.create(
        loan=loan,
        template=template,
        content=render_contract_content(template, loan, tenant),
        special_terms=special_terms or '',
        status='pending_signature',
        generated_by=user,
    )
