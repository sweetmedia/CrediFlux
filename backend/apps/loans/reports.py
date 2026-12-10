"""
PDF Report Generation for Loans
"""
from decimal import Decimal
from datetime import datetime
from io import BytesIO

from reportlab.lib import colors
from reportlab.lib.pagesizes import letter, landscape
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import inch
from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph, Spacer
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.utils import ImageReader
from django.db import connection
from django.conf import settings
from constance import config
import os

from apps.tenants.currency import formato_monto, simbolo_moneda

from .models import Loan, LoanPayment, Customer
from .services.payment_allocation import politica_actual
from .services.payment_summary import balance_de_capital


def saldo_de_cuota(schedule) -> Decimal:
    """Saldo de la cuota. Un `balance` en cero es cero (una Money en cero es «falsa»):
    sólo cae al total de la cuota si el saldo no existe."""
    if schedule.balance is not None:
        return schedule.balance.amount
    return schedule.total_amount.amount


class LoanBalanceReport:
    """
    Generates a Balance de Cuotas (Payment Schedule Balance) PDF report
    """

    def __init__(self, loan: Loan):
        self.loan = loan
        self.buffer = BytesIO()

    def _format_cedula(self, cedula: str) -> str:
        """Format cedula with dashes (XXX-XXXXXXX-X)"""
        if not cedula:
            return ''

        # Remove any existing dashes or spaces
        clean = cedula.replace('-', '').replace(' ', '')

        # Format as XXX-XXXXXXX-X (Dominican cedula format)
        if len(clean) == 11:
            return f"{clean[:3]}-{clean[3:10]}-{clean[10]}"

        # If not 11 digits, return as-is
        return cedula

    def _get_period_letter(self) -> str:
        """Get period letter based on payment frequency"""
        frequency_map = {
            'daily': 'D',       # Diario
            'weekly': 'S',      # Semanal
            'biweekly': 'Q',    # Quincenal
            'monthly': 'M',     # Mensual
            'quarterly': 'T',   # Trimestral
        }
        return frequency_map.get(self.loan.payment_frequency, 'M')

    def _draw_footer(self, pdf, width):
        """Draw footer on current page"""
        # Save current state
        pdf.saveState()

        # Footer - Discrete attribution
        pdf.setFont("Helvetica", 7)
        pdf.setFillColorRGB(0.5, 0.5, 0.5)  # Gray color for discreteness
        company_name = getattr(config, 'COMPANY_NAME', 'CrediFlux')
        footer_text = f"Reporte generado por {company_name}"
        pdf.drawCentredString(width / 2, 20, footer_text)

        # Restore state
        pdf.restoreState()

    def generate(self):
        """Generate the PDF report"""
        # Create the PDF object using ReportLab in Landscape orientation
        pdf = canvas.Canvas(self.buffer, pagesize=landscape(letter))
        width, height = landscape(letter)

        # Set up fonts
        pdf.setFont("Helvetica", 9)

        # Current page number
        page_num = 1
        y_position = height - 40  # Start position from top

        # Logo del Tenant (if available)
        tenant = connection.tenant
        logo_height = 0
        if tenant and hasattr(tenant, 'logo') and tenant.logo:
            try:
                # Build full path to logo
                logo_path = os.path.join(settings.MEDIA_ROOT, str(tenant.logo))
                if os.path.exists(logo_path):
                    # Draw logo in top left corner
                    logo_width = 80
                    logo_height = 50
                    pdf.drawImage(logo_path, 40, y_position - logo_height,
                                width=logo_width, height=logo_height,
                                preserveAspectRatio=True, mask='auto')
            except Exception as e:
                # If logo fails to load, continue without it
                print(f"Warning: Could not load tenant logo: {e}")
                logo_height = 0

        # Header - Date in top right
        pdf.setFont("Helvetica", 9)
        pdf.drawRightString(width - 40, y_position, datetime.now().strftime('%d/%m/%Y'))

        # Adjust position based on logo height
        if logo_height > 0:
            y_position -= max(logo_height + 10, 30)
        else:
            y_position -= 30

        # Title
        pdf.setFont("Helvetica-Bold", 12)
        title = "REPORTE DE BALANCES DE CUOTAS"
        title_width = pdf.stringWidth(title, "Helvetica-Bold", 12)
        pdf.drawString((width - title_width) / 2, y_position, title)
        y_position -= 25

        # Loan Information Section
        pdf.setFont("Helvetica", 9)

        # Left column
        left_x = 40
        right_x = width - 250

        # Préstamo No.
        pdf.drawString(left_x, y_position, f"Préstamo No.")
        pdf.drawString(left_x + 80, y_position, f": {self.loan.loan_number}")
        y_position -= 12

        # Deudor
        customer = self.loan.customer
        pdf.drawString(left_x, y_position, f"Deudor")
        pdf.drawString(left_x + 80, y_position, f": {customer.get_full_name().upper()}")
        # Cedula on the right
        formatted_cedula = self._format_cedula(customer.id_number)
        pdf.drawRightString(width - 40, y_position, f"Cedula: {formatted_cedula}")
        y_position -= 12

        # Dirección
        pdf.drawString(left_x, y_position, f"Dirección")
        address = customer.address_line1 or ""
        pdf.drawString(left_x + 80, y_position, f": {address}")
        y_position -= 12

        # Teléfono
        pdf.drawString(left_x, y_position, f"Teléfono")
        pdf.drawString(left_x + 80, y_position, f": {customer.phone}")
        y_position -= 12

        # Acreedor (tenant name)
        pdf.drawString(left_x, y_position, f"Acreedor")
        # Get tenant from current connection
        tenant = connection.tenant
        acreedor = getattr(tenant, 'business_name', '') if tenant else ''
        pdf.drawString(left_x + 80, y_position, f": {acreedor}")
        y_position -= 12

        # Financial Information - Two columns
        # Get period letter
        period_letter = self._get_period_letter()

        # Left side
        pdf.drawString(left_x, y_position, f"Monto Préstamo :")
        simbolo = simbolo_moneda(self.loan.principal_amount.currency.code)
        pdf.drawString(left_x + 90, y_position, f"{simbolo} {float(self.loan.principal_amount.amount):,.2f}")

        # Right side - Interest rate per period
        interest_per_period = self._get_interest_per_period()
        pdf.drawRightString(width - 150, y_position, f"Int/Acr.: {interest_per_period}%{period_letter}")
        y_position -= 12

        # Fecha Préstamo
        pdf.drawString(left_x, y_position, f"Fecha Préstamo :")
        fecha_prestamo = self.loan.disbursement_date.strftime('%d/%m/%Y') if self.loan.disbursement_date else 'N/A'
        pdf.drawString(left_x + 90, y_position, fecha_prestamo)

        # Comisión (assuming 0 for now)
        pdf.drawRightString(width - 150, y_position, f"Comisión: 0.00%{period_letter}")
        y_position -= 12

        # Balance/Capital
        outstanding = float(self.loan.outstanding_balance.amount)
        pdf.drawString(left_x, y_position, f"Balance/Capital:")
        pdf.drawString(left_x + 90, y_position, f"{simbolo} {outstanding:,.2f}")

        # Mora rate (assuming 0 for now)
        pdf.drawRightString(width - 150, y_position, f"Mora    : 0.00%{period_letter}")
        y_position -= 12

        # Balance Real
        pdf.drawString(left_x, y_position, f"Balance Real   :")
        pdf.drawString(left_x + 90, y_position, f"{simbolo} {outstanding:,.2f}")

        # Tiempo (period description)
        tiempo = self._get_period_description()
        pdf.drawRightString(width - 150, y_position, f"Tiempo  : {tiempo}")
        y_position -= 12

        # Balance/Cuotas
        total_balance = self._calculate_total_balance()
        pdf.drawString(left_x, y_position, f"Balance/Cuotas :")
        pdf.drawString(left_x + 90, y_position, f"{total_balance:,.2f}")

        # Int.Tot. (total interest rate)
        pdf.drawRightString(width - 150, y_position, f"Int.Tot.: {self.loan.interest_rate}%{period_letter}")
        y_position -= 15

        # Separator line
        pdf.line(left_x, y_position, width - 40, y_position)
        y_position -= 15

        # Table Header
        headers = ["CUOTA#", "FECHA", "MONTO-CUOTA", "CAPITAL", "INTERES", "MORA", "OTROS", "SALDO/CUOTA"]

        # Draw header
        col_widths = [50, 70, 80, 70, 70, 60, 60, 80]
        x_pos = left_x
        pdf.setFont("Helvetica-Bold", 8)
        for i, header in enumerate(headers):
            if i == 0:
                pdf.drawString(x_pos, y_position, header)
            elif i == 1:
                pdf.drawString(x_pos, y_position, header)
            else:
                # Right align numeric headers
                pdf.drawRightString(x_pos + col_widths[i], y_position, header)
            x_pos += col_widths[i]

        y_position -= 12
        pdf.line(left_x, y_position, width - 40, y_position)
        y_position -= 12

        # Get payment schedules
        schedules = self.loan.payment_schedules.all().order_by('installment_number')

        # Data rows
        pdf.setFont("Helvetica", 8)
        total_capital = Decimal('0.00')
        total_interest = Decimal('0.00')
        total_mora = Decimal('0.00')
        total_otros = Decimal('0.00')
        total_saldo = Decimal('0.00')

        for schedule in schedules:
            # Check if we need a new page
            if y_position < 80:
                # Draw footer before starting new page
                self._draw_footer(pdf, width)
                pdf.showPage()
                page_num += 1
                y_position = height - 40
                pdf.setFont("Helvetica", 8)

            # Prepare row data
            cuota_num = f"{schedule.installment_number}/{schedules.count()}"
            fecha = schedule.due_date.strftime('%d/%m/%Y')
            monto_cuota = float(schedule.total_amount.amount)
            capital = float(schedule.principal_amount.amount)
            interes = float(schedule.interest_amount.amount)
            mora = float(schedule.late_fee_amount.amount) if schedule.late_fee_amount else 0.00
            otros = 0.00  # Not in current model
            saldo_cuota = float(saldo_de_cuota(schedule))

            # Update totals
            total_capital += Decimal(str(capital))
            total_interest += Decimal(str(interes))
            total_mora += Decimal(str(mora))
            total_otros += Decimal(str(otros))
            total_saldo += Decimal(str(saldo_cuota))

            # Draw row
            x_pos = left_x

            # CUOTA#
            pdf.drawString(x_pos, y_position, cuota_num)
            x_pos += col_widths[0]

            # FECHA
            pdf.drawString(x_pos, y_position, fecha)
            x_pos += col_widths[1]

            # MONTO-CUOTA
            pdf.drawRightString(x_pos + col_widths[2], y_position, f"{monto_cuota:,.2f}")
            x_pos += col_widths[2]

            # CAPITAL
            pdf.drawRightString(x_pos + col_widths[3], y_position, f"{capital:,.2f}")
            x_pos += col_widths[3]

            # INTERES
            pdf.drawRightString(x_pos + col_widths[4], y_position, f"{interes:,.2f}")
            x_pos += col_widths[4]

            # MORA
            pdf.drawRightString(x_pos + col_widths[5], y_position, f"{mora:,.2f}")
            x_pos += col_widths[5]

            # OTROS
            pdf.drawRightString(x_pos + col_widths[6], y_position, f"{otros:,.2f}")
            x_pos += col_widths[6]

            # SALDO/CUOTA
            pdf.drawRightString(x_pos + col_widths[7], y_position, f"{saldo_cuota:,.2f}")

            y_position -= 12

        # Totals separator
        y_position -= 5
        pdf.line(left_x + col_widths[0] + col_widths[1], y_position, width - 40, y_position)
        y_position -= 12

        # Draw totals
        pdf.setFont("Helvetica-Bold", 8)
        x_pos = left_x + col_widths[0] + col_widths[1]

        # Skip MONTO-CUOTA column
        x_pos += col_widths[2]

        # CAPITAL total
        pdf.drawRightString(x_pos + col_widths[3], y_position, f"{float(total_capital):,.2f}")
        x_pos += col_widths[3]

        # INTERES total
        pdf.drawRightString(x_pos + col_widths[4], y_position, f"{float(total_interest):,.2f}")
        x_pos += col_widths[4]

        # MORA total
        pdf.drawRightString(x_pos + col_widths[5], y_position, f"{float(total_mora):,.2f}")
        x_pos += col_widths[5]

        # OTROS total
        pdf.drawRightString(x_pos + col_widths[6], y_position, f"{float(total_otros):,.2f}")
        x_pos += col_widths[6]

        # SALDO/CUOTA total
        total_balance_cuotas = float(total_capital) + float(total_interest)
        pdf.drawRightString(x_pos + col_widths[7], y_position, f"{total_balance_cuotas:,.2f}")

        # Draw footer on last page
        self._draw_footer(pdf, width)

        # Save PDF
        pdf.save()

        # Get the value of the BytesIO buffer and return it
        pdf_data = self.buffer.getvalue()
        self.buffer.close()
        return pdf_data

    def _get_interest_per_period(self):
        """Tasa por período en % (la tasa del préstamo es MENSUAL)."""
        from .amortization import normalize_method, period_rate

        if normalize_method(self.loan.interest_type) == 'variable_rd':
            # Variable RD: la tasa se aplica directa a cada período
            return f"{self.loan.interest_rate:.2f}"
        rate = period_rate(self.loan.interest_rate, self.loan.payment_frequency) * 100
        return f"{rate:.2f}"

    def _get_period_description(self):
        """Get human-readable period description"""
        num_payments = self.loan.term_months
        frequency = self.loan.payment_frequency

        if frequency == 'monthly':
            return f"{num_payments} Meses"
        elif frequency == 'biweekly':
            return f"{num_payments} Quincenas"
        elif frequency == 'weekly':
            return f"{num_payments} Semanas"
        elif frequency == 'daily':
            return f"{num_payments} Días"
        elif frequency == 'quarterly':
            return f"{num_payments} Trimestres"

        return f"{num_payments} Períodos"

    def _calculate_total_balance(self):
        """Calculate total balance (sum of all payment amounts including outstanding)"""
        schedules = self.loan.payment_schedules.all()
        total = sum(float(saldo_de_cuota(s)) for s in schedules)
        return total


