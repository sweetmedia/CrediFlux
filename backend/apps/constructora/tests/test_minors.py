"""Menores del Plan 1 que el Plan 2 necesita: orden de la entrega, vista previa, archivos y aviso de tasa."""
import io
from datetime import date, timedelta
from decimal import Decimal as D

import pytest
from constance import config as constance_config
from django.core import mail
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from PIL import Image

from apps.constructora import tasks
from apps.constructora.models import PlanItem
from apps.constructora.replan import Tramo, apply_replan, preview_replan
from apps.constructora.tasks import fetch_reference_rate
from apps.core.models import ReferenceRate
from tests.factories import ProjectFactory, UnitTypeFactory

from .test_replan import BASE, _cobrables, _pendiente, canonico, cuenta, venta  # noqa: F401 — fixtures

# ---------------------------------------------------------------------------
# La entrega queda al final tras reacomodar
# ---------------------------------------------------------------------------


def _assert_entrega_al_final(venta):
    items = list(venta.items.order_by('order'))
    assert items[-1].kind == 'entrega'
    assert len({i.order for i in items}) == len(items)


def test_entrega_queda_al_final_tras_reacomodar(canonico, admin_user):
    apply_replan(
        canonico, tramos=[Tramo(3, D('300')), Tramo(32, None)], reason='bajar cuotas',
        confirm_warnings=True, user=admin_user,
    )
    _assert_entrega_al_final(canonico)


def test_entrega_queda_al_final_tras_reacomodar_por_lineas(canonico, admin_user):
    from apps.constructora.plan import PlanLine

    pendiente = _pendiente(canonico)
    apply_replan(
        canonico,
        lines=[
            PlanLine('adicional', 1, date(2027, 3, 1), D('5000.00')),
            PlanLine('cuota', 2, date(2027, 4, 1), pendiente - D('5000.00')),
        ],
        reason='por líneas', confirm_warnings=True, user=admin_user,
    )
    _assert_entrega_al_final(canonico)


@pytest.fixture
def separacion_sin_pagar(venta):
    assert _pendiente(venta) == D('33473.50')
    return venta


def test_preview_lista_la_separacion_conservada(separacion_sin_pagar):
    from apps.constructora.plan import PlanLine

    venta = separacion_sin_pagar
    pendiente = _pendiente(venta)
    preview = preview_replan(venta, lines=[
        PlanLine('separacion', 1, date(2026, 12, 15), D('1000.00')),
        PlanLine('cuota', 2, date(2027, 1, 30), pendiente - D('1000.00')),
    ])
    assert sum((l.amount for l in preview['lines']), D('0')) == venta.pending_total
    assert preview['lines'][0].kind == 'separacion'
    assert preview['lines'][0].due_date == date(2026, 12, 15)
    assert len(preview['lines']) == 2


# ---------------------------------------------------------------------------
# validate_upload en la API
# ---------------------------------------------------------------------------


def _imagen(formato='WEBP', nombre='foto.webp'):
    buf = io.BytesIO()
    Image.new('RGB', (4, 4), 'red').save(buf, formato)
    return SimpleUploadedFile(nombre, buf.getvalue(), content_type=f'image/{formato.lower()}')


@pytest.fixture
def tipo(tenant_schema):
    return UnitTypeFactory(project=ProjectFactory(code='UPL'))


def _subir(auth_client, tipo, campo, archivo):
    return auth_client.patch(f'{BASE}/unit-types/{tipo.pk}/', {campo: archivo}, format='multipart')


@pytest.mark.parametrize('nombre', ['plano.exe', 'plano.svg'])
def test_plano_con_extension_no_permitida_da_400(auth_client, constructora_on, tipo, nombre):
    r = _subir(auth_client, tipo, 'floor_plan', SimpleUploadedFile(nombre, b'<svg/>'))
    assert r.status_code == 400
    assert 'floor_plan' in r.json()


def test_plano_pdf_que_no_es_pdf_da_400(auth_client, constructora_on, tipo):
    r = _subir(auth_client, tipo, 'floor_plan', SimpleUploadedFile('plano.pdf', b'hola'))
    assert r.status_code == 400
    assert 'PDF' in str(r.json()['floor_plan'])


def test_plano_pdf_valido_pasa(auth_client, constructora_on, tipo):
    r = _subir(auth_client, tipo, 'floor_plan', SimpleUploadedFile('plano.pdf', b'%PDF-1.4 contenido'))
    assert r.status_code == 200, r.json()


def test_plano_de_mas_de_10_mb_da_400(auth_client, constructora_on, tipo):
    grande = SimpleUploadedFile('plano.pdf', b'%PDF' + b'0' * (10 * 1024 * 1024))
    r = _subir(auth_client, tipo, 'floor_plan', grande)
    assert r.status_code == 400
    assert '10 MB' in str(r.json()['floor_plan'])


