import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, RotateCw } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import { useRouter, useSearchParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { PageHeader } from '@/components/cf/PageHeader';
import { DataTable } from '@/components/ui/data-table';
import { WaiveLateFeeDialog, type CuotaConMora } from '@/components/loans/WaiveLateFeeDialog';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';
import { loansAPI, paymentsAPI, schedulesAPI, type LoanListItem, type PaymentPreview, type PaymentPreviewCuota } from '@/lib/api/loans';
import { cashboxAPI, type CashSession } from '@/lib/api/cashbox';
import { apiFieldErrors } from '@/lib/api/errors';
import { parseMoney } from '@/app/customers/new/schema';
import { amount, diasHasta, fechaCelda, iniciales, money, telRD } from '@/app/customers/format';
import { MChip, MChips, MSeg, MSticky } from '@/components/mobile';
import { useIsMobile } from '@/components/layout/useIsMobile';
import { usePreview } from './usePreview';

// ----------------------------------------------------------------------------- tipos

/** Lo que la pantalla necesita del préstamo elegido (de la lista o de la ficha). */
interface Elegido {
  id: string;
  loan_number: string;
  customer_name: string;
  id_number: string;
  phone: string;
  interest_rate: string;
  payment_amount: string;
  total_installments: number | null;
  outstanding_balance: string;
  in_arrears: boolean;
  days_overdue: number;
}

type Metodo = 'cash' | 'bank_transfer' | 'check' | 'card' | 'mobile_payment';

interface Datos {
  amount: string;
  payment_date: string;
  payment_method: Metodo;
  reference_number: string;
  notes: string;
  send_whatsapp: boolean;
}

const LABELS: Record<string, string> = {
  loan: 'Préstamo',
  amount: 'Monto recibido',
  payment_date: 'Fecha del pago',
  payment_method: 'Método',
  reference_number: 'Referencia',
  notes: 'Notas',
  schedule: 'Cuota',
};

/** Campos con lugar en la pantalla: su error va debajo de ellos. */
const CAMPOS = ['loan', 'amount', 'payment_date', 'payment_method', 'reference_number', 'notes'];

const CONCEPTO: Record<string, { art: string; nombre: string }> = {
  late_fee: { art: 'la', nombre: 'mora' },
  interest: { art: 'el', nombre: 'interés' },
  principal: { art: 'el', nombre: 'capital' },
};

// --------------------------------------------------------------------------- helpers

function hoyISO(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function omit(obj: Record<string, string>, key: string): Record<string, string> {
  const out = { ...obj };
  delete out[key];
  return out;
}

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function elegidoDe(l: Record<string, any>): Elegido {
  const c = (l.customer_details ?? {}) as Record<string, unknown>;
  return {
    id: str(l.id),
    loan_number: str(l.loan_number),
    customer_name: str(l.customer_name || c.full_name),
    id_number: str(l.customer_id_number || c.id_number),
    phone: str(c.phone || l.customer_phone),
    interest_rate: str(l.interest_rate),
    payment_amount: str(l.payment_amount),
    total_installments: l.total_installments ?? null,
    outstanding_balance: str(l.outstanding_balance),
    in_arrears: !!(l.in_arrears ?? l.is_overdue),
    days_overdue: num(l.days_overdue),
  };
}

/** «El pago se aplica …» según el orden, el modo y el sobrante de la financiera. */
export function descripcionPolitica(p: PaymentPreview['politica'] | undefined): string {
  if (!p) return 'Elige el préstamo para ver cómo se aplica el pago.';
  const [a, b, c] = p.orden.map((k) => CONCEPTO[k] ?? { art: '', nombre: k });
  const base =
    p.modo === 'por_concepto'
      ? `El pago se aplica por concepto: primero ${a.art} ${a.nombre} de todas las cuotas, de la más vieja a la más nueva; luego ${b.nombre} y después ${c.nombre}.`
      : `El pago se aplica de la cuota más vieja a la más nueva: primero ${a.art} ${a.nombre} de cada cuota, luego ${b.nombre} y ${c.nombre}.`;
  const sobra =
    p.sobrante === 'adelantar_cuotas' ? ' Lo que sobra adelanta las cuotas siguientes.' : ' Lo que sobra es abono a capital y reduce las últimas cuotas.';
  return base + sobra;
}

function descripcionMora(m: PaymentPreview['mora_regla'] | undefined): string {
  if (!m) return 'Cuotas vencidas y la siguiente por vencer.';
  if (m.tipo === 'none') return 'La financiera no cobra mora.';
  const cada = m.frecuencia === 'daily' ? ' por día' : m.frecuencia === 'monthly' ? ' por mes' : '';
  const cuanto = m.tipo === 'fixed' ? `Mora de ${money(m.monto)}${cada}` : `Mora del ${num(m.porcentaje)}%${cada}`;
  const gracia = m.dias_gracia > 0 ? ` después de ${m.dias_gracia} ${m.dias_gracia === 1 ? 'día' : 'días'} de gracia` : '';
  return `${cuanto} por cuota vencida${gracia}.`;
}

/** Cuotas a cubrir: las vencidas y la siguiente por vencer (una sola). */
function aCubrir(cuotas: PaymentPreviewCuota[]): PaymentPreviewCuota[] {
  const out: PaymentPreviewCuota[] = [];
  for (const c of cuotas) {
    out.push(c);
    if (!c.vencida) break;
  }
  return out;
}

// --------------------------------------------------------------------------- tabla

function columnas(fechaPago: string): ColumnDef<PaymentPreviewCuota, any>[] {
  const ref = /^\d{4}-\d{2}-\d{2}$/.test(fechaPago) ? new Date(`${fechaPago}T12:00:00`) : new Date();
  return [
    { id: 'cuota', header: 'Cuota', accessorKey: 'numero', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{getValue()}</span> },
    { id: 'vence', header: 'Vence', accessorKey: 'vence', meta: { type: 'date' }, cell: ({ getValue }) => <span className="cf-mono">{fechaCelda(getValue())}</span> },
    {
      id: 'atraso',
      header: 'Atraso',
      accessorFn: (c) => (c.vencida ? c.dias_atraso : -diasHasta(c.vence, ref)),
      meta: { type: 'num' },
      cell: ({ row }) => {
        const c = row.original;
        if (c.vencida) return <span className="cf-mono">{c.dias_atraso} d</span>;
        const d = diasHasta(c.vence, ref);
        return <span className="cf-mono">{d > 0 ? `en ${d} d` : 'hoy'}</span>;
      },
    },
    {
      id: 'cuota_monto',
      header: 'Cuota RD$',
      accessorFn: (c) => num(c.interes) + num(c.capital),
      meta: { type: 'num' },
      cell: ({ getValue }) => <span className="cf-mono">{amount(getValue(), 2)}</span>,
    },
    { id: 'mora', header: 'Mora RD$', accessorFn: (c) => num(c.mora), meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{amount(getValue(), 2)}</span> },
    { id: 'debe', header: 'Debe RD$', accessorFn: (c) => num(c.debe), meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-amount">{amount(getValue(), 2)}</span> },
    {
      id: 'estado',
      header: 'Estado',
      accessorFn: (c) => (c.vencida ? 'Vencida' : 'Próxima'),
      cell: ({ row }) =>
        row.original.vencida ? <span className="cf-badge cf-badge--mora">Vencida</span> : <span className="cf-pill cf-pill--soon">Próxima</span>,
    },
  ];
}

// ------------------------------------------------------------------------- rail

interface LineaVista {
  key: string;
  que: string;
  monto: number;
  sub: string;
}

function lineasDe(p: PaymentPreview): LineaVista[] {
  const lineas = p.reparto?.lineas ?? [];
  const vencida = new Map(p.cuotas.map((c) => [c.schedule_id, c.vencida]));
  const out: LineaVista[] = [];
  for (const l of lineas) {
    if (l.tipo === 'abono') continue;
    const mora = num(l.mora);
    const condonado = num(l.interes_condonado);
    const partes = [l.completa ? 'completa' : `parcial · faltan ${amount(l.falta, 2)}`];
    if (mora > 0) partes.push(`incluye mora ${amount(mora, 2)}`);
    if (condonado > 0) partes.push(`interés condonado ${amount(condonado, 2)}`);
    out.push({
      key: `${l.schedule_id}-${l.numero}`,
      que: `Cuota ${l.numero}${vencida.get(l.schedule_id ?? '') ? '' : ' · adelanto'}`,
      monto: num(l.mora) + num(l.interes) + num(l.capital),
      sub: partes.join(' · '),
    });
  }
  const abonos = lineas.filter((l) => l.tipo === 'abono');
  if (abonos.length) {
    const condonado = abonos.reduce((s, l) => s + num(l.interes_condonado), 0);
    out.push({
      key: 'abono',
      que: 'Abono a capital',
      monto: abonos.reduce((s, l) => s + num(l.mora) + num(l.interes) + num(l.capital), 0),
      sub: `reduce las últimas cuotas${condonado > 0 ? ` · interés condonado ${amount(condonado, 2)}` : ''}`,
    });
  }
  return out;
}

// --------------------------------------------------------------------------- página

const METODOS: { value: Metodo; title: string; corto: string; desc: (caja: CashSession | null) => string }[] = [
  { value: 'cash', title: 'Efectivo', corto: 'Efectivo', desc: (caja) => (caja ? `Entra a ${caja.register_name}` : 'Entra a la caja') },
  { value: 'bank_transfer', title: 'Transferencia', corto: 'Transf.', desc: () => 'Con referencia' },
  { value: 'check', title: 'Cheque', corto: 'Cheque', desc: () => 'Número y banco' },
  { value: 'card', title: 'Tarjeta', corto: 'Tarjeta', desc: () => 'Últimos 4' },
  { value: 'mobile_payment', title: 'Pago móvil', corto: 'Móvil', desc: () => 'tPago, Popular' },
];

export default function NewPaymentPage() {
  const router = useRouter();
  const mobile = useIsMobile();
  const params = useSearchParams();
  const { user } = useAuth();
  const can = useCan();
  const loanParam = params.get('loan');
  const scheduleParam = params.get('schedule');

  const [loan, setLoan] = useState<Elegido | null>(null);
  const [loanStatus, setLoanStatus] = useState<'idle' | 'loading' | 'error'>(loanParam || scheduleParam ? 'loading' : 'idle');
  const [intentoLoan, setIntentoLoan] = useState(0);
  const [datos, setDatos] = useState<Datos>({
    amount: '',
    payment_date: hoyISO(),
    payment_method: 'cash',
    reference_number: '',
    notes: '',
    send_whatsapp: true,
  });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [caja, setCaja] = useState<CashSession | null>(null);
  const [condonar, setCondonar] = useState(false);

  // ---------------------------------------------------------------- préstamo del URL
  useEffect(() => {
    if (!loanParam && !scheduleParam) return;
    let vivo = true;
    setLoanStatus('loading');
    (async () => {
      const id = loanParam || str((await schedulesAPI.getSchedule(scheduleParam!)).loan);
      const l = await loansAPI.getLoan(id);
      if (vivo) {
        setLoan(elegidoDe(l as unknown as Record<string, any>));
        setLoanStatus('idle');
      }
    })().catch(() => vivo && setLoanStatus('error'));
    return () => {
      vivo = false;
    };
  }, [loanParam, scheduleParam, intentoLoan]);

  // ---------------------------------------------------------------- caja abierta
  useEffect(() => {
    let vivo = true;
    cashboxAPI.getActiveSessions().then(
      (sesiones) => {
        if (!vivo || !Array.isArray(sesiones)) return;
        // La misma que usará el alta: la del usuario o, si no, la única abierta.
        const propia = sesiones.find((s) => user?.id != null && String(s.cashier) === String(user.id));
        setCaja(propia ?? (sesiones.length === 1 ? sesiones[0] : null));
      },
      () => undefined, // sin permiso de caja o sin conexión: no se muestra la línea
    );
    return () => {
      vivo = false;
    };
  }, [user?.id]);

  // ---------------------------------------------------------------- búsqueda
  const [q, setQ] = useState('');
  const [resultados, setResultados] = useState<LoanListItem[]>([]);
  const [buscando, setBuscando] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [intentoBusqueda, setIntentoBusqueda] = useState(0);
  const seqBusqueda = useRef(0);

  useEffect(() => {
    const term = q.trim();
    const mine = ++seqBusqueda.current;
    if (term.length < 2) {
      setResultados([]);
      setBuscando('idle');
      return;
    }
    setBuscando('loading');
    const t = window.setTimeout(() => {
      loansAPI.getLoans<LoanListItem>({ search: term, status: 'active', page_size: 8 }).then(
        (r) => {
          if (mine !== seqBusqueda.current) return;
          setResultados(r.results ?? []);
          setBuscando('ok');
        },
        () => mine === seqBusqueda.current && setBuscando('error'),
      );
    }, 300);
    return () => window.clearTimeout(t);
  }, [q, intentoBusqueda]);

  const elegir = (l: LoanListItem) => {
    setLoan(elegidoDe(l as unknown as Record<string, any>));
    setQ('');
    setErrores((e) => omit(e, 'loan'));
    // La lista no trae el teléfono del cliente: lo completa la ficha.
    loansAPI.getLoan(l.id).then(
      (full) => setLoan((cur) => (cur?.id === l.id ? { ...cur, ...elegidoDe(full as unknown as Record<string, any>), id: cur.id } : cur)),
      () => undefined,
    );
  };

  const cambiar = () => {
    setLoan(null);
    setDatos((d) => ({ ...d, amount: '' }));
  };

  // ---------------------------------------------------------------- vista previa
  const pv = usePreview(loan?.id ?? null, datos.amount, datos.payment_date);
  const p = pv.data;
  const montoN = parseMoney(datos.amount);
  const montoValido = montoN !== undefined && montoN > 0;
  // Sin cronograma el aviso es informativo (el alta lo reparte a interés y capital).
  const bloqueo = p?.error && p.cuotas.length > 0 ? p.error : null;
  const cubrir = useMemo(() => aCubrir(p?.cuotas ?? []), [p?.cuotas]);
  const restantes = (p?.cuotas.length ?? 0) - cubrir.length;
  // Cuotas restantes que «Saldar» cobra completas por la cláusula de saldo anticipado del pagaré.
  const saldarMinimo = p?.saldar_minimo_cuotas ?? 0;
  const cols = useMemo(() => columnas(datos.payment_date), [datos.payment_date]);
  const lineas = p && !pv.error ? lineasDe(p) : [];
  const balanceAntes = p ? p.cuotas.reduce((s, c) => s + num(c.capital), 0) : num(loan?.outstanding_balance);
  const conReparto = !!p?.reparto && montoValido;
  // Mora pendiente por cuota (la vista previa ya descuenta lo pagado y lo condonado).
  const conMora = useMemo<CuotaConMora[]>(
    () => (p?.cuotas ?? []).filter((c) => num(c.mora) > 0).map((c) => ({ schedule: c.schedule_id, numero: c.numero, vence: c.vence, pendiente: c.mora })),
    [p?.cuotas],
  );
  const moraPendiente = conMora.reduce((s, c) => s + num(c.pendiente), 0);

  /** Tras condonar: la ficha del préstamo (mora, balance) y una vista previa nueva. */
  const trasCondonar = async () => {
    toast.success('Mora condonada');
    pv.retry();
    if (!loan) return;
    const id = loan.id;
    try {
      const full = await loansAPI.getLoan(id);
      setLoan((cur) => (cur?.id === id ? { ...cur, ...elegidoDe(full as unknown as Record<string, any>), id } : cur));
    } catch {
      // La vista previa ya se recalcula; la ficha se actualiza en la próxima carga.
    }
  };

  // ---------------------------------------------------------------- edición
  const set = <K extends keyof Datos>(k: K, v: Datos[K]) => {
    setDatos((d) => ({ ...d, [k]: v }));
    setErrores((e) => (k in e ? omit(e, k) : e));
  };

  const atajo = (valor: string) => set('amount', amount(valor, 2));

  const validar = (): Record<string, string> => {
    const e: Record<string, string> = {};
    if (!loan) e.loan = 'Elige el préstamo.';
    if (!datos.amount.trim()) e.amount = 'Escribe el monto recibido.';
    else if (!montoValido) e.amount = 'Escribe un monto válido, mayor que 0.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datos.payment_date)) e.payment_date = 'Elige la fecha del pago.';
    else if (datos.payment_date > hoyISO()) e.payment_date = 'La fecha del pago no puede ser futura.';
    if (datos.payment_method === 'bank_transfer' && !datos.reference_number.trim()) e.reference_number = 'Escribe la referencia de la transferencia.';
    return e;
  };

  const registrar = async () => {
    const e = validar();
    setErrores(e);
    if (Object.keys(e).length) {
      requestAnimationFrame(() => document.getElementById(Object.keys(e)[0] === 'loan' ? 'q' : Object.keys(e)[0])?.focus());
      return;
    }
    if (!loan || bloqueo) return;
    setSaving(true);
    setBanner(null);
    try {
      const enviar = datos.send_whatsapp && !!loan.phone;
      const pago = (await paymentsAPI.createPayment({
        loan: loan.id,
        amount: montoN!.toFixed(2),
        payment_date: datos.payment_date,
        payment_method: datos.payment_method,
        reference_number: datos.reference_number.trim(),
        notes: datos.notes.trim(),
        send_whatsapp: enviar,
      } as never)) as unknown as { id: string; payment_number?: string; whatsapp?: { sent: boolean; error: string | null } };
      const recibo = pago.payment_number ? ` · recibo ${pago.payment_number}` : '';
      if (enviar && pago.whatsapp?.sent) {
        toast.success(`Pago registrado${recibo} · enviado por WhatsApp`);
      } else {
        toast.success(`Pago registrado${recibo}`);
        if (enviar) {
          toast.warning('El pago quedó registrado, pero no se envió el recibo por WhatsApp.', {
            description: pago.whatsapp?.error ?? 'Puedes reenviarlo desde el detalle del pago.',
          });
        }
      }
      router.push(`/payments/${pago.id}`);
    } catch (err) {
      const r = apiFieldErrors(err, LABELS);
      const porCampo: Record<string, string> = {};
      for (const [k, msg] of Object.entries(r.fields)) if (CAMPOS.includes(k)) porCampo[k] = msg;
      setErrores(porCampo);
      const sinLugar = Object.keys(r.fields).some((k) => !CAMPOS.includes(k)) || Object.keys(r.fields).length === 0;
      setBanner(sinLugar ? r.summary : null);
      setSaving(false);
    }
  };

  const listo = !!loan && montoValido && !bloqueo && !pv.loading && !saving;
  const textoBoton = saving ? 'Registrando…' : montoValido ? `Registrar ${money(montoN)}` : 'Registrar pago';
  const metodo = METODOS.find((m) => m.value === datos.payment_method)!;
  const fieldA11y = (id: string, extra?: string) => {
    const ids = [errores[id] ? `${id}-error` : null, extra].filter(Boolean).join(' ');
    return { id, 'aria-invalid': errores[id] ? true : undefined, 'aria-describedby': ids || undefined } as const;
  };
  const avisoMonto = bloqueo ? 'amount-preview' : undefined;

  const railSecciones = (
    <>
    <section aria-label="Cómo se aplica">
      <div className="rail-h">
        <span>Cómo se aplica</span>
        <span className="cf-mono">{montoValido ? money(montoN) : ''}</span>
      </div>
      {lineas.length && conReparto ? (
        <ol className="mt-1" aria-busy={pv.loading || undefined}>
          {lineas.map((l) => (
            <li key={l.key} className="cf-dist">
              <span className="cf-dist__what">{l.que}</span>
              <span className="cf-mono">{amount(l.monto, 2)}</span>
              <span className="cf-dist__sub">{l.sub}</span>
            </li>
          ))}
        </ol>
      ) : bloqueo ? (
        <p className="mt-3 text-[12px] text-flame-700">{bloqueo}</p>
      ) : pv.error && loan ? (
        <p role="alert" className="mt-3 text-[12px] text-sage-700 flex flex-wrap items-center gap-2">
          {pv.error}
          <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={pv.retry}>
            <RotateCw aria-hidden="true" /> Reintentar
          </button>
        </p>
      ) : (
        <p className="mt-3 text-[12px] text-sage-600">
          {!loan ? 'Elige el préstamo.' : pv.loading && montoValido ? 'Calculando…' : 'Escribe el monto recibido para ver el reparto.'}
        </p>
      )}
    </section>
    <section aria-label="Después del pago">
      <div className="rail-h">
        <span>Después del pago</span>
      </div>
      <dl className="dl">
        <div>
          <dt>Balance de capital</dt>
          <dd className="cf-mono">
            {p && conReparto ? (
              <>
                <s className="text-sage-500 mr-2">{amount(balanceAntes, 2)}</s>
                {amount(p.despues.balance_capital, 2)}
              </>
            ) : loan ? (
              amount(balanceAntes, 2)
            ) : (
              '—'
            )}
          </dd>
        </div>
        <div>
          <dt>Vencido pendiente</dt>
          <dd className="cf-mono">{p ? money(p.despues.vencido_pendiente) : '—'}</dd>
        </div>
        <div>
          <dt>Estado</dt>
          <dd>
            {p ? (
              p.despues.al_dia ? (
                <span className="cf-badge cf-badge--activo">Al día</span>
              ) : (
                <span className="cf-badge cf-badge--vencido">Vencido</span>
              )
            ) : (
              '—'
            )}
          </dd>
        </div>
        <div>
          <dt>Cuotas</dt>
          <dd className="cf-mono">
            {p ? `${p.despues.pagadas} pagadas${p.despues.parcial ? ` · ${p.despues.parcial} parcial` : ''}` : '—'}
          </dd>
        </div>
      </dl>
    </section>
    </>
  );


  const notaRecibo = (
    <p className="text-[12px] text-sage-600">
      Se genera el recibo del pago
      {datos.payment_method === 'cash' && caja ? ` y la entrada queda en la bitácora de ${caja.register_name}` : ''}.
    </p>
  );

  if (mobile) {
    const vencidas = cubrir.filter((c) => c.vencida).length;
    const subtitulo = loan
      ? [loan.customer_name, vencidas > 0 ? `${vencidas} ${vencidas === 1 ? 'cuota vencida' : 'cuotas vencidas'}` : null, moraPendiente > 0 ? `mora ${money(moraPendiente)}` : null]
          .filter(Boolean)
          .join(' · ')
      : 'Elige el préstamo para registrar el cobro.';
    const atajos = p && p.cuotas.length > 0
      ? [
          { label: 'Al día', v: p.atajos.al_dia, nota: false },
          { label: 'Cuota vieja', v: p.atajos.cuota_mas_vieja, nota: false },
          { label: 'Saldar', v: p.atajos.saldar, nota: saldarMinimo > 0 },
        ]
      : [];
    return (
      <main className="cf-root cf-screen m-pago">
        {loan ? (
          <button type="button" className="m-volver" onClick={cambiar} disabled={saving}>
            ‹ {loanParam ? 'Cambiar préstamo' : 'Préstamo'}
          </button>
        ) : (
          <Link href="/payments" className="m-volver">‹ Pagos</Link>
        )}
        <h1 className="m-pago__t">Registrar pago</h1>
        <p className="m-pago__sub">{subtitulo}</p>
        {caja ? <p className="m-eyebrow">Caja abierta · {caja.register_name}</p> : null}

        {banner ? (
          <div role="alert" className="rounded border border-flame-500/30 bg-flame-100 p-4 mt-4 flex items-start gap-2 text-[12px] text-forest-900">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 mt-0.5 shrink-0 text-flame-600" />
            <div className="min-w-0 break-words">
              <strong className="font-display font-semibold">No se pudo registrar el pago.</strong> <span>{banner}</span>
            </div>
          </div>
        ) : null}

        {loanStatus === 'loading' ? (
          <p className="text-[12px] text-sage-600 mt-4" aria-live="polite">Cargando el préstamo…</p>
        ) : loanStatus === 'error' && !loan ? (
          <p role="alert" className="mt-4 text-[12px] text-sage-700 flex flex-wrap items-center gap-2">
            No se pudo cargar el préstamo.
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => setIntentoLoan((n) => n + 1)}>
              <RotateCw aria-hidden="true" /> Reintentar
            </button>
          </p>
        ) : null}

        {!loan && loanStatus !== 'loading' ? (
          <div className="mt-4">
            <div className="cf-field">
              <label className="cf-label" htmlFor="q">Buscar por número, cliente o cédula</label>
              <input
                id="q"
                className="cf-input"
                autoComplete="off"
                value={q}
                placeholder="LN-2025-0089, nombre o cédula"
                aria-invalid={errores.loan ? true : undefined}
                aria-describedby={errores.loan ? 'loan-error' : undefined}
                onChange={(e) => setQ(e.target.value)}
              />
              {errores.loan ? <p id="loan-error" className="cf-error">{errores.loan}</p> : null}
            </div>
            <div className="mt-3 space-y-2" role="radiogroup" aria-label="Préstamos encontrados">
              {buscando === 'loading' ? <p className="text-[12px] text-sage-600" aria-live="polite">Buscando…</p> : null}
              {buscando === 'error' ? (
                <p role="alert" className="text-[12px] text-sage-700">
                  No se pudo buscar.{' '}
                  <button type="button" className="underline" onClick={() => setIntentoBusqueda((n) => n + 1)}>Reintentar</button>
                </p>
              ) : null}
              {buscando === 'ok' && resultados.length === 0 ? (
                <p className="text-[12px] text-sage-600">Ningún préstamo activo coincide con «{q.trim()}».</p>
              ) : null}
              {resultados.map((l) => (
                <label key={l.id} className="opt">
                  <input type="radio" name="loan" value={l.id} onChange={() => elegir(l)} />
                  <div className="flex items-center gap-4">
                    <span className="cf-avatar cf-avatar--md">{iniciales(l.customer_name)}</span>
                    <div className="flex-1 min-w-0">
                      <div className="opt__title truncate">{l.customer_name}</div>
                      <div className="opt__desc cf-mono truncate">
                        {[l.loan_number, l.customer_id_number, money(l.outstanding_balance)].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    {l.in_arrears ? <span className="cf-badge cf-badge--mora">Mora</span> : null}
                  </div>
                </label>
              ))}
            </div>
          </div>
        ) : null}

        {loan ? (
          <>
            <div className="m-pago__datos">{[loan.loan_number, loan.id_number, loan.phone ? telRD(loan.phone) : null].filter(Boolean).join(' · ')}</div>

            <div className="cf-field mt-4">
              <label className="cf-label" htmlFor="amount">Monto recibido</label>
              <div className="cf-input-group">
                <span className="cf-prefix" aria-hidden="true">RD$</span>
                <input
                  {...fieldA11y('amount', avisoMonto ?? (conReparto ? 'amount-hint' : undefined))}
                  aria-invalid={errores.amount || bloqueo ? true : undefined}
                  className="cf-input cf-input--large m-pago__monto"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  value={datos.amount}
                  disabled={saving}
                  onChange={(e) => set('amount', e.target.value)}
                />
              </div>
              {errores.amount ? <p id="amount-error" className="cf-error">{errores.amount}</p> : null}
              {bloqueo ? (
                <p id="amount-preview" className="cf-error">{bloqueo}</p>
              ) : conReparto && p ? (
                <p id="amount-hint" className="cf-hint">
                  {p.despues.al_dia ? 'Queda al día' : `Faltan ${money(p.despues.vencido_pendiente)} para quedar al día`}
                </p>
              ) : null}
            </div>

            {atajos.length > 0 ? (
              <div className="mt-3">
                <MChips label="Atajos de monto">
                  {atajos.map((a) => (
                    <MChip
                      key={a.label}
                      activo={montoValido && montoN!.toFixed(2) === num(a.v).toFixed(2)}
                      onClick={() => { if (num(a.v) > 0 && !saving) atajo(a.v); }}
                    >
                      <span aria-describedby={a.nota ? 'saldar-minimo' : undefined}>{a.label} · {amount(a.v, 2)}</span>
                    </MChip>
                  ))}
                </MChips>
                {saldarMinimo > 0 ? (
                  <p id="saldar-minimo" className="cf-hint mt-2">
                    Incluye el interés de {saldarMinimo} {saldarMinimo === 1 ? 'cuota' : 'cuotas'} por saldo anticipado.
                  </p>
                ) : null}
              </div>
            ) : p && p.error ? (
              <p className="mt-3 text-[12px] text-sage-700">{p.error}</p>
            ) : pv.error ? (
              <p role="alert" className="mt-3 text-[12px] text-sage-700 flex flex-wrap items-center gap-2">
                {pv.error}
                <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={pv.retry}>
                  <RotateCw aria-hidden="true" /> Reintentar
                </button>
              </p>
            ) : (
              <p className="mt-3 text-[12px] text-sage-600" aria-live="polite">Cargando las cuotas…</p>
            )}
            {moraPendiente > 0 && can('late_fees.waive') ? (
              <p className="mt-2 text-[12px] text-sage-600">
                Mora pendiente <span className="cf-mono">{money(moraPendiente)}</span> ·{' '}
                <button type="button" className="cf-link-btn" disabled={saving || pv.loading} onClick={() => setCondonar(true)}>
                  Condonar mora
                </button>
              </p>
            ) : null}
          </>
        ) : null}

        <div className="mt-6">{railSecciones}</div>

        <div className="cf-label mt-6" id="lbl-metodo">Método</div>
        <div className="mt-1">
          <MSeg<Metodo>
            label="Método"
            valor={datos.payment_method}
            onChange={(v) => { if (!saving) set('payment_method', v); }}
            opciones={METODOS.map((m) => ({ valor: m.value, label: m.corto }))}
          />
        </div>
        {errores.payment_method ? <p id="payment_method-error" className="cf-error mt-2">{errores.payment_method}</p> : null}

        <div className="cf-field mt-4">
          <label className="cf-label" htmlFor="payment_date">Fecha del pago</label>
          <input
            {...fieldA11y('payment_date')}
            type="date"
            className="cf-input cf-input--mono"
            max={hoyISO()}
            value={datos.payment_date}
            disabled={saving}
            onChange={(e) => set('payment_date', e.target.value)}
          />
          {errores.payment_date ? <p id="payment_date-error" className="cf-error">{errores.payment_date}</p> : null}
        </div>

        <div className="cf-field mt-4">
          <label className="cf-label" htmlFor="reference_number">
            Referencia{' '}
            <span className="text-sage-500 normal-case tracking-normal">
              {datos.payment_method === 'bank_transfer' ? 'obligatoria en transferencia' : `opcional en ${metodo.title.toLowerCase()}`}
            </span>
          </label>
          <input
            {...fieldA11y('reference_number')}
            className="cf-input cf-input--mono"
            placeholder="ej: TRX-12345"
            autoComplete="off"
            value={datos.reference_number}
            disabled={saving}
            onChange={(e) => set('reference_number', e.target.value)}
          />
          {errores.reference_number ? <p id="reference_number-error" className="cf-error">{errores.reference_number}</p> : null}
        </div>

        <div className="cf-field mt-4">
          <label className="cf-label" htmlFor="notes">Notas</label>
          <input
            {...fieldA11y('notes')}
            className="cf-input"
            value={datos.notes}
            disabled={saving}
            onChange={(e) => set('notes', e.target.value)}
          />
          {errores.notes ? <p id="notes-error" className="cf-error">{errores.notes}</p> : null}
        </div>

        {loan?.phone ? (
          <div className="mt-4">
            <label className="cf-check-label">
              <input
                type="checkbox"
                className="cf-checkbox"
                checked={datos.send_whatsapp}
                disabled={saving}
                onChange={(e) => set('send_whatsapp', e.target.checked)}
              />{' '}
              Enviar recibo por WhatsApp a {telRD(loan.phone)}
            </label>
          </div>
        ) : null}

        <MSticky>
          <button
            type="button"
            className="m-btn m-btn--sun"
            disabled={!listo}
            aria-describedby={bloqueo ? 'amount-preview' : undefined}
            onClick={registrar}
          >
            {textoBoton}
          </button>
          <div className="m-pago__nota">{notaRecibo}</div>
        </MSticky>

        {loan ? (
          <WaiveLateFeeDialog open={condonar} onOpenChange={setCondonar} loanId={loan.id} loanNumber={loan.loan_number} cuotas={conMora} onDone={trasCondonar} />
        ) : null}
      </main>
    );
  }

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <Link href="/payments" className="inline-flex items-center gap-1.5 text-[12px] text-sage-600 hover:text-forest-900 transition-colors mb-5">
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          Pagos
        </Link>
        <PageHeader
          eyebrow={caja ? `Caja abierta · ${caja.register_name}` : undefined}
          title="Registrar pago"
          subtitle={descripcionPolitica(p?.politica)}
          actions={
            <Link href={loanParam ? `/loans/${loanParam}` : '/payments'} className="cf-btn cf-btn--secondary">
              Cancelar
            </Link>
          }
        />

        {banner ? (
          <div role="alert" className="rounded border border-flame-500/30 bg-flame-100 p-4 mt-6 flex items-start gap-2 text-[12px] text-forest-900">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 mt-0.5 shrink-0 text-flame-600" />
            <div className="min-w-0 break-words">
              <strong className="font-display font-semibold">No se pudo registrar el pago.</strong> <span>{banner}</span>
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-10 pt-8">
          <section className="lg:col-span-2 min-w-0 space-y-12">
            {/* 01 · Préstamo */}
            <div>
              <div className="cf-sec__head" style={{ marginBottom: 20 }}>
                <div className="cf-sec__eyebrow">01</div>
                <h2 className="cf-sec__title">Préstamo</h2>
              </div>

              {loanStatus === 'loading' ? (
                <p className="text-[12px] text-sage-600" aria-live="polite">
                  Cargando el préstamo…
                </p>
              ) : loanStatus === 'error' && !loan ? (
                <p role="alert" className="mb-4 text-[12px] text-sage-700 flex flex-wrap items-center gap-2">
                  No se pudo cargar el préstamo.
                  <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => setIntentoLoan((n) => n + 1)}>
                    <RotateCw aria-hidden="true" /> Reintentar
                  </button>
                </p>
              ) : null}

              {loan ? (
                <div className="opt" style={{ cursor: 'default' }} role="group" aria-label="Préstamo elegido">
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                  <span className="cf-avatar cf-avatar--md cf-avatar--sage">{iniciales(loan.customer_name || '?')}</span>
                  <div className="flex-1 min-w-0 basis-[200px]">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-[15px] font-medium">{loan.customer_name}</span>
                      {loan.in_arrears ? (
                        <span className="cf-badge cf-badge--mora">Mora{loan.days_overdue ? ` ${loan.days_overdue}d` : ''}</span>
                      ) : (
                        <span className="cf-badge cf-badge--activo">Al día</span>
                      )}
                    </div>
                    <div className="font-mono text-[11px] text-sage-600 mt-0.5 break-words">
                      {[
                        loan.loan_number,
                        loan.interest_rate ? `${num(loan.interest_rate)}%` : null,
                        loan.payment_amount ? `${loan.total_installments ? `${loan.total_installments} × ` : ''}${money(loan.payment_amount)}` : null,
                        loan.id_number || null,
                        loan.phone ? telRD(loan.phone) : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="cf-eyebrow">Balance de capital</div>
                    <div className="font-mono text-[20px] font-medium">{money(balanceAntes)}</div>
                  </div>
                  <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={cambiar} disabled={saving}>
                    Cambiar
                  </button>
                  </div>
                </div>
              ) : loanStatus !== 'loading' ? (
                <>
                  <div className="cf-field">
                    <label className="cf-label" htmlFor="q">
                      Buscar por número, cliente o cédula
                    </label>
                    <input
                      id="q"
                      className="cf-input"
                      autoComplete="off"
                      value={q}
                      placeholder="LN-2025-0089, nombre o cédula"
                      aria-invalid={errores.loan ? true : undefined}
                      aria-describedby={errores.loan ? 'loan-error' : undefined}
                      onChange={(e) => setQ(e.target.value)}
                    />
                    {errores.loan ? (
                      <p id="loan-error" className="cf-error">
                        {errores.loan}
                      </p>
                    ) : null}
                  </div>
                  <div className="mt-4 space-y-2" role="radiogroup" aria-label="Préstamos encontrados">
                    {buscando === 'loading' ? (
                      <p className="text-[12px] text-sage-600" aria-live="polite">
                        Buscando…
                      </p>
                    ) : null}
                    {buscando === 'error' ? (
                      <p role="alert" className="text-[12px] text-sage-700">
                        No se pudo buscar.{' '}
                        <button type="button" className="underline" onClick={() => setIntentoBusqueda((n) => n + 1)}>
                          Reintentar
                        </button>
                      </p>
                    ) : null}
                    {buscando === 'ok' && resultados.length === 0 ? (
                      <p className="text-[12px] text-sage-600">Ningún préstamo activo coincide con «{q.trim()}».</p>
                    ) : null}
                    {resultados.map((l) => (
                      <label key={l.id} className="opt">
                        <input type="radio" name="loan" value={l.id} onChange={() => elegir(l)} />
                        <div className="flex items-center gap-4">
                          <span className="cf-avatar cf-avatar--md">{iniciales(l.customer_name)}</span>
                          <div className="flex-1 min-w-0">
                            <div className="opt__title truncate">{l.customer_name}</div>
                            <div className="opt__desc cf-mono truncate">
                              {[l.loan_number, l.customer_id_number, money(l.outstanding_balance)].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          {l.in_arrears ? <span className="cf-badge cf-badge--mora">Mora</span> : null}
                        </div>
                      </label>
                    ))}
                  </div>
                </>
              ) : null}
            </div>

            {/* 02 · Qué está pagando */}
            {loan ? (
              <div>
                <div className="cf-sec__head" style={{ marginBottom: 20 }}>
                  <div className="cf-sec__eyebrow">02</div>
                  <h2 className="cf-sec__title">Qué está pagando</h2>
                  <p className="cf-sec__desc">{descripcionMora(p?.mora_regla)}</p>
                </div>
                {p && p.cuotas.length > 0 ? (
                  <>
                    <div className={`flex flex-wrap gap-2 ${saldarMinimo > 0 ? '' : 'mb-4'}`}>
                      {[
                        { label: 'Ponerse al día', v: p.atajos.al_dia },
                        { label: 'Cuota más vieja', v: p.atajos.cuota_mas_vieja },
                        { label: 'Saldar préstamo', v: p.atajos.saldar, nota: saldarMinimo > 0 },
                      ].map((a) => (
                        <button
                          key={a.label}
                          type="button"
                          className="cf-filter"
                          aria-pressed={montoValido && montoN!.toFixed(2) === num(a.v).toFixed(2)}
                          aria-describedby={a.nota ? 'saldar-minimo' : undefined}
                          disabled={num(a.v) <= 0 || saving}
                          onClick={() => atajo(a.v)}
                        >
                          {a.label} <span className="cf-filter__count">{amount(a.v, 2)}</span>
                        </button>
                      ))}
                    </div>
                    {saldarMinimo > 0 ? (
                      <p id="saldar-minimo" className="cf-hint mb-4">
                        Incluye el interés de {saldarMinimo} {saldarMinimo === 1 ? 'cuota' : 'cuotas'} por saldo anticipado.
                      </p>
                    ) : null}
                    <div className="cf-table-scroll">
                      <DataTable columns={cols} data={cubrir} initialSort={{ id: 'cuota', desc: false }} />
                    </div>
                    {restantes > 0 ? (
                      <p className="mt-2 text-[12px] text-sage-600">
                        Y {restantes} {restantes === 1 ? 'cuota' : 'cuotas'} más por vencer.
                      </p>
                    ) : null}
                    {moraPendiente > 0 && can('late_fees.waive') ? (
                      <p className="mt-2 text-[12px] text-sage-600">
                        Mora pendiente <span className="cf-mono">{money(moraPendiente)}</span> ·{' '}
                        <button type="button" className="cf-link-btn" disabled={saving || pv.loading} onClick={() => setCondonar(true)}>
                          Condonar mora
                        </button>
                      </p>
                    ) : null}
                  </>
                ) : p && p.error ? (
                  <p className="text-[12px] text-sage-700">{p.error}</p>
                ) : pv.error ? (
                  <p role="alert" className="text-[12px] text-sage-700 flex flex-wrap items-center gap-2">
                    {pv.error}
                    <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={pv.retry}>
                      <RotateCw aria-hidden="true" /> Reintentar
                    </button>
                  </p>
                ) : (
                  <p className="text-[12px] text-sage-600" aria-live="polite">
                    Cargando las cuotas…
                  </p>
                )}
              </div>
            ) : null}

            {/* 03 · Datos del pago */}
            <div>
              <div className="cf-sec__head" style={{ marginBottom: 20 }}>
                <div className="cf-sec__eyebrow">{loan ? '03' : '02'}</div>
                <h2 className="cf-sec__title">Datos del pago</h2>
              </div>
              <div className="grid sm:grid-cols-2 gap-8">
                <div className="cf-field">
                  <label className="cf-label" htmlFor="amount">
                    Monto recibido
                  </label>
                  <div className="cf-input-group">
                    <span className="cf-prefix" aria-hidden="true">
                      RD$
                    </span>
                    <input
                      {...fieldA11y('amount', avisoMonto ?? (conReparto ? 'amount-hint' : undefined))}
                      aria-invalid={errores.amount || bloqueo ? true : undefined}
                      className="cf-input cf-input--large"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0.00"
                      value={datos.amount}
                      disabled={saving}
                      onChange={(e) => set('amount', e.target.value)}
                    />
                  </div>
                  {errores.amount ? (
                    <p id="amount-error" className="cf-error">
                      {errores.amount}
                    </p>
                  ) : null}
                  {bloqueo ? (
                    <p id="amount-preview" className="cf-error">
                      {bloqueo}
                    </p>
                  ) : conReparto && p ? (
                    <p id="amount-hint" className="cf-hint">
                      {p.despues.al_dia ? 'Queda al día' : `Faltan ${money(p.despues.vencido_pendiente)} para quedar al día`}
                    </p>
                  ) : null}
                </div>
                <div className="cf-field">
                  <label className="cf-label" htmlFor="payment_date">
                    Fecha del pago
                  </label>
                  <input
                    {...fieldA11y('payment_date')}
                    type="date"
                    className="cf-input cf-input--mono"
                    max={hoyISO()}
                    value={datos.payment_date}
                    disabled={saving}
                    onChange={(e) => set('payment_date', e.target.value)}
                  />
                  {errores.payment_date ? (
                    <p id="payment_date-error" className="cf-error">
                      {errores.payment_date}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="cf-label mt-8" id="lbl-metodo">
                Método
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mt-1" role="radiogroup" aria-labelledby="lbl-metodo">
                {METODOS.map((m) => (
                  <label key={m.value} className="opt">
                    <input
                      type="radio"
                      name="payment_method"
                      value={m.value}
                      checked={datos.payment_method === m.value}
                      disabled={saving}
                      onChange={() => set('payment_method', m.value)}
                    />
                    <div className="opt__title">{m.title}</div>
                    <div className="opt__desc">{m.desc(caja)}</div>
                  </label>
                ))}
              </div>
              {errores.payment_method ? (
                <p id="payment_method-error" className="cf-error mt-2">
                  {errores.payment_method}
                </p>
              ) : null}

              <div className="grid sm:grid-cols-2 gap-8 mt-8">
                <div className="cf-field">
                  <label className="cf-label" htmlFor="reference_number">
                    Referencia{' '}
                    <span className="text-sage-500 normal-case tracking-normal">
                      {datos.payment_method === 'bank_transfer' ? 'obligatoria en transferencia' : `opcional en ${metodo.title.toLowerCase()}`}
                    </span>
                  </label>
                  <input
                    {...fieldA11y('reference_number')}
                    className="cf-input cf-input--mono"
                    placeholder="ej: TRX-12345"
                    autoComplete="off"
                    value={datos.reference_number}
                    disabled={saving}
                    onChange={(e) => set('reference_number', e.target.value)}
                  />
                  {errores.reference_number ? (
                    <p id="reference_number-error" className="cf-error">
                      {errores.reference_number}
                    </p>
                  ) : null}
                </div>
                <div className="cf-field">
                  <label className="cf-label" htmlFor="notes">
                    Notas
                  </label>
                  <input
                    {...fieldA11y('notes')}
                    className="cf-input"
                    value={datos.notes}
                    disabled={saving}
                    onChange={(e) => set('notes', e.target.value)}
                  />
                  {errores.notes ? (
                    <p id="notes-error" className="cf-error">
                      {errores.notes}
                    </p>
                  ) : null}
                </div>
              </div>

              {loan?.phone ? (
                <div className="flex flex-wrap gap-x-8 gap-y-2 mt-6">
                  <label className="cf-check-label">
                    <input
                      type="checkbox"
                      className="cf-checkbox"
                      checked={datos.send_whatsapp}
                      disabled={saving}
                      onChange={(e) => set('send_whatsapp', e.target.checked)}
                    />{' '}
                    Enviar recibo por WhatsApp a {telRD(loan.phone)}
                  </label>
                </div>
              ) : null}
            </div>
          </section>

          {/* Rail */}
          <aside className="lg:sticky lg:top-20 self-start space-y-8 min-w-0">
            {railSecciones}
            <button
              type="button"
              className="cf-btn cf-btn--sun cf-btn--lg w-full"
              disabled={!listo}
              aria-describedby={bloqueo ? 'amount-preview' : undefined}
              onClick={registrar}
            >
              {textoBoton}
            </button>
            {notaRecibo}
          </aside>
        </div>
      </div>
      {loan ? (
        <WaiveLateFeeDialog
          open={condonar}
          onOpenChange={setCondonar}
          loanId={loan.id}
          loanNumber={loan.loan_number}
          cuotas={conMora}
          onDone={trasCondonar}
        />
      ) : null}
    </main>
  );
}
