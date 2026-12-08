"""
Desembolso de préstamos: precondiciones y efectos compartidos por la API y el admin.

`check_disbursable` es la única puerta: préstamo aprobado, política de aprobación y de
desembolso vigentes y un contrato vigente (el último no archivado) en un estado
desembolsable y firmado por el cliente. `apply_disbursement` hace el cambio de estado
y genera el cronograma; quien llama lo envuelve en una transacción.
"""
from django.utils import timezone
from rest_framework import serializers

from .policy import get_policy_tenant, validate_approval, validate_disbursement

# Estados de contrato con los que se puede desembolsar (lista positiva).
DISBURSABLE_CONTRACT_STATUSES = ('pending_signature', 'signed', 'active')


def calculate_payment_amount(loan):
    """Cuota del préstamo con el mismo cálculo que el cronograma (API y admin)."""
    from moneyed import Money

    from .amortization import build_installments, number_of_payments

    _, payment, _ = build_installments(
        loan.principal_amount.amount,
        loan.interest_rate,
        number_of_payments(loan.term_months, loan.payment_frequency),
        loan.payment_frequency,
        loan.interest_type,
    )
    return Money(payment, loan.principal_amount.currency)


def check_disbursable(loan, user, request=None):
    """Devuelve el contrato vigente si el préstamo se puede desembolsar; si no, ValidationError.

    Llamar dentro de una transacción, con el préstamo ya bloqueado: el contrato se bloquea aquí.
    """
    if loan.status != 'approved':
        raise serializers.ValidationError({'error': 'Sólo se pueden desembolsar préstamos aprobados.'})

    # La política de aprobación se vuelve a aplicar: el préstamo que sale es el de hoy.
    validate_approval(loan, request)
    validate_disbursement(loan, user, request)

    # El contrato validado queda bloqueado hasta el fin de la transacción: una cancelación
    # concurrente espera al desembolso en lugar de colarse entre la validación y el desembolso.
    contract = (
        loan.contracts.filter(is_archived=False).order_by('-generated_at')
        .select_for_update(of=('self',)).first()
    )
    if not contract:
        raise serializers.ValidationError(
            {'error': 'No se puede desembolsar este préstamo porque no tiene contrato generado.'}
        )

    if contract.status not in DISBURSABLE_CONTRACT_STATUSES:
        # Lista positiva: un contrato cancelado, cumplido o en borrador no es el vigente
        # de un desembolso, aunque alguien haya conseguido revivirlo.
        raise serializers.ValidationError({
            'error': 'El contrato vigente no está en un estado válido para desembolsar '
                     '(cancelado, completado o borrador); genere y firme uno nuevo.',
            'contract_id': str(contract.id),
            'contract_status': contract.status,
        })

    if not contract.customer_signed_at:
        raise serializers.ValidationError({
            'error': 'No se puede desembolsar hasta que el contrato esté firmado por el cliente.',
            'contract_id': str(contract.id),
            'contract_status': contract.status,
        })

    return contract


def apply_disbursement(loan, contract):
    """Activa el préstamo y su contrato y genera el cronograma (llamar dentro de una transacción).

    El préstamo toma el mínimo de cuotas al saldar del texto del contrato desembolsado.
    """
    from .services.contracts import minimo_saldar_del_texto

    loan.status = 'active'
    loan.early_payoff_min_installments = minimo_saldar_del_texto(contract.content)
    loan.disbursement_date = timezone.localdate()
    loan.outstanding_balance = loan.principal_amount
    loan.save()

    if contract.status != 'active':
        contract.status = 'active'
        contract.save(update_fields=['status', 'updated_at'])

    generate_payment_schedule(loan)


# Acumulados de una cuota que nacen en cero (en la moneda del préstamo, no en el default DOP).
SCHEDULE_ZERO_FIELDS = ('paid_amount', 'late_fee_amount', 'late_fee_paid', 'interest_waived', 'late_fee_waived')


def generate_payment_schedule(loan):
    """
    Genera el cronograma con el mismo cálculo que la calculadora
    (`apps.loans.amortization`): tasa MENSUAL, período = mes / divisor.
    """
    from moneyed import Money

    from .amortization import build_installments, number_of_payments, primer_pago_sugerido, schedule_due_dates
    from .models import LoanSchedule

    currency = loan.principal_amount.currency

    num_payments = number_of_payments(loan.term_months, loan.payment_frequency)
    rows, _, _ = build_installments(
        loan.principal_amount.amount,
        loan.interest_rate,
        num_payments,
        loan.payment_frequency,
        getattr(loan, 'interest_type', 'fixed'),
    )

    first_date = loan.first_payment_date
    if first_date is None:
        tenant = get_policy_tenant()
        first_date = primer_pago_sugerido(
            loan.disbursement_date, loan.payment_frequency, getattr(tenant, 'default_grace_period_days', 0),
        )
    due_dates = schedule_due_dates(first_date, loan.payment_frequency, len(rows))
    schedules = []
    for i, (row, due_date) in enumerate(zip(rows, due_dates), start=1):
        schedules.append(LoanSchedule.objects.create(
            loan=loan,
            installment_number=i,
            due_date=due_date,
            total_amount=Money(row['payment'], currency),
            principal_amount=Money(row['principal'], currency),
            interest_amount=Money(row['interest'], currency),
            # Los acumulados arrancan en cero en la moneda del préstamo (el default es DOP).
            **{campo: Money(0, currency) for campo in SCHEDULE_ZERO_FIELDS},
        ))

    # Vencimiento = fecha de la última cuota (antes quedaba un período después)
    if schedules:
        loan.maturity_date = schedules[-1].due_date
        # outstanding_balance = total del cronograma (capital + interés)
        loan.outstanding_balance = Money(sum(row['payment'] for row in rows), currency)
        loan.payment_amount = Money(rows[0]['payment'], currency)

    loan.save()
