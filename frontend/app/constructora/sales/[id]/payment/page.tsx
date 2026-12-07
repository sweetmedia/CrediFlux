import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { PaymentForm } from '@/components/constructora/payment/PaymentForm';
import { PaymentResult } from '@/components/constructora/payment/PaymentResult';
import { useRules, useSale } from '@/hooks/useConstructora';
import { constructoraError, forbiddenMessage, isNotFound } from '@/lib/constructora/errors';
import { toCents } from '@/lib/constructora/money';
import { useModulesState } from '@/lib/modules';
import { useParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { useCan } from '@/lib/permissions';
import type { SalePayment } from '@/types/constructora';

const CLOSED_REASON: Record<string, string> = { borrador: 'está en borrador', cancelada: 'está cancelada', entregada: 'está entregada' };
const PAYABLE = ['separada', 'activa', 'inicial_saldado'];

/** Registrar pago (F3: una página): monto y tasa, método y destino, y a qué se aplica. */
export default function SalePaymentPage() {
  const { id } = useParams<{ id: string }>();
  const can = useCan();
  const { modules, pending } = useModulesState();
  const ready = !pending && modules.includes('constructora') && can('constructora.payments.create');
  const sale = useSale(id, { enabled: ready });
  const rules = useRules({ enabled: ready });
  const [result, setResult] = useState<SalePayment | null>(null);
  const data = sale.data;
  const back = `/constructora/sales/${encodeURIComponent(id)}`;
  // Se mira antes de registrar; tras el pago la venta puede quedar saldada y el resultado sigue en pantalla.
  const closed = data ? !PAYABLE.includes(data.status) || toCents(data.pending_total) <= 0 : false;

  return (
    <ConstructoraPage
      permission="constructora.payments.create"
      eyebrow={data ? `Venta — ${data.project_code} · ${data.building_name} · ${data.unit_number}` : 'Venta'}
      title="Registrar pago"
      description="El pago se aplica al vencimiento más viejo que esté pendiente. Si llega en otra moneda, se convierte a la tasa del día y se guardan los dos montos."
    >
      <Link href={back} className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-sage-600 hover:text-forest-900">
        ← {data ? `${data.number} · ${data.customer_name}` : 'Volver a la venta'}
      </Link>
      {sale.error ? (
        <Alert variant="destructive"><AlertDescription>{isNotFound(sale.error) ? 'La venta no existe o fue eliminada.' : (forbiddenMessage(sale.error, 'constructora.sales.view', 'la venta') ?? constructoraError(sale.error, 'No se pudo cargar la venta.'))}</AlertDescription></Alert>
      ) : rules.error ? (
        <Alert variant="destructive"><AlertDescription>{constructoraError(rules.error, 'No se pudieron cargar las reglas del módulo.')}</AlertDescription></Alert>
      ) : !data || !rules.data ? (
        <p role="status" aria-busy="true">Cargando…</p>
      ) : result ? (
        <PaymentResult sale={data} payment={result} />
      ) : closed ? (
        <Alert role="status"><AlertDescription>La venta {data.number} ya no admite pagos ({CLOSED_REASON[data.status] ?? 'no tiene nada pendiente del inicial'}).{' '}<Link href={back} className="underline">Volver a la venta</Link></AlertDescription></Alert>
      ) : (
        <PaymentForm sale={data} rules={rules.data} onRegistered={setResult} />
      )}
    </ConstructoraPage>
  );
}