_CONCEPTO_RECIBO = {'late_fee': 'la mora', 'interest': 'el interés', 'principal': 'el capital'}


def nota_de_reparto(politica) -> str:
    """Frase del recibo que dice cómo se reparte un pago con la política de la financiera."""
    a, b, c = (_CONCEPTO_RECIBO[k] for k in politica.orden)
    if politica.modo == 'por_concepto':
        return f'El pago cubre primero {a} de las cuotas vencidas y la siguiente, luego {b} y luego {c}.'
    sin_articulo = ', '.join(x.split(' ', 1)[1] for x in (a, b))
    return (
        'El pago se reparte cuota por cuota, de la más vieja a la más nueva: '
        f"{sin_articulo} y {c.split(' ', 1)[1]}."
    )


class PaymentReceiptReport:
    """
    Generates a professional payment receipt (Recibo de Pago) PDF in portrait format.
    """

    PAYMENT_METHOD_LABELS = {
        'cash': 'Efectivo',
        'check': 'Cheque',
        'bank_transfer': 'Transferencia',
        'card': 'Tarjeta',
        'mobile_payment': 'Pago Móvil',
    }

    def __init__(self, payment: LoanPayment):
        self.payment = payment
        self.buffer = BytesIO()

    def _format_cedula(self, cedula: str) -> str:
        """Format cedula with dashes (XXX-XXXXXXX-X)"""
        if not cedula:
            return ''
        clean = cedula.replace('-', '').replace(' ', '')
        if len(clean) == 11:
            return f"{clean[:3]}-{clean[3:10]}-{clean[10]}"
        return cedula

    def _fmt_money(self, value) -> str:
        """Format a Decimal/Money value como `RD$ X,XXX.XX` / `US$ X,XXX.XX` (moneda del pago)."""
        try:
            amount = float(value.amount) if hasattr(value, 'amount') else float(value)
        except (AttributeError, TypeError, ValueError):
            amount = 0.0
        return f"{simbolo_moneda(self.payment.amount.currency.code)} {amount:,.2f}"

    def _draw_footer(self, pdf, width):
        """Draw footer on current page"""
        pdf.saveState()
        pdf.setFont("Helvetica", 7)
        pdf.setFillColorRGB(0.5, 0.5, 0.5)
        now_str = datetime.now().strftime('%d/%m/%Y %H:%M')
        footer_text = f"Generado por CrediFlux — {now_str}"
        pdf.drawCentredString(width / 2, 20, footer_text)
        pdf.restoreState()

    def generate(self):
        """Generate a cleaner Stripe-like financial receipt PDF and return bytes."""
        pdf = canvas.Canvas(self.buffer, pagesize=letter)
        width, height = letter

        payment = self.payment
        loan = payment.loan
        customer = loan.customer
        schedule = payment.schedule
        tenant = connection.tenant

        primary = colors.HexColor('#163300')
        accent = colors.HexColor('#FFE026')
        border = colors.HexColor('#E5E7EB')
        muted = colors.HexColor('#64748B')
        text = colors.HexColor('#0F172A')
        soft = colors.HexColor('#F8FAFC')
        success = colors.HexColor('#166534')

        left = 44
        right = width - 44
        content_w = right - left
        top = height - 44

        tenant_name = getattr(tenant, 'business_name', None) or 'CrediFlux'
        tenant_address = getattr(tenant, 'address', None) or ''
        tenant_tax_id = getattr(tenant, 'tax_id', None) or ''
        tenant_phone = getattr(tenant, 'phone', None) or ''
        tenant_email = getattr(tenant, 'email', None) or ''

        def mono_money(value, size=10):
            pdf.setFont('Courier-Bold', size)
            return self._fmt_money(value)

        # Page background card
        pdf.setFillColor(colors.white)
        pdf.setStrokeColor(border)
        pdf.roundRect(left - 12, 52, content_w + 24, height - 102, 14, stroke=1, fill=1)

        # Header left: tenant identity
        logo_drawn = False
        logo_x = left
        if tenant and hasattr(tenant, 'logo') and tenant.logo:
            try:
                logo_path = os.path.join(settings.MEDIA_ROOT, str(tenant.logo))
                if os.path.exists(logo_path):
                    pdf.drawImage(logo_path, logo_x, top - 34, width=78, height=34,
                                  preserveAspectRatio=True, mask='auto')
                    logo_drawn = True
            except Exception:
                logo_drawn = False

        text_x = logo_x + (92 if logo_drawn else 0)
        pdf.setFillColor(text)
        pdf.setFont('Helvetica-Bold', 17)
        pdf.drawString(text_x, top - 8, tenant_name)
        pdf.setFillColor(muted)
        pdf.setFont('Helvetica', 8.5)
        info_lines = []
        if tenant_address:
            info_lines.append(tenant_address[:80])
        meta = ' • '.join([part for part in [tenant_tax_id and f'RNC {tenant_tax_id}', tenant_phone, tenant_email] if part])
        if meta:
            info_lines.append(meta)
        current_info_y = top - 22
        for line in info_lines[:2]:
            pdf.drawString(text_x, current_info_y, line)
            current_info_y -= 11

        # Header right: document meta
        pdf.setFillColor(text)
        pdf.setFont('Helvetica-Bold', 22)
        pdf.drawRightString(right, top - 8, 'Recibo de pago')
        pdf.setFillColor(muted)
        pdf.setFont('Helvetica', 8.5)
        pdf.drawRightString(right, top - 22, f'Recibo {payment.payment_number}')
        pdf.drawRightString(right, top - 33, f'Fecha {payment.payment_date.strftime("%d/%m/%Y") if payment.payment_date else "N/A"}')
        pdf.drawRightString(right, top - 44, f'Préstamo {loan.loan_number}')

        pdf.setFillColor(accent)
        pdf.rect(left, top - 58, content_w, 2, stroke=0, fill=1)

        # Bill to / details section like Stripe
        section_top = top - 82
        left_col = left
        right_col = left + 315

        pdf.setFillColor(muted)
        pdf.setFont('Helvetica', 8)
        pdf.drawString(left_col, section_top, 'RECIBIDO DE')
        pdf.setFillColor(text)
        pdf.setFont('Helvetica-Bold', 11)
        pdf.drawString(left_col, section_top - 13, customer.get_full_name().upper())
        pdf.setFont('Helvetica', 9)
        pdf.drawString(left_col, section_top - 27, f'Cédula: {self._format_cedula(customer.id_number or "") or "N/A"}')
        pdf.drawString(left_col, section_top - 39, f'Teléfono: {customer.phone or "N/A"}')

        pdf.setFillColor(muted)
        pdf.setFont('Helvetica', 8)
        pdf.drawString(right_col, section_top, 'DETALLE')
        draw_y = section_top - 13
        detail_rows = [
            ('Método de pago', self.PAYMENT_METHOD_LABELS.get(payment.payment_method, payment.payment_method or 'N/A')),
            ('Referencia', payment.reference_number or 'N/A'),
            ('Estado del préstamo', loan.get_status_display()),
            ('Cuota aplicada', f'{schedule.installment_number} de {loan.payment_schedules.count()}' if schedule else 'Aplicación general'),
        ]
        for label, value in detail_rows:
            pdf.setFillColor(muted)
            pdf.setFont('Helvetica', 8)
            pdf.drawString(right_col, draw_y, label)
            pdf.setFillColor(text)
            pdf.setFont('Helvetica-Bold', 9)
            pdf.drawString(right_col + 120, draw_y, str(value))
            draw_y -= 12

        # Amount hero, no heavy box
        amount_top = section_top - 78
        pdf.setStrokeColor(border)
        pdf.line(left, amount_top, right, amount_top)
        pdf.setFillColor(muted)
        pdf.setFont('Helvetica', 8)
        pdf.drawString(left, amount_top - 18, 'MONTO RECIBIDO')
        pdf.setFillColor(primary)
        pdf.setFont('Courier-Bold', 28)
        pdf.drawString(left, amount_top - 46, self._fmt_money(payment.amount))
        pdf.setFillColor(muted)
        pdf.setFont('Helvetica', 8)
        pdf.drawRightString(right, amount_top - 18, 'NUEVO BALANCE DE CAPITAL')
        _antes, nuevo_balance = balance_de_capital(payment)
        pdf.setFillColor(success if nuevo_balance <= 0 else text)
        pdf.setFont('Courier-Bold', 18)
        pdf.drawRightString(right, amount_top - 42, self._fmt_money(nuevo_balance))

        # Table section like Stripe invoice rows
        table_top = amount_top - 78
        pdf.setFillColor(text)
        pdf.setFont('Helvetica-Bold', 11)
        pdf.drawString(left, table_top, 'Desglose financiero')

        header_y = table_top - 20
        pdf.setFillColor(muted)
        pdf.setFont('Helvetica', 8)
        pdf.drawString(left, header_y, 'CONCEPTO')
        pdf.drawRightString(right - 120, header_y, 'DESCRIPCIÓN')
        pdf.drawRightString(right, header_y, 'MONTO')
        pdf.setStrokeColor(border)
        pdf.line(left, header_y - 6, right, header_y - 6)

        row_y = header_y - 22
        piso = 250  # por debajo no caben los totales, la nota y las firmas

        def nueva_pagina():
            nonlocal row_y
            self._draw_footer(pdf, width)
            pdf.showPage()
            row_y = height - 60

        def fila(title, desc, amount, bold=False):
            nonlocal row_y
            if row_y < piso:
                nueva_pagina()
            pdf.setFillColor(text)
            pdf.setFont('Helvetica-Bold' if bold else 'Helvetica', 9)
            pdf.drawString(left, row_y, title)
            pdf.setFillColor(muted)
            pdf.setFont('Helvetica', 8.5)
            if desc:
                pdf.drawRightString(right - 120, row_y, desc)
            pdf.setFillColor(text)
            pdf.setFont('Courier-Bold', 10)
            pdf.drawRightString(right, row_y, self._fmt_money(amount))
            pdf.setStrokeColor(border)
            pdf.line(left, row_y - 8, right, row_y - 8)
            row_y -= 20

        lineas = list(
            payment.allocations.select_related('schedule').order_by('schedule__installment_number', 'created_at')
        )
        if lineas:
            for a in lineas:
                n = a.schedule.installment_number
                if a.kind == 'abono':
                    fila('Abono a capital', f'Reduce las últimas cuotas (cuota {n})', a.principal_paid)
                    if a.interest_waived and a.interest_waived.amount > 0:
                        fila(f'Cuota {n} · interés condonado', 'No se cobra por el abono', a.interest_waived)
                    continue
                if a.late_fee_paid and a.late_fee_paid.amount > 0:
                    fila(f'Cuota {n} · mora', 'Cargo por atraso cubierto', a.late_fee_paid)
                if a.interest_paid and a.interest_paid.amount > 0:
                    fila(f'Cuota {n} · interés', 'Componente financiero aplicado', a.interest_paid)
                if a.principal_paid and a.principal_paid.amount > 0:
                    fila(f'Cuota {n} · capital', 'Reduce el principal del préstamo', a.principal_paid)
        else:
            # Préstamo sin cronograma: no hay líneas por cuota, sólo los totales del pago.
            fila('Capital pagado', 'Reduce el principal del préstamo', payment.principal_paid)
            fila('Interés pagado', 'Componente financiero aplicado', payment.interest_paid)
            fila('Mora pagada', 'Cargo por atraso cubierto', payment.late_fee_paid)
        fila('TOTAL', '', payment.amount, bold=True)
        if row_y < piso:
            nueva_pagina()

        # Totals block
        totals_top = row_y - 4
        pdf.setFillColor(text)
        pdf.setFont('Helvetica', 9)
        pdf.drawString(right - 180, totals_top, 'Total abonado acumulado')
        pdf.setFont('Courier-Bold', 10)
        pdf.drawRightString(right, totals_top, self._fmt_money(loan.total_paid))
        pdf.setFillColor(text)
        pdf.setFont('Helvetica', 9)
        pdf.drawString(right - 180, totals_top - 16, 'Interés acumulado pagado')
        pdf.setFont('Courier-Bold', 10)
        pdf.drawRightString(right, totals_top - 16, self._fmt_money(loan.total_interest_paid))
        pdf.setFillColor(text)
        pdf.setFont('Helvetica-Bold', 10)
        pdf.drawString(right - 180, totals_top - 36, 'Nuevo balance')
        pdf.setFont('Courier-Bold', 12)
        pdf.drawRightString(right, totals_top - 36, self._fmt_money(nuevo_balance))

        # Notes / explanation
        notes_top = totals_top - 72
        pdf.setStrokeColor(border)
        pdf.line(left, notes_top, right, notes_top)
        pdf.setFillColor(muted)
        pdf.setFont('Helvetica', 8)
        pdf.drawString(left, notes_top - 14, 'NOTA')
        pdf.setFont('Helvetica', 8.5)
        pdf.drawString(left, notes_top - 28, nota_de_reparto(politica_actual()))
        pdf.drawString(left, notes_top - 40, 'Solo la porción aplicada a capital reduce el balance pendiente del préstamo.')

        # Signature lines
        sig_y = 106
        line_len = 140
        pdf.setStrokeColor(colors.HexColor('#CBD5E1'))
        pdf.line(left, sig_y, left + line_len, sig_y)
        pdf.line(right - line_len, sig_y, right, sig_y)
        pdf.setFillColor(muted)
        pdf.setFont('Helvetica', 8)
        pdf.drawCentredString(left + line_len / 2, sig_y - 12, 'Firma del cliente')
        pdf.drawCentredString(right - line_len / 2, sig_y - 12, 'Caja / oficial')
        atendio = payment.created_by.get_full_name() if payment.created_by_id else ''
        if payment.created_by_id and not atendio:
            atendio = payment.created_by.get_username()
        if atendio:
            pdf.setFont('Helvetica', 8.5)
            pdf.drawCentredString(width / 2, sig_y - 34, f'Atendió: {atendio}')

        self._draw_footer(pdf, width)
        pdf.save()
        pdf_data = self.buffer.getvalue()
        self.buffer.close()
        return pdf_data


