"""ecf_probe: el guardián de pruebas y la factura que arma cada caso (cliente de NexConnect simulado)."""
from datetime import timedelta
from decimal import Decimal
from io import StringIO
from types import SimpleNamespace
from unittest import mock

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError
from django.utils import timezone

from apps.billing.management.commands import ecf_probe
from apps.billing.models import Invoice
from apps.billing.services.nexconnect import mapping
from apps.billing.services.nexconnect.credentials import set_tenant_api_key
from apps.billing.services.nexconnect.provider import NexConnectProvider
from apps.core.crypto import encrypt_secret

TEST_KEY = 'nxc_test_' + 'a' * 32
LIVE_KEY = 'nxc_live_' + 'b' * 32
D = Decimal


def fake_tenant(**overrides):
    fields = dict(ecf_provider='nexconnect', dgii_environment='testecf',
                  ecf_provider_api_key=encrypt_secret(TEST_KEY),
                  tax_id='132901322', business_name='Prueba eCF', name='Prueba eCF')
    fields.update(overrides)
    return SimpleNamespace(**fields)


def test_guardian_acepta_nexconnect_testecf_con_key_de_pruebas():
    ecf_probe.check_guard(fake_tenant())


def test_guardian_rechaza_una_key_que_no_es_de_pruebas():
    with pytest.raises(CommandError, match='no es de pruebas'):
        ecf_probe.check_guard(fake_tenant(ecf_provider_api_key=encrypt_secret(LIVE_KEY)))


def test_guardian_rechaza_un_tenant_sin_key():
    with pytest.raises(CommandError, match='key'):
        ecf_probe.check_guard(fake_tenant(ecf_provider_api_key=None))


@pytest.mark.parametrize('environment', ['certecf', 'ecf'])
def test_guardian_rechaza_un_ambiente_que_no_es_testecf(environment):
    with pytest.raises(CommandError, match='testecf'):
        ecf_probe.check_guard(fake_tenant(dgii_environment=environment))


@pytest.mark.parametrize('provider', ['none', 'direct', 'dgmax', 'ef2'])
def test_guardian_rechaza_otro_proveedor(provider):
    with pytest.raises(CommandError, match='NexConnect'):
        ecf_probe.check_guard(fake_tenant(ecf_provider=provider))


@pytest.mark.django_db
class TestCasos:
    @pytest.fixture(autouse=True)
    def _tenant(self, tenant_schema, tenant):
        set_tenant_api_key(tenant, TEST_KEY, save=False)
        tenant.ecf_provider, tenant.dgii_environment = 'nexconnect', 'testecf'
        tenant.tax_id = '132901322'
        tenant.save()
        self.tenant = tenant

    def lineas(self, invoice):
        return [(i.description, i.unit_price.amount, i.itbis_rate, i.itbis_amount.amount)
                for i in invoice.items.order_by('line_number')]

    def test_e32_exento_son_dos_lineas_exentas_que_suman_1500(self):
        invoice = ecf_probe.build_invoice(self.tenant, 'e32-exento', cedula_comprador='00000000000')

        assert invoice.ecf_type == '32' and invoice.comprador_rnc == '00000000000'
        assert self.lineas(invoice) == [
            ('Intereses préstamo PRUEBA', D('1200.00'), '0', D('0.00')),
            ('Mora préstamo PRUEBA', D('300.00'), '0', D('0.00')),
        ]
        assert invoice.total.amount == D('1500.00') and invoice.total_itbis.amount == D('0.00')
        assert invoice.customer.get_full_name() == 'CLIENTE DE PRUEBA ECF'
        assert invoice.loan_id is None and invoice.payment_id is None

    def test_e32_sin_id_no_lleva_comprador(self):
        invoice = ecf_probe.build_invoice(self.tenant, 'e32-sin-id')

        assert invoice.ecf_type == '32' and invoice.comprador_rnc == ''
        assert 'customer_rnc' not in mapping.build_invoice_payload(invoice)

    def test_e32_grande_es_exento_por_260000(self):
        invoice = ecf_probe.build_invoice(self.tenant, 'e32-grande', cedula_comprador='00000000000')

        assert invoice.ecf_type == '32' and invoice.total.amount == D('260000.00')
        assert invoice.total_itbis.amount == D('0.00')

    def test_e31_usa_el_rnc_del_comprador(self):
        invoice = ecf_probe.build_invoice(self.tenant, 'e31', rnc_comprador='101010101')

        assert invoice.ecf_type == '31' and invoice.comprador_rnc == '101010101'
        assert invoice.total.amount == D('1500.00')

    def test_fecha_atrasada_emite_con_fecha_de_hace_3_dias(self):
        invoice = ecf_probe.build_invoice(self.tenant, 'fecha-atrasada', cedula_comprador='00000000000')

        assert invoice.issue_date == timezone.localdate() - timedelta(days=3)

    def test_reintento_identico_manda_la_misma_key_y_el_mismo_cuerpo_dos_veces(self):
        client = mock.Mock()
        client.create_invoice.return_value = {'id': 'nx-1', 'ncf': 'E320000000001', 'status': 'signed'}
        provider = NexConnectProvider(self.tenant, client=client)
        out = StringIO()

        with mock.patch.object(ecf_probe, 'make_provider', return_value=provider):
            call_command('ecf_probe', schema=self.tenant.schema_name, caso='reintento-identico',
                         cedula_comprador='00000000000', stdout=out)

        assert client.create_invoice.call_count == 2
        (payload1, key1), (payload2, key2) = [c.args for c in client.create_invoice.call_args_list]
        assert key1 == key2 and key1.startswith('crediflux-invoice-')
        assert payload1 == payload2
        assert 'mismo comprobante: sí' in out.getvalue()

    def test_el_comando_no_llama_a_nexconnect_si_la_key_no_es_de_pruebas(self):
        set_tenant_api_key(self.tenant, LIVE_KEY)

        with mock.patch.object(ecf_probe, 'make_provider') as make_provider, \
                pytest.raises(CommandError, match='no es de pruebas'):
            call_command('ecf_probe', schema=self.tenant.schema_name, caso='e32-sin-id')

        make_provider.assert_not_called()
        assert not Invoice.objects.filter(notes__startswith='Prueba TesteCF').exists()

    def test_e32_exento_emite_y_consulta_hasta_el_estado_final(self):
        client = mock.Mock()
        client.create_invoice.return_value = {'id': 'nx-1', 'ncf': 'E320000000001', 'status': 'submitted'}
        client.get_invoice_status.return_value = {'id': 'nx-1', 'ncf': 'E320000000001', 'status': 'accepted'}
        provider = NexConnectProvider(self.tenant, client=client)
        out = StringIO()

        with mock.patch.object(ecf_probe, 'make_provider', return_value=provider), \
                mock.patch.object(ecf_probe.time, 'sleep'):
            call_command('ecf_probe', schema=self.tenant.schema_name, caso='e32-exento',
                         cedula_comprador='00000000000', stdout=out)

        text = out.getvalue()
        assert 'e-NCF: E320000000001' in text and 'estado local: accepted' in text
        assert 'estado DGII: accepted' in text and 'id en NexConnect: nx-1' in text
