"""Los contratos sólo dicen «moneda de curso legal» cuando el préstamo está en pesos.

Un préstamo en US$ decía «(US$ 5,000.00), moneda de curso legal», y el dólar no es moneda de
curso legal en la República Dominicana. Las plantillas usan ahora `{{moneda_curso}}`: «moneda de
curso legal» en pesos, «pagaderos en dólares estadounidenses» (o la moneda que sea) en las demás.

En las copias de las financieras se cambia la frase exacta por la variable, y sólo en las que
todavía la tienen; una copia editada sin la frase no se toca. Imprime los conteos por schema.
"""
from django.db import migrations, models


FRASE = 'moneda de curso legal'
VARIABLE = '{{moneda_curso}}'


def _schema(schema_editor):
    connection = getattr(schema_editor, 'connection', None)
    if connection is None:
        from django.db import connection
    return getattr(connection, 'schema_name', 'public')


def _cambiar(apps, schema_editor, desde, hacia, verbo):
    """Cambia `desde` por `hacia` en las plantillas que contienen `desde` e informa por schema."""
    ContractTemplate = apps.get_model('loans', 'ContractTemplate')
    cambiadas = 0
    for plantilla in ContractTemplate.objects.filter(content__contains=desde):
        plantilla.content = plantilla.content.replace(desde, hacia)
        plantilla.save(update_fields=['content'])
        cambiadas += 1
    print(f"  [{_schema(schema_editor)}] moneda del contrato: {cambiadas} copia(s) {verbo}")
    return cambiadas


def poner_moneda_curso(apps, schema_editor):
    return _cambiar(apps, schema_editor, FRASE, VARIABLE, 'actualizada(s)')


def quitar_moneda_curso(apps, schema_editor):
    return _cambiar(apps, schema_editor, VARIABLE, FRASE, 'revertida(s)')


class Migration(migrations.Migration):

    dependencies = [
        ("loans", "0036_loan_collector"),
    ]

    operations = [
        migrations.AlterField(
            model_name="contracttemplate",
            name="content",
            field=models.TextField(
                help_text="\n    Available variables (use {{variable_name}} in template):\n    - {{customer_name}}: Full name of customer\n    - {{customer_id}}: Customer ID number\n    - {{customer_id_number}}: Customer cedula/ID\n    - {{customer_address}}: Full customer address\n    - {{customer_phone}}: Customer phone number\n    - {{customer_email}}: Customer email\n    - {{loan_number}}: Loan number (e.g., LN-2025-ABC123)\n    - {{loan_amount}}: Principal loan amount\n    - {{loan_amount_words}}: Loan amount in words\n    - {{moneda_curso}}: «moneda de curso legal» (pesos) o «pagaderos en dólares estadounidenses»…\n    - {{interest_rate}}: Monthly interest rate (% mensual)\n    - {{loan_term}}: Loan term in months\n    - {{payment_frequency}}: Payment frequency (weekly, biweekly, monthly)\n    - {{amortization_method}}: Método de amortización en palabras (francés, alemán, saldo insoluto…)\n    - {{monthly_payment}}: Monthly payment amount\n    - {{total_amount}}: Total amount to be repaid\n    - {{disbursement_date}}: Date loan was disbursed\n    - {{first_payment_date}}: Date of first payment\n    - {{final_payment_date}}: Date of final payment\n    - {{loan_officer}}: Name of loan officer\n    - {{company_name}}: Tenant company name\n    - {{company_address}}: Tenant address\n    - {{company_phone}}: Tenant phone\n    - {{company_email}}: Tenant email\n    - {{company_rnc}}: Tenant RNC\n    - {{contract_date}}: Date contract was generated\n    - {{guarantor_name}}: Guarantor name (if applicable)\n    - {{guarantor_id}}: Guarantor ID (if applicable)\n    - {{collateral_description}}: Description of collaterals\n    "
            ),
        ),
        migrations.RunPython(poner_moneda_curso, quitar_moneda_curso),
    ]
