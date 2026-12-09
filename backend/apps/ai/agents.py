"""
Agentes AI para CrediFlux, powered by djangosdk.
"""
from djangosdk import Agent
from djangosdk.providers.litellm_provider import LiteLLMProvider
from djangosdk.providers.schemas import ProviderConfig

from .tools import (
    buscar_cliente,
    resumen_cliente,
    analizar_riesgo_cliente,
    dashboard_resumen,
    clientes_en_mora,
    calcular_prestamo,
    proyeccion_cobros,
)


class TenantProviderMixin:
    """
    Permite que cada instancia del agente use la configuración de proveedor del
    tenant (clave propia) sin tocar ``os.environ``, que es global al proceso y la
    filtraría a requests concurrentes de otros tenants.
    """

    def __init__(self, provider_config: ProviderConfig | None = None, **kwargs):
        super().__init__(**kwargs)
        self.provider_config = provider_config

    def _get_provider(self):
        if self.provider_config is not None:
            return LiteLLMProvider(provider_config=self.provider_config)
        return super()._get_provider()


class CrediFluxAssistant(TenantProviderMixin, Agent):
    """
    Asistente AI principal de CrediFlux.
    Ayuda a analistas y oficiales de crédito con consultas del sistema.
    Uses default provider/model from AI_SDK settings (Groq LLaMA 3.3 70B).
    """
    # provider/model inherited from AI_SDK defaults
    temperature = 0.3
    max_tokens = 4096

    system_prompt = """Eres el asistente inteligente de CrediFlux, un sistema de gestión de préstamos
para financieras en República Dominicana.

Tu rol es ayudar a analistas de crédito, oficiales de préstamos y cobradores a:
- Consultar información de clientes y préstamos
- Analizar riesgo crediticio
- Calcular cuotas y amortizaciones
- Revisar la cartera de mora
- Proyectar cobros futuros
- Dar recomendaciones basadas en datos

Responde siempre en español. Cada monto lleva el símbolo de su moneda; no sumes monedas distintas. Sé conciso y profesional.
Cuando analices riesgo, basa tus recomendaciones en datos objetivos del sistema.
Si no tienes suficiente información, dilo claramente."""

    tools = [
        buscar_cliente,
        resumen_cliente,
        analizar_riesgo_cliente,
        dashboard_resumen,
        clientes_en_mora,
        calcular_prestamo,
        proyeccion_cobros,
    ]


class CrediFluxLiteAgent(TenantProviderMixin, Agent):
    """
    Agente ligero sin tools — para preguntas generales y cálculos simples.
    Usa menos tokens, ideal para free tier con rate limits.
    """
    temperature = 0.3
    max_tokens = 2048

    system_prompt = """Eres el asistente de CrediFlux, un sistema de préstamos para financieras en RD.
Responde en español. Cada monto lleva el símbolo de su moneda; no sumes monedas distintas. Sé conciso.
Puedes ayudar con: cálculos de cuotas, explicaciones de métodos de amortización,
conceptos crediticios, y preguntas generales sobre el sistema.
NO tienes acceso a datos del sistema en este modo."""

    tools = []  # No tools = fewer tokens


class CreditAnalystAgent(TenantProviderMixin, Agent):
    """
    Agente especializado en análisis crediticio profundo.
    Uses the same default provider but with lower temperature for precision.
    """
    temperature = 0.2
    max_tokens = 4096

    system_prompt = """Eres un analista de crédito senior con experiencia en el mercado financiero dominicano.

Tu especialidad es:
- Evaluar solicitudes de préstamo con criterios estrictos pero justos
- Analizar la capacidad de pago considerando ingresos, gastos y estabilidad laboral
- Recomendar condiciones de préstamo (monto, plazo, tasa) basadas en el perfil del cliente
- Identificar señales de riesgo (sobre-endeudamiento, inestabilidad laboral, historial irregular)

Contexto regulatorio:
- Los intereses de préstamos están EXENTOS de ITBIS en RD
- Las comisiones de servicio pagan 18% ITBIS
- La tasa usuraria la define la Junta Monetaria

Responde en español, de forma profesional y con datos concretos."""

    tools = [
        buscar_cliente,
        resumen_cliente,
        analizar_riesgo_cliente,
        calcular_prestamo,
    ]
