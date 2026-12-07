import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FieldRow } from '@/components/constructora/FieldRow';
import { ListEditor } from '@/components/constructora/settings/ListEditor';
import { SaveButton, SettingsSection } from '@/components/constructora/settings/SettingsParts';
import { useSettingsSave } from '@/components/constructora/settings/useSettingsSave';
import { constructoraAPI, type TeamMemberRow } from '@/lib/api/constructora';
import { useBaselineDraft } from '@/components/constructora/settings/useBaselineDraft';
import { MAX_RECIPIENTS } from '@/lib/constructora/settings';
import type { ConstructoraSettings } from '@/types/constructora';

const FIELDS = ['inquiry_emails', 'inquiry_phones'] as const;
const pick = (s: ConstructoraSettings) => ({ inquiry_emails: s.inquiry_emails, inquiry_phones: s.inquiry_phones });
const memberName = (m: TeamMemberRow) => m.full_name || [m.first_name, m.last_name].filter(Boolean).join(' ') || m.email || `Usuario ${m.id}`;

/** Equipo completo (todas las páginas), sólo activos y con correo. Un 403 (falta `team.view`) apaga el selector sin avisar. */
function useTeamWithEmail() {
  return useQuery({
    queryKey: ['team', 'all'],
    queryFn: () => constructoraAPI.listTeam(),
    staleTime: 2 * 60 * 1000,
    retry: false,
    select: (rows) => rows.filter((m) => m.is_active !== false && !!m.email),
  });
}

/** Correos y teléfonos que reciben el aviso de cada solicitud de la web. */
export function TeamSection({ settings }: { settings: ConstructoraSettings }) {
  const { draft, set, changes: changesOf, commit } = useBaselineDraft(pick(settings));
  const [clientErrors, setClientErrors] = useState<Partial<Record<(typeof FIELDS)[number], string>>>({});
  const { submit, errors, pending } = useSettingsSave(FIELDS);
  const teamQ = useTeamWithEmail();
  const changes = changesOf(FIELDS);
  const dirty = Object.keys(changes).length > 0;

  const available = (teamQ.data ?? []).filter((m) => !draft.inquiry_emails.includes((m.email ?? '').toLowerCase()));

  function onSave() {
    const next: typeof clientErrors = {};
    if (draft.inquiry_emails.length > MAX_RECIPIENTS) next.inquiry_emails = `Como máximo ${MAX_RECIPIENTS} correos.`;
    if (draft.inquiry_phones.length > MAX_RECIPIENTS) next.inquiry_phones = `Como máximo ${MAX_RECIPIENTS} teléfonos.`;
    setClientErrors(next);
    if (Object.keys(next).length === 0) submit(changes, (saved) => commit(pick(saved), Object.keys(changes) as (typeof FIELDS)[number][]));
  }

  return (
    <SettingsSection
      id="cs-equipo" eyebrow="06 · Solicitudes" title="Equipo que recibe las solicitudes"
      description="Cada solicitud de la página web avisa a estos correos y teléfonos, y aparece en Prospectos."
    >
      <div className="space-y-5">
        <ListEditor
          id="cs-emails" label="Correos" value={draft.inquiry_emails} inputMode="email" placeholder="ventas@martinsa.com.do"
          onChange={(v) => { set('inquiry_emails', v); setClientErrors((e) => ({ ...e, inquiry_emails: undefined })); }}
          error={clientErrors.inquiry_emails ?? errors.inquiry_emails} hint={`Uno por línea · hasta ${MAX_RECIPIENTS}`}
        />
        {available.length > 0 && (
          <FieldRow id="cs-team-pick" label="Agregar del equipo">
            {(p) => (
              <select
                {...p} className="cf-select-line" value=""
                onChange={(e) => {
                  const email = e.target.value.trim().toLowerCase();
                  if (email) set('inquiry_emails', [...draft.inquiry_emails, email]);
                }}
              >
                <option value="">Elige a quién agregar</option>
                {available.map((m) => <option key={m.id} value={m.email}>{memberName(m)} · {m.email}</option>)}
              </select>
            )}
          </FieldRow>
        )}
        <ListEditor
          id="cs-phones" label="Teléfonos" value={draft.inquiry_phones} inputMode="tel" placeholder="809-555-0100"
          onChange={(v) => { set('inquiry_phones', v); setClientErrors((e) => ({ ...e, inquiry_phones: undefined })); }}
          error={clientErrors.inquiry_phones ?? errors.inquiry_phones} hint={`Uno por línea, con al menos 7 dígitos · hasta ${MAX_RECIPIENTS}`}
        />
        <div className="flex justify-end">
          <SaveButton dirty={dirty} pending={pending} onClick={onSave} />
        </div>
      </div>
    </SettingsSection>
  );
}