class CustomerStatementReport:
    """
    Generates an Estado de Cuenta (Customer Statement) PDF in portrait letter format.
    Shows all active loans and their payment schedules for a customer.
    """

    # Column widths for the schedule table (portrait, usable width ~532pt)
    COL_WIDTHS = [42, 62, 62, 62, 62, 52, 62, 64]  # sum = 468 (leaves room for margins)
    COL_HEADERS = ["CUOTA#", "FECHA", "MONTO", "CAPITAL", "INTERÉS", "MORA", "PAGADO", "BALANCE"]

    def __init__(self, customer: Customer):
        self.customer = customer
        self.buffer = BytesIO()

    def _fmt_money(self, value, moneda=None) -> str:
        """Format a Decimal/Money value como `RD$ X,XXX.XX`; sin `moneda`, la del propio Money."""
        try:
            amount = float(value.amount) if hasattr(value, 'amount') else float(value)
        except (AttributeError, TypeError, ValueError):
            amount = 0.0
        if moneda is None and hasattr(value, 'currency'):
            moneda = value.currency.code
        return f"{simbolo_moneda(moneda or 'DOP')} {amount:,.2f}"

    def _fmt_num(self, value) -> str:
        """Format a number as X,XXX.XX (no currency prefix)"""
        try:
            amount = float(value.amount) if hasattr(value, 'amount') else float(value)
        except (AttributeError, TypeError, ValueError):
            amount = 0.0
        return f"{amount:,.2f}"

    RESUMEN = (
        ('cartera', 'Total cartera activa:'),
        ('pagado', 'Total pagado:'),
        ('pendiente', 'Total pendiente:'),
        ('mora', 'Total mora:'),
    )

    def _totales_por_moneda(self, loans):
        """`{moneda: {cartera, pagado, pendiente, mora}}` de los préstamos, sin mezclar monedas.

        Pagado y mora salen de las cuotas (como los sub-totales de cada préstamo). La moneda
        por defecto de la financiera va primero; una moneda sin préstamos no aparece.
        """
        from django.db.models import Sum

        totales = {}
        for loan in loans:
            moneda = loan.principal_amount.currency.code
            cuotas = loan.payment_schedules.aggregate(
                pagado=Sum('paid_amount'), mora=Sum('late_fee_amount'),
            )
            t = totales.setdefault(moneda, dict.fromkeys(('cartera', 'pagado', 'pendiente', 'mora'), Decimal('0')))
            t['cartera'] += loan.principal_amount.amount
            t['pendiente'] += loan.outstanding_balance.amount
            t['pagado'] += cuotas['pagado'] or Decimal('0')
            t['mora'] += cuotas['mora'] or Decimal('0')
        defecto = getattr(connection.tenant, 'default_currency', None) or 'DOP'
        return {m: totales[m] for m in sorted(totales, key=lambda m: (m != defecto, m))}

    def _lineas_resumen(self, loans):
        """Líneas `(etiqueta, monto)` del resumen: cada total con una línea por moneda.

        Sin préstamos, cada total en 0 con la moneda por defecto de la financiera.
        """
        totales = self._totales_por_moneda(loans)
        if not totales:
            defecto = getattr(connection.tenant, 'default_currency', None) or 'DOP'
            totales = {defecto: dict.fromkeys(('cartera', 'pagado', 'pendiente', 'mora'), Decimal('0'))}
        lineas = []
        for clave, etiqueta in self.RESUMEN:
            for i, (moneda, t) in enumerate(totales.items()):
                lineas.append((etiqueta if i == 0 else '', formato_monto(t[clave], moneda)))
        return lineas

    def _format_cedula(self, cedula: str) -> str:
        if not cedula:
            return ''
        clean = cedula.replace('-', '').replace(' ', '')
        if len(clean) == 11:
            return f"{clean[:3]}-{clean[3:10]}-{clean[10]}"
        return cedula

    def _draw_footer(self, pdf, width):
        pdf.saveState()
        pdf.setFont("Helvetica", 7)
        pdf.setFillColorRGB(0.5, 0.5, 0.5)
        now_str = datetime.now().strftime('%d/%m/%Y %H:%M')
        footer_text = f"Generado por CrediFlux — {now_str}"
        pdf.drawCentredString(width / 2, 20, footer_text)
        pdf.restoreState()

    def _check_page(self, pdf, y, width, height, min_y=80):
        """Start a new page if y is below min_y. Returns new y."""
        if y < min_y:
            self._draw_footer(pdf, width)
            pdf.showPage()
            pdf.setFont("Helvetica", 9)
            return height - 40
        return y

    def generate(self):
        """Generate the customer statement PDF and return bytes."""
        pdf = canvas.Canvas(self.buffer, pagesize=letter)
        width, height = letter  # 612 x 792

        left = 40
        right = width - 40
        y = height - 40

        tenant = connection.tenant
        customer = self.customer

        # --- Logo ---
        logo_height = 0
        if tenant and hasattr(tenant, 'logo') and tenant.logo:
            try:
                logo_path = os.path.join(settings.MEDIA_ROOT, str(tenant.logo))
                if os.path.exists(logo_path):
                    logo_width = 70
                    logo_height = 45
                    pdf.drawImage(logo_path, left, y - logo_height,
                                  width=logo_width, height=logo_height,
                                  preserveAspectRatio=True, mask='auto')
            except Exception as e:
                print(f"Warning: Could not load tenant logo: {e}")
                logo_height = 0

        # --- Tenant header ---
        header_x = left + (80 if logo_height > 0 else 0)
        business_name = getattr(tenant, 'business_name', '') if tenant else ''
        tenant_address = getattr(tenant, 'address', '') if tenant else ''
        tax_id = getattr(tenant, 'tax_id', '') if tenant else ''

        pdf.setFont("Helvetica-Bold", 11)
        pdf.drawString(header_x, y - 10, business_name.upper())
        pdf.setFont("Helvetica", 8)
        if tenant_address:
            pdf.drawString(header_x, y - 22, tenant_address)
        if tax_id:
            pdf.drawString(header_x, y - 33, f"RNC: {tax_id}")

        # Date top-right
        pdf.setFont("Helvetica", 8)
        pdf.drawRightString(right, y - 10, datetime.now().strftime('%d/%m/%Y'))

        y -= max(logo_height + 10, 50)

        # --- Title ---
        pdf.setFont("Helvetica-Bold", 15)
        title = "ESTADO DE CUENTA"
        pdf.drawCentredString(width / 2, y, title)
        y -= 6

        # Underline title
        pdf.setLineWidth(1.5)
        title_w = pdf.stringWidth(title, "Helvetica-Bold", 15)
        pdf.line((width - title_w) / 2, y, (width + title_w) / 2, y)
        y -= 16

        # --- Customer section ---
        pdf.setLineWidth(0.5)
        pdf.setFont("Helvetica-Bold", 9)
        pdf.drawString(left, y, "DATOS DEL CLIENTE")
        y -= 12

        label_w = 85
        pdf.setFont("Helvetica", 9)

        def draw_kv(label, value):
            nonlocal y
            pdf.setFont("Helvetica-Bold", 9)
            pdf.drawString(left, y, label)
            pdf.setFont("Helvetica", 9)
            pdf.drawString(left + label_w, y, f": {value}")
            y -= 12

        draw_kv("Cliente", customer.get_full_name().upper())
        draw_kv("Cédula", self._format_cedula(customer.id_number))
        draw_kv("Teléfono", str(customer.phone or ''))
        cust_address = customer.address_line1 or ''
        if customer.city:
            cust_address += f", {customer.city}"
        draw_kv("Dirección", cust_address)
        if customer.email:
            draw_kv("Email", customer.email)

        y -= 5
        pdf.line(left, y, right, y)
        y -= 14

        # --- Loans ---
        active_loans = customer.loans.filter(
            status__in=['active', 'approved', 'disbursed']
        ).order_by('created_at')

        for loan in active_loans:
            y = self._check_page(pdf, y, width, height, min_y=120)

            # --- Loan header ---
            pdf.setFont("Helvetica-Bold", 9)
            loan_type = loan.get_loan_type_display() if hasattr(loan, 'get_loan_type_display') else loan.loan_type
            disbursed = loan.disbursement_date.strftime('%d/%m/%Y') if loan.disbursement_date else 'N/D'
            pdf.drawString(left, y,
                f"Préstamo: {loan.loan_number}  |  Tipo: {loan_type}  |  Estado: {loan.get_status_display()}  |  Desembolso: {disbursed}")
            y -= 11
            pdf.setFont("Helvetica", 9)
            pdf.drawString(left, y,
                f"Principal: {self._fmt_money(loan.principal_amount)}  |  "
                f"Tasa: {loan.interest_rate}%  |  "
                f"Balance pendiente: {self._fmt_money(loan.outstanding_balance)}")
            y -= 8
            pdf.setLineWidth(0.3)
            pdf.line(left, y, right, y)
            y -= 11

            # --- Column headers ---
            pdf.setFont("Helvetica-Bold", 7.5)
            x = left
            for i, header in enumerate(self.COL_HEADERS):
                if i == 0:
                    pdf.drawString(x, y, header)
                elif i == 1:
                    pdf.drawString(x, y, header)
                else:
                    pdf.drawRightString(x + self.COL_WIDTHS[i], y, header)
                x += self.COL_WIDTHS[i]

            y -= 10
            pdf.setLineWidth(0.5)
            pdf.line(left, y, right, y)
            y -= 10

            # --- Schedule rows ---
            schedules = loan.payment_schedules.all().order_by('installment_number')
            total_count = schedules.count()

            sub_capital = Decimal('0.00')
            sub_interest = Decimal('0.00')
            sub_mora = Decimal('0.00')
            sub_pagado = Decimal('0.00')

            today = datetime.now().date()

            for sched in schedules:
                y = self._check_page(pdf, y, width, height)

                is_overdue = (
                    sched.status in ('pending', 'overdue', 'partial') and
                    sched.due_date < today
                )

                if is_overdue:
                    pdf.setFillColorRGB(0.75, 0.1, 0.1)  # Red for overdue
                else:
                    pdf.setFillColorRGB(0, 0, 0)

                pdf.setFont("Helvetica", 7.5)

                capital = sched.principal_amount.amount
                interest = sched.interest_amount.amount
                mora = sched.late_fee_amount.amount if sched.late_fee_amount else Decimal('0.00')
                pagado = sched.paid_amount.amount if sched.paid_amount else Decimal('0.00')
                balance = saldo_de_cuota(sched)

                sub_capital += capital
                sub_interest += interest
                sub_mora += mora
                sub_pagado += pagado

                x = left
                cuota_label = f"{sched.installment_number}/{total_count}"
                fecha_label = sched.due_date.strftime('%d/%m/%Y')

                pdf.drawString(x, y, cuota_label)
                x += self.COL_WIDTHS[0]
                pdf.drawString(x, y, fecha_label)
                x += self.COL_WIDTHS[1]
                pdf.drawRightString(x + self.COL_WIDTHS[2], y, self._fmt_num(sched.total_amount))
                x += self.COL_WIDTHS[2]
                pdf.drawRightString(x + self.COL_WIDTHS[3], y, self._fmt_num(capital))
                x += self.COL_WIDTHS[3]
                pdf.drawRightString(x + self.COL_WIDTHS[4], y, self._fmt_num(interest))
                x += self.COL_WIDTHS[4]
                pdf.drawRightString(x + self.COL_WIDTHS[5], y, self._fmt_num(mora))
                x += self.COL_WIDTHS[5]
                pdf.drawRightString(x + self.COL_WIDTHS[6], y, self._fmt_num(pagado))
                x += self.COL_WIDTHS[6]
                pdf.drawRightString(x + self.COL_WIDTHS[7], y, self._fmt_num(balance))

                y -= 10

            # Reset color
            pdf.setFillColorRGB(0, 0, 0)

            # --- Loan sub-totals ---
            y = self._check_page(pdf, y, width, height)
            pdf.setLineWidth(0.3)
            pdf.line(left + self.COL_WIDTHS[0] + self.COL_WIDTHS[1], y, right, y)
            y -= 10

            pdf.setFont("Helvetica-Bold", 7.5)
            x = left + self.COL_WIDTHS[0] + self.COL_WIDTHS[1]
            pdf.drawRightString(x + self.COL_WIDTHS[2], y, "Sub-totales:")
            x += self.COL_WIDTHS[2]
            pdf.drawRightString(x + self.COL_WIDTHS[3], y, self._fmt_num(sub_capital))
            x += self.COL_WIDTHS[3]
            pdf.drawRightString(x + self.COL_WIDTHS[4], y, self._fmt_num(sub_interest))
            x += self.COL_WIDTHS[4]
            pdf.drawRightString(x + self.COL_WIDTHS[5], y, self._fmt_num(sub_mora))
            x += self.COL_WIDTHS[5]
            pdf.drawRightString(x + self.COL_WIDTHS[6], y, self._fmt_num(sub_pagado))

            y -= 16

        # --- Summary block ---
        y = self._check_page(pdf, y, width, height, min_y=120)
        pdf.setLineWidth(1)
        pdf.line(left, y, right, y)
        y -= 14

        pdf.setFont("Helvetica-Bold", 9)
        pdf.drawString(left, y, "RESUMEN GENERAL")
        y -= 12

        sum_label_w = 150
        pdf.setFont("Helvetica", 9)

        def draw_summary(label, value_str):
            nonlocal y
            pdf.setFont("Helvetica-Bold", 9)
            pdf.drawString(left, y, label)
            pdf.setFont("Helvetica", 9)
            pdf.drawRightString(left + sum_label_w + 120, y, value_str)
            y -= 12

        for label, valor in self._lineas_resumen(active_loans):
            y = self._check_page(pdf, y, width, height)
            draw_summary(label, valor)

        # --- Footer ---
        self._draw_footer(pdf, width)
        pdf.save()

        pdf_data = self.buffer.getvalue()
        self.buffer.close()
        return pdf_data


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
        self.moneda = data.get('currency') or getattr(connection.tenant, 'default_currency', None) or 'DOP'
        self.issued_on = issued_on or timezone.localdate()
        self.buffer = BytesIO()

    @staticmethod
    def _num(value) -> str:
        return f"{Decimal(str(value)):,.2f}"

    def _money(self, value) -> str:
        return f"{simbolo_moneda(self.moneda)} {self._num(value)}"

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
