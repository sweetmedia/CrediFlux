"""La mora del préstamo («Mora y recargos») es la mora pendiente de sus cuotas, no `Loan.late_fees`."""
from decimal import Decimal

import pytest
from moneyed import Money

from apps.loans.services.arrears import loan_pending_late_fees


def _mora(loan, n, monto, pagado='0'):
    cuota = loan.payment_schedules.get(installment_number=n)
    cuota.late_fee_amount = Money(Decimal(monto), 'DOP')
    cuota.late_fee_paid = Money(Decimal(pagado), 'DOP')
    cuota.save()


@pytest.mark.django_db
def test_mora_es_la_pendiente_de_las_cuotas(auth_client, active_loan):
    _mora(active_loan, 1, '400.00', pagado='100.00')
    _mora(active_loan, 2, '195.50')
    esperado = Decimal('495.50')
    assert active_loan.late_fees.amount == 0  # el campo guardado no se usa

    assert loan_pending_late_fees(active_loan) == esperado

    detalle = auth_client.get(f'/api/loans/{active_loan.id}/').json()
    assert Decimal(str(detalle['late_fees'])) == esperado

    lista = auth_client.get('/api/loans/').json()
    fila = next(f for f in lista['results'] if f['id'] == str(active_loan.id))
    assert Decimal(str(fila['late_fees'])) == esperado


@pytest.mark.django_db
def test_sin_mora_es_cero(auth_client, active_loan):
    assert Decimal(str(auth_client.get(f'/api/loans/{active_loan.id}/').json()['late_fees'])) == 0
