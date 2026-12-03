import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldRow, fieldErrorsFrom } from '@/components/constructora/FieldRow';
import { useConstructoraMutation, useProjects } from '@/hooks/useConstructora';
import { constructoraAPI, type TeamMemberRow } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import { LEAD_SOURCE_LABELS } from '@/lib/constructora/labels';
import type { Lead, LeadSource } from '@/types/constructora';

/** Altas y cambios de un prospecto. Todos exigen `constructora.leads.manage` (lo decide quien los abre). */
const MANUAL_SOURCES: LeadSource[] = ['oficina', 'whatsapp', 'otro'];
const FIELDS = ['project', 'name', 'phone', 'email', 'message', 'source', 'status', 'detail'] as const;
type Field = (typeof FIELDS)[number];

function Footer({ onClose, pending, label, disabled }: { onClose: () => void; pending: boolean; label: string; disabled?: boolean }) {
  return (
    <div className="flex justify-end gap-3 pt-2">
      <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={pending}>Cancelar</button>
      <button type="submit" className="cf-btn cf-btn--primary" disabled={pending || disabled}>
        {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
        {label}
      </button>
    </div>
  );
}

/** «Nuevo prospecto»: alta a mano, sin aviso al equipo. Un teléfono o un correo es obligatorio (lo valida el servidor). */
export function LeadDialog({ onClose }: { onClose: () => void }) {
  const projects = useProjects({ page_size: 500 });
  const [values, setValues] = useState({
    project: '', name: '', phone: '', email: '', message: '', source: 'oficina' as LeadSource, status: 'nuevo',
  });
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const save = useConstructoraMutation((body: Partial<Lead>) => constructoraAPI.createLead(body));
  const set = (k: keyof typeof values) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [k]: e.target.value }));

  function submit(e: FormEvent) {
    e.preventDefault();
    const missing: typeof errors = {};
    if (!values.project) missing.project = 'Elige el proyecto.';
    if (!values.name.trim()) missing.name = 'Indica el nombre.';
    setErrors(missing);
    setGeneral(null);
    if (Object.keys(missing).length) return;
    save.mutate(
      {
        project: values.project, name: values.name.trim(), phone: values.phone.trim(), email: values.email.trim(),
        message: values.message.trim(), source: values.source, status: values.status as Lead['status'],
      },
      {
        onSuccess: () => { toast.success('Prospecto creado'); onClose(); },
        onError: (err) => {
          const byField = fieldErrorsFrom(err, FIELDS);
          setErrors(byField);
          // `detail` (teléfono o correo) se ve arriba del formulario, como el resto de errores generales.
          setGeneral(byField.detail ?? (Object.keys(byField).length === 0 ? constructoraError(err, 'No se pudo crear el prospecto.') : null));
        },
      },
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Nuevo prospecto</DialogTitle>
          <DialogDescription>Para quien pidió una unidad por teléfono o en la oficina. No reserva la unidad ni avisa al equipo.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-5">
          {general && <Alert variant="destructive" role="alert"><AlertDescription>{general}</AlertDescription></Alert>}
          <FieldRow id="lead-project" label="Proyecto" error={errors.project}>
            {(p) => (
              <select {...p} className="cf-select-line" value={values.project} onChange={set('project')}>
                <option value="">Elige un proyecto</option>
                {(projects.data?.results ?? []).map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
              </select>
            )}
          </FieldRow>
          <FieldRow id="lead-name" label="Nombre" error={errors.name}>
            {(p) => <input {...p} className="cf-input" value={values.name} onChange={set('name')} />}
          </FieldRow>
          <div className="grid grid-cols-2 gap-4">
            <FieldRow id="lead-phone" label="Teléfono" error={errors.phone}>
              {(p) => <input {...p} inputMode="tel" className="cf-input cf-input--mono" value={values.phone} onChange={set('phone')} />}
            </FieldRow>
            <FieldRow id="lead-email" label="Correo" error={errors.email}>
              {(p) => <input {...p} type="email" className="cf-input" value={values.email} onChange={set('email')} />}
            </FieldRow>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <FieldRow id="lead-source" label="Llegó por" error={errors.source}>
              {(p) => (
                <select {...p} className="cf-select-line" value={values.source} onChange={set('source')}>
                  {MANUAL_SOURCES.map((s) => <option key={s} value={s}>{LEAD_SOURCE_LABELS[s]}</option>)}
                </select>
              )}
            </FieldRow>
            <FieldRow id="lead-status" label="Estado" error={errors.status}>
              {(p) => (
                <select {...p} className="cf-select-line" value={values.status} onChange={set('status')}>
                  <option value="nuevo">Nuevo</option>
                  <option value="contactado">Contactado</option>
                </select>
              )}
            </FieldRow>
          </div>
          <FieldRow id="lead-message" label="Mensaje" error={errors.message} hint="Opcional">
            {(p) => <textarea {...p} rows={3} className="cf-input" value={values.message} onChange={set('message')} />}
          </FieldRow>
          <Footer onClose={onClose} pending={save.isPending} label={save.isPending ? 'Guardando…' : 'Crear prospecto'} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Member = TeamMemberRow;

const memberName = (m: Member) => m.full_name || [m.first_name, m.last_name].filter(Boolean).join(' ') || m.email || `Usuario ${m.id}`;

/** Equipo completo (todas las páginas) y sólo usuarios activos. */
function useActiveMembers() {
  return useQuery({
    queryKey: ['team', 'all'],
    queryFn: () => constructoraAPI.listTeam(),
    staleTime: 2 * 60 * 1000,
    retry: false,
    select: (rows): Member[] => rows.filter((m) => m.is_active !== false),
  });
}

const status403 = (err: unknown) => (err as { response?: { status?: number } } | null)?.response?.status === 403;

/** «Asignar»: quién atiende al prospecto (o nadie, sólo si se elige «Sin asignar»). */
export function AssignLeadDialog({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const members = useActiveMembers();
  const [value, setValue] = useState(lead.assigned_to ? String(lead.assigned_to) : '');
  const [error, setError] = useState<string | null>(null);
  const save = useConstructoraMutation((assigned_to: number | null) => constructoraAPI.updateLead(lead.id, { assigned_to }));

  const list = members.data ?? [];
  // Quien atiende hoy siempre es una opción, aunque no venga en la lista (usuario dado de baja o error de lectura).
  const current: Member | null =
    lead.assigned_to && !list.some((m) => m.id === lead.assigned_to)
      ? { id: lead.assigned_to, full_name: lead.assigned_to_name ?? undefined }
      : null;
  const ready = members.isSuccess;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setError(null);
    save.mutate(value ? Number(value) : null, {
      onSuccess: () => { toast.success('Prospecto asignado'); onClose(); },
      onError: (err) => setError(constructoraError(err, 'No se pudo asignar el prospecto.')),
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Asignar prospecto</DialogTitle>
          <DialogDescription>Quién atiende a {lead.name}.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-5">
          {members.isError && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>
                {status403(members.error)
                  ? 'No tienes permiso para ver al equipo, así que no se puede elegir a quién asignar. Pídele a un administrador el permiso «ver equipo».'
                  : 'No se pudo cargar la lista del equipo. Cierra e inténtalo de nuevo.'}
              </AlertDescription>
            </Alert>
          )}
          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          <FieldRow id="lead-assignee" label="Atiende">
            {(p) => (
              <select {...p} className="cf-select-line" disabled={!ready} value={value} onChange={(e) => setValue(e.target.value)}>
                <option value="">Sin asignar</option>
                {current && <option value={current.id}>{memberName(current)}</option>}
                {list.map((m) => <option key={m.id} value={m.id}>{memberName(m)}</option>)}
              </select>
            )}
          </FieldRow>
          <Footer onClose={onClose} pending={save.isPending} disabled={!ready} label={save.isPending ? 'Guardando…' : members.isPending ? 'Cargando equipo…' : 'Asignar'} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** «Descartar»: confirma dentro de la página y exige el motivo (el servidor también lo exige). */
export function DiscardLeadDialog({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useConstructoraMutation((discard_reason: string) =>
    constructoraAPI.updateLead(lead.id, { status: 'descartado', discard_reason }),
  );

  async function confirm() {
    const text = reason.trim();
    if (!text) {
      setError('Indica el motivo del descarte.');
      return false;
    }
    setError(null);
    try {
      await save.mutateAsync(text);
      toast.success('Prospecto descartado');
      return true;
    } catch (err) {
      setError(fieldErrorsFrom(err, ['discard_reason']).discard_reason ?? constructoraError(err, 'No se pudo descartar el prospecto.'));
      return false;
    }
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Descartar prospecto"
      description={`${lead.name} sale de los prospectos abiertos. Queda el motivo en su ficha.`}
      confirmLabel="Descartar prospecto"
      variant="destructive"
      onConfirm={confirm}
    >
      <FieldRow id="lead-discard-reason" label="Motivo" error={error ?? undefined}>
        {(p) => <textarea {...p} rows={3} className="cf-input" value={reason} onChange={(e) => setReason(e.target.value)} />}
      </FieldRow>
    </ConfirmDialog>
  );
}
