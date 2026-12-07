import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { FieldRow, fieldErrorsFrom } from '@/components/constructora/FieldRow';
import { SaveButton, SettingsSection, ToggleRow } from '@/components/constructora/settings/SettingsParts';
import { useConstructoraMutation, useProjects } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError, forbiddenMessage } from '@/lib/constructora/errors';
import { COMMISSION_EARNED_ON_LABELS, COMMISSION_TYPE_LABELS, NOTIFY_CHANNEL_LABELS } from '@/lib/constructora/labels';
import { currencySymbol } from '@/lib/constructora/money';
import { changedFields } from '@/lib/constructora/settings';
import type { CommissionEarnedOn, CommissionType, NotifyChannel, Project, ProjectRulesPatch } from '@/types/constructora';

const FIELDS = ['publish_price', 'notify_buyer', 'notify_channel', 'commission_enabled', 'commission_type', 'commission_value', 'commission_earned_on'] as const;
type Field = (typeof FIELDS)[number];

const toDraft = (p: Project) => ({
  publish_price: p.publish_price, notify_buyer: p.notify_buyer, notify_channel: p.notify_channel,
  commission_enabled: p.commission_enabled, commission_type: p.commission_type,
  commission_value: p.commission_value ?? '', commission_earned_on: p.commission_earned_on,
});

/** Reglas de un proyecto: manda sólo lo que cambió y deja bajo cada campo el error del servidor. */
function ProjectRules({ project }: { project: Project }) {
  const saved = toDraft(project);
  const [draft, setDraft] = useState(saved);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const busy = useRef(false);
  const save = useConstructoraMutation((body: ProjectRulesPatch) => constructoraAPI.patchProject(project.id, body));
  const changes = changedFields(draft, saved, FIELDS);
  const dirty = Object.keys(changes).length > 0;
  const set = <K extends Field>(key: K, value: (typeof draft)[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const id = (name: string) => `pr-${project.id}-${name}`;

  function onSave() {
    if (busy.current || !dirty) return;
    const { commission_value, ...rest } = changes;
    const body: ProjectRulesPatch = { ...rest };
    if (commission_value !== undefined) {
      const text = commission_value.trim();
      if (text !== '' && !(/^\d+(\.\d{1,2})?$/.test(text) && Number(text) > 0)) {
        setErrors({ commission_value: 'Escribe un número mayor que 0, con hasta 2 decimales.' });
        return;
      }
      body.commission_value = text === '' ? null : text;
    }
    busy.current = true;
    setErrors({});
    save.mutate(body, {
      onSuccess: () => toast.success(`Reglas de «${project.name}» guardadas`),
      onError: (err) => {
        const byField = fieldErrorsFrom(err, FIELDS);
        setErrors(byField);
        if (Object.keys(byField).length === 0) toast.error(constructoraError(err, 'No se pudieron guardar las reglas del proyecto.'));
      },
      onSettled: () => { busy.current = false; },
    });
  }

  const commission = draft.commission_enabled;
  return (
    <article aria-label={project.name} className="rounded border border-forest-900/10 bg-white p-5">
      <h3 className="font-medium text-forest-900">{project.name} <span className="cf-table__sub inline">· vende en {currencySymbol(project.currency)}</span></h3>
      <div className="mt-2">
        <ToggleRow id={id('price')} label="Publicar el precio" hint="El precio sale en la página web." checked={draft.publish_price} onChange={(v) => set('publish_price', v)} />
        {errors.publish_price && <p className="cf-error" role="alert">{errors.publish_price}</p>}
        <ToggleRow id={id('notify')} label="Avisar al comprador" hint="Cada pago le llega al comprador." checked={draft.notify_buyer} onChange={(v) => set('notify_buyer', v)} />
        {errors.notify_buyer && <p className="cf-error" role="alert">{errors.notify_buyer}</p>}
      </div>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <FieldRow id={id('channel')} label="Canal del aviso" error={errors.notify_channel}>
          {(p) => (
            <select {...p} className="cf-select-line" value={draft.notify_channel} onChange={(e) => set('notify_channel', e.target.value as NotifyChannel)}>
              {(Object.keys(NOTIFY_CHANNEL_LABELS) as NotifyChannel[]).map((c) => <option key={c} value={c}>{NOTIFY_CHANNEL_LABELS[c]}</option>)}
            </select>
          )}
        </FieldRow>
      </div>
      <ToggleRow id={id('commission')} label="Comisión activa" hint="El vendedor gana una comisión por cada venta de este proyecto." checked={commission} onChange={(v) => set('commission_enabled', v)} />
      {errors.commission_enabled && <p className="cf-error" role="alert">{errors.commission_enabled}</p>}
      <div className="mt-3 grid gap-4 sm:grid-cols-3">
        <FieldRow id={id('type')} label="Tipo de comisión" error={errors.commission_type}>
          {(p) => (
            <select {...p} className="cf-select-line" value={draft.commission_type} onChange={(e) => set('commission_type', e.target.value as CommissionType | '')}>
              <option value="">Sin tipo</option>
              {(Object.keys(COMMISSION_TYPE_LABELS) as CommissionType[]).map((c) => <option key={c} value={c}>{COMMISSION_TYPE_LABELS[c]}</option>)}
            </select>
          )}
        </FieldRow>
        <FieldRow
          id={id('value')} label="Valor de la comisión" error={errors.commission_value}
          hint={draft.commission_type === 'porcentaje' ? '% del precio, hasta 100' : draft.commission_type === 'fijo' ? `Monto en ${currencySymbol(project.currency)}` : undefined}
        >
          {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={draft.commission_value} onChange={(e) => set('commission_value', e.target.value)} />}
        </FieldRow>
        <FieldRow id={id('earned')} label="Cuándo se gana" error={errors.commission_earned_on}>
          {(p) => (
            <select {...p} className="cf-select-line" value={draft.commission_earned_on} onChange={(e) => set('commission_earned_on', e.target.value as CommissionEarnedOn | '')}>
              <option value="">Elige cuándo</option>
              {(Object.keys(COMMISSION_EARNED_ON_LABELS) as CommissionEarnedOn[]).map((c) => <option key={c} value={c}>{COMMISSION_EARNED_ON_LABELS[c]}</option>)}
            </select>
          )}
        </FieldRow>
      </div>
      <div className="mt-4 flex justify-end">
        <SaveButton dirty={dirty} pending={save.isPending} onClick={onSave} />
      </div>
    </article>
  );
}

/** Reglas de cada proyecto: publicar el precio, avisos al comprador y comisión del vendedor. */
export function ProjectRulesSection() {
  const projectsQ = useProjects({ page_size: 500 });
  const projects = projectsQ.data?.results ?? [];
  return (
    <SettingsSection
      id="cs-proyectos" eyebrow="05 · Proyectos" title="Reglas por proyecto"
      description="Cada proyecto decide si publica el precio, cómo avisa al comprador y si el vendedor gana comisión. En cada venta la comisión se puede ajustar a mano."
    >
      {projectsQ.error ? (
        <p className="cf-error" role="alert">{forbiddenMessage(projectsQ.error, 'constructora.projects.view', 'los proyectos') ?? 'No se pudieron cargar los proyectos.'}</p>
      ) : projectsQ.isLoading ? (
        <p className="text-[13px] text-sage-600">Cargando…</p>
      ) : projects.length === 0 ? (
        <p className="text-[13px] text-sage-600">Todavía no hay proyectos.</p>
      ) : (
        <div className="space-y-4">{projects.map((project) => <ProjectRules key={project.id} project={project} />)}</div>
      )}
    </SettingsSection>
  );
}