def test_foto_webp_valida_pasa(auth_client, constructora_on, tipo):
    r = _subir(auth_client, tipo, 'thumbnail', _imagen())
    assert r.status_code == 200, r.json()


def test_foto_pdf_no_se_acepta_como_foto(auth_client, constructora_on, tipo):
    r = _subir(auth_client, tipo, 'thumbnail', SimpleUploadedFile('foto.pdf', b'%PDF-1.4'))
    assert r.status_code == 400


def test_foto_del_proyecto_valida_la_extension(auth_client, constructora_on):
    r = auth_client.post(f'{BASE}/projects/', {
        'name': 'P', 'code': 'PF1', 'currency': 'USD', 'photo': SimpleUploadedFile('foto.gif', b'GIF89a'),
    }, format='multipart')
    assert r.status_code == 400
    assert 'photo' in r.json()


# ---------------------------------------------------------------------------
# Aviso por falla de la tasa (Q19)
# ---------------------------------------------------------------------------


@pytest.fixture
def sin_divisa(monkeypatch):
    monkeypatch.setattr(tasks, 'fetch_divisa', lambda: None)
    cache.clear()
    mail.outbox.clear()


def _tasa(fecha):
    return ReferenceRate.objects.create(date=fecha, pair='USD/DOP', buy=D('60'), sell=D('61'), source='bcrd')


def test_falla_de_tasa_sin_tasa_reciente_avisa_una_vez_al_dia(sin_divisa, public_schema):
    fetch_reference_rate()
    assert len(mail.outbox) == 1
    assert mail.outbox[0].to == [constance_config.ADMIN_EMAIL]
    fetch_reference_rate()
    assert len(mail.outbox) == 1


def test_falla_de_tasa_con_tasa_de_ayer_no_avisa(sin_divisa, public_schema):
    _tasa(timezone.localdate() - timedelta(days=1))
    fetch_reference_rate()
    assert mail.outbox == []


def test_falla_de_tasa_con_tasa_de_hace_mas_de_4_dias_avisa(sin_divisa, public_schema):
    _tasa(timezone.localdate() - timedelta(days=5))
    fetch_reference_rate()
    assert len(mail.outbox) == 1
    assert str(timezone.localdate() - timedelta(days=5)) in mail.outbox[0].body


def test_falla_de_tasa_con_tasa_de_hace_4_dias_no_avisa(sin_divisa, public_schema):
    _tasa(timezone.localdate() - timedelta(days=4))
    fetch_reference_rate()
    assert mail.outbox == []


def test_sin_admin_email_no_se_envia(sin_divisa, public_schema, monkeypatch):
    class Vacio:
        ADMIN_EMAIL = ''

    monkeypatch.setattr(tasks, 'config', Vacio())
    fetch_reference_rate()
    assert mail.outbox == []


def test_el_aviso_no_lleva_la_api_key(sin_divisa, public_schema, settings):
    settings.DIVISA_API_KEY = 'secreto-123'
    fetch_reference_rate()
    assert len(mail.outbox) == 1
    assert 'secreto-123' not in mail.outbox[0].body
    assert 'secreto-123' not in mail.outbox[0].subject
    assert 'Bearer' not in mail.outbox[0].body


def test_si_el_correo_falla_la_tarea_no_lanza(sin_divisa, public_schema, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError('smtp caído')

    monkeypatch.setattr(tasks, 'send_mail', boom)
    assert fetch_reference_rate() is None


def test_correo_de_tasa_caido_se_reintenta_en_la_siguiente_corrida(sin_divisa, public_schema, monkeypatch,
                                                                    settings, caplog):
    # Ola final B2: sin `fail_silently`; si el envío falla se suelta la marca del día y queda un warning.
    settings.DIVISA_API_KEY = 'secreto-123'
    llamadas = []

    def caido(*args, **kwargs):
        llamadas.append(kwargs)
        raise ConnectionRefusedError('smtp caído: secreto-123 usuario@x')

    monkeypatch.setattr(tasks, 'send_mail', caido)
    with caplog.at_level('WARNING', logger='apps.constructora.tasks'):
        assert fetch_reference_rate() is None
    assert len(llamadas) == 1 and llamadas[0]['fail_silently'] is False
    assert cache.get(f'constructora:rate_alert:{timezone.localdate().isoformat()}') is None
    assert 'ConnectionRefusedError' in caplog.text
    assert 'secreto-123' not in caplog.text and 'smtp caído' not in caplog.text

    # La siguiente corrida, con el correo de vuelta, avisa.
    monkeypatch.undo()
    monkeypatch.setattr(tasks, 'fetch_divisa', lambda: None)
    assert fetch_reference_rate() is None
    assert len(mail.outbox) == 1
    # Y no repite ese día.
    fetch_reference_rate()
    assert len(mail.outbox) == 1
