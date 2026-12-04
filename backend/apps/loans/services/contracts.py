"""Modelos de contrato de CrediFlux: toda financiera nace con ellos («sin contrato no hay préstamo»)."""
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


def render_contract_content(template, loan, tenant=None):
    """Texto del contrato: la plantilla con las variables del préstamo ya sustituidas."""
    from apps.loans.utils_contracts import replace_contract_variables

    return replace_contract_variables(template.content, loan, tenant)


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
