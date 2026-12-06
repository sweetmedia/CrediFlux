"""Cada préstamo guarda el mínimo de cuotas al saldar que dice su contrato (cláusula SEXTO).

Antes el mínimo salía de `Tenant.early_payoff_min_installments` para todos los préstamos, aun
los firmados con un contrato sin la cláusula. Ahora el préstamo cobra lo que dice su contrato:
los existentes toman el número del texto de su contrato (el firmado si hay uno, si no el más
reciente no cancelado) y quedan en 0 si no trae la cláusula. Imprime los conteos por schema.
"""
import re

from django.core.validators import MaxValueValidator
from django.db import connection, migrations, models

# Copia de services.contracts.CLAUSULA_MINIMO_SALDAR (una migración no importa código vivo).
CLAUSULA = re.compile(
    r'pago\s+m[ií]nimo\s+de\s+[^()]{0,80}\((\d{1,3})\)\s+cuotas?\s+a\s+t[ií]tulo\s+de\s+indemnizaci[oó]n',
    re.IGNORECASE,
)
FIRMADO = ('signed', 'active', 'completed')


def _contrato_vigente(contratos):
    vivos = [c for c in contratos if c.status != 'cancelled']
    firmados = [
        c for c in vivos if c.customer_signed_at or c.officer_signed_at or c.status in FIRMADO
    ]
    candidatos = firmados or vivos
    return max(candidatos, key=lambda c: c.generated_at) if candidatos else None


def fijar_desde_contratos(apps, schema_editor):
    Loan = apps.get_model('loans', 'Loan')
    Contract = apps.get_model('loans', 'Contract')
    por_prestamo = {}
    for c in Contract.objects.only(
        'loan_id', 'status', 'customer_signed_at', 'officer_signed_at', 'generated_at', 'content'
    ):
        por_prestamo.setdefault(c.loan_id, []).append(c)
    con_minimo = 0
    for loan_id, contratos in por_prestamo.items():
        contrato = _contrato_vigente(contratos)
        m = CLAUSULA.search(contrato.content or '') if contrato else None
        if m:
            Loan.objects.filter(pk=loan_id).update(
                early_payoff_min_installments=min(int(m.group(1)), 60)
            )
            con_minimo += 1
    print(
        f'\n  [{connection.schema_name}] préstamos con mínimo al saldar: {con_minimo} '
        f'de {Loan.objects.count()}'
    )


class Migration(migrations.Migration):

    dependencies = [
        ('loans', '0034_clausula_saldo_anticipado'),
    ]

    operations = [
        migrations.AddField(
            model_name='loan',
            name='early_payoff_min_installments',
            field=models.PositiveSmallIntegerField(
                default=0,
                help_text='La fija el contrato del préstamo; 0 = sólo el capital de las restantes.',
                validators=[MaxValueValidator(60)],
                verbose_name='Cuotas mínimas al saldar antes del plazo',
            ),
        ),
        migrations.RunPython(fijar_desde_contratos, migrations.RunPython.noop),
    ]
