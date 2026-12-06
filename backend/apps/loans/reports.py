"""
PDF de la «Simulación de préstamo» de la calculadora (ReportLab).

Los impresos del sistema (recibo, estado de cuenta, balance, contrato…) salen de
plantillas HTML + WeasyPrint en `apps/loans/printing/`. Este reporte llegó por
`feat/f3-pagos` mientras esa migración se hacía y queda aquí hasta portarlo.
"""
from decimal import Decimal
from io import BytesIO
import os

from django.conf import settings
from django.db import connection
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas


class SimulationReport:
    """
    «Simulación de préstamo» de la calculadora (carta vertical), con el estilo del recibo y de
    la tabla de amortización impresa: financiera, fecha, términos, método, KPIs, la tabla de
    amortización completa y la leyenda de que no es una oferta ni un contrato.

    Recibe los datos ya validados por `LoanCalculatorInputSerializer` y el resultado de
    `LoanCalculatorView._calculate` (no calcula nada por su cuenta).
    """

    METHOD_LABELS = {
        'saldo_insoluto': 'Saldo insoluto',
        'french': 'Francés',
        'german': 'Alemán',
        'flat': 'Flat',
    }
    FREQUENCY_LABELS = {
        'daily': 'diarias',
        'weekly': 'semanales',
        'biweekly': 'quincenales',
        'monthly': 'mensuales',
    }
    FIXED_METHODS = {'french', 'flat'}
    LEYENDA = 'Simulación: no es una oferta ni un contrato.'

    def __init__(self, data: dict, result: dict, issued_on=None):
        from django.utils import timezone

        self.data = data
        self.result = result
        self.issued_on = issued_on or timezone.localdate()
        self.buffer = BytesIO()

    @staticmethod
    def _num(value) -> str:
        return f"{Decimal(str(value)):,.2f}"

    def _money(self, value) -> str:
        return f"RD$ {self._num(value)}"

    @staticmethod
    def _fecha(value) -> str:
        if isinstance(value, str):
            a, m, d = value.split('-')
            return f'{d}/{m}/{a}'
        return value.strftime('%d/%m/%Y')

    @staticmethod
    def _tasa(value) -> str:
        return f'{Decimal(str(value)).normalize():f}'  # 3.5000 → 3.5

    def generate(self):
        pdf = canvas.Canvas(self.buffer, pagesize=letter)
        pdf.setTitle('Simulación de préstamo')
        width, height = letter
        data, result = self.data, self.result
        schedule = result['schedule']
        tenant = connection.tenant

        primary = colors.HexColor('#163300')
        accent = colors.HexColor('#FFE026')
        border = colors.HexColor('#E5E7EB')
        muted = colors.HexColor('#5B6472')
        text = colors.HexColor('#0F172A')
        soft = colors.HexColor('#F8FAFC')

        left = 44
        right = width - 44
        content_w = right - left
        top = height - 44
        pagina = 1

        def pie():
            pdf.saveState()
            pdf.setFont('Helvetica', 7)
            pdf.setFillColorRGB(0.5, 0.5, 0.5)
            pdf.drawString(left, 24, self.LEYENDA)
            pdf.drawRightString(right, 24, f'Generado por CrediFlux · Página {pagina}')
            pdf.restoreState()

        # --- Encabezado: financiera a la izquierda, documento a la derecha
        tenant_name = getattr(tenant, 'business_name', None) or getattr(tenant, 'name', None) or 'CrediFlux'
        tenant_address = getattr(tenant, 'address', None) or ''
        tenant_tax_id = getattr(tenant, 'tax_id', None) or ''
        tenant_phone = getattr(tenant, 'phone', None) or ''
        tenant_email = getattr(tenant, 'email', None) or ''

        logo_drawn = False
        if tenant and getattr(tenant, 'logo', None):
            try:
                logo_path = os.path.join(settings.MEDIA_ROOT, str(tenant.logo))
                if os.path.exists(logo_path):
                    pdf.drawImage(logo_path, left, top - 34, width=78, height=34,
                                  preserveAspectRatio=True, mask='auto')
                    logo_drawn = True
            except Exception:
                logo_drawn = False

        text_x = left + (92 if logo_drawn else 0)
        pdf.setFillColor(text)
        pdf.setFont('Helvetica-Bold', 15)
        pdf.drawString(text_x, top - 8, tenant_name[:48])
        pdf.setFillColor(muted)
        pdf.setFont('Helvetica', 8.5)
        info_y = top - 22
        meta = ' · '.join(p for p in [tenant_tax_id and f'RNC {tenant_tax_id}', tenant_phone, tenant_email] if p)
        for line in [tenant_address[:80], meta]:
            if line:
                pdf.drawString(text_x, info_y, line)
                info_y -= 11

        pdf.setFillColor(text)
        pdf.setFont('Helvetica-Bold', 18)
        pdf.drawRightString(right, top - 8, 'Simulación de préstamo')
        pdf.setFillColor(muted)
        pdf.setFont('Helvetica', 8.5)
        pdf.drawRightString(right, top - 22, f'Emitida {self._fecha(self.issued_on)}')

        pdf.setFillColor(accent)
        pdf.rect(left, top - 50, content_w, 2, stroke=0, fill=1)

        # --- Términos
        method = data['amortization_method']
        n = len(schedule)
        legal_fees = Decimal(str(data.get('legal_fees') or 0))
        condicion = 'financiados' if data.get('legal_fees_condition') == 'financed' else 'deducidos'
        terminos = [
            ('Monto', self._money(data['principal_amount'])),
            ('Método · tasa', f"{self.METHOD_LABELS.get(method, method)} · {self._tasa(data['interest_rate'])} % mensual"),
            ('Plazo', f"{n} cuotas {self.FREQUENCY_LABELS.get(data['payment_frequency'], '')}".strip()),
            ('Fecha de inicio', self._fecha(data['start_date'])),
            ('Gastos legales', f'{self._money(legal_fees)} · {condicion}' if legal_fees > 0 else 'Sin gastos legales'),
        ]
        y = top - 74
        col_w = content_w / 2
        for i, (label, value) in enumerate(terminos):
            x = left + (i % 2) * col_w
            row_y = y - (i // 2) * 30
            pdf.setFillColor(muted)
            pdf.setFont('Helvetica', 8)
            pdf.drawString(x, row_y, label.upper())
            pdf.setFillColor(text)
            pdf.setFont('Helvetica-Bold', 10)
            pdf.drawString(x, row_y - 13, value)
        y -= ((len(terminos) + 1) // 2) * 30 + 6

        # --- KPIs
        first = schedule[0]['payment'] if schedule else Decimal('0')
        last = schedule[-1]['payment'] if schedule else Decimal('0')
        fija = method in self.FIXED_METHODS
        kpis = [
            ('Cuota' if fija else 'Primera cuota', self._money(first),
             f'{n} cuotas iguales' if fija else f'baja hasta {self._money(last)}'),
            ('Total a pagar', self._money(result['total_loan']), f'{n} cuotas'),
            ('Total interés', self._money(result['total_interest']), ''),
            ('Desembolso neto', self._money(result['total_disbursed']),
             f'gastos {condicion}' if legal_fees > 0 else 'sin gastos legales'),
        ]
        box_h = 50
        gap = 8
        box_w = (content_w - gap * 3) / 4
        for i, (label, value, hint) in enumerate(kpis):
            x = left + i * (box_w + gap)
            pdf.setFillColor(soft)
            pdf.setStrokeColor(border)
            pdf.roundRect(x, y - box_h, box_w, box_h, 6, stroke=1, fill=1)
            pdf.setFillColor(muted)
            pdf.setFont('Helvetica', 7.5)
            pdf.drawString(x + 8, y - 13, label.upper())
            pdf.setFillColor(primary)
            pdf.setFont('Courier-Bold', 10.5)
            pdf.drawString(x + 8, y - 28, value)
            if hint:
                pdf.setFillColor(muted)
                pdf.setFont('Helvetica', 7)
                pdf.drawString(x + 8, y - 41, hint)
        y -= box_h + 24

        # --- Tabla de amortización completa
        cols = [
            ('#', left + 22, 'r'),
            ('Vence', left + 36, 'l'),
            ('Capital', left + 220, 'r'),
            ('Interés', left + 310, 'r'),
            ('Cuota', left + 410, 'r'),
            ('Saldo capital', right, 'r'),
        ]

        def cabecera(at_y):
            pdf.setFillColor(text)
            pdf.setFont('Helvetica-Bold', 11)
            pdf.drawString(left, at_y, 'Tabla de amortización')
            hy = at_y - 20
            pdf.setFillColor(muted)
            pdf.setFont('Helvetica', 8)
            for title, x, align in cols:
                (pdf.drawRightString if align == 'r' else pdf.drawString)(x, hy, title.upper())
            pdf.setStrokeColor(border)
            pdf.line(left, hy - 6, right, hy - 6)
            return hy - 20

        row_y = cabecera(y)
        piso = 60
        for i, row in enumerate(schedule):
            if row_y < piso:
                pie()
                pdf.showPage()
                pagina += 1
                row_y = cabecera(height - 56)
            if i % 2 == 1:
                pdf.setFillColor(soft)
                pdf.rect(left, row_y - 4, content_w, 14, stroke=0, fill=1)
            pdf.setFillColor(text)
            pdf.setFont('Courier', 9)
            valores = [
                str(row['installment_number']),
                self._fecha(row['due_date']),
                self._num(row['principal']),
                self._num(row['interest']),
                self._num(row['payment']),
                self._num(row['balance']),
            ]
            for (_title, x, align), valor in zip(cols, valores):
                (pdf.drawRightString if align == 'r' else pdf.drawString)(x, row_y, valor)
            row_y -= 14

        # Totales y leyenda
        if row_y < piso + 40:
            pie()
            pdf.showPage()
            pagina += 1
            row_y = height - 56
        pdf.setStrokeColor(border)
        pdf.line(left, row_y + 8, right, row_y + 8)
        total_capital = Decimal(str(result['total_loan'])) - Decimal(str(result['total_interest']))
        pdf.setFillColor(text)
        pdf.setFont('Helvetica-Bold', 9)
        pdf.drawString(left, row_y - 6, 'Totales')
        pdf.setFont('Courier-Bold', 9)
        pdf.drawRightString(cols[2][1], row_y - 6, self._num(total_capital))
        pdf.drawRightString(cols[3][1], row_y - 6, self._num(result['total_interest']))
        pdf.drawRightString(cols[4][1], row_y - 6, self._num(result['total_loan']))

        pdf.setFillColor(muted)
        pdf.setFont('Helvetica-Oblique', 8.5)
        pdf.drawString(left, row_y - 30, self.LEYENDA)

        pie()
        pdf.save()
        pdf_data = self.buffer.getvalue()
        self.buffer.close()
        return pdf_data
