import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldRow, fieldErrorsFrom } from '@/components/constructora/FieldRow';
import { SellerPhotoField } from '@/components/constructora/SellerPhotoField';
import { CONSTRUCTORA_KEY, useSellerCandidates } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { rolesAPI } from '@/lib/api/roles';
import { usersAPI, type CreateUserData } from '@/lib/api/users';
import { constructoraError } from '@/lib/constructora/errors';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';
import type { Seller, SellerBody, SellerKind } from '@/types/constructora';

/**
 * Alta o edición de un vendedor. Al darlo de alta se elige si entra al sistema: no entra (sólo su
 * nombre), ya es del equipo (se elige) o se le crea su usuario aquí mismo. El PUT reemplaza la ficha entera.
 */
const FIELDS = ['name', 'user', 'kind', 'notes', 'email', 'id_type', 'id_number', 'phone', 'address', 'bank_name', 'bank_account_type', 'bank_account_number'] as const;
const ACCOUNT_FIELDS = ['first_name', 'last_name', 'email', 'password', 'role'] as const;
export const ID_LABELS: Record<string, string> = { cedula: 'Cédula', rnc: 'RNC', passport: 'Pasaporte' };

const HANDLED = Symbol('handled');

/** `none`: no entra al sistema; `team`: ya es del equipo; `new`: se le crea el usuario. */
type Access = 'none' | 'team' | 'new';
type Ficha = Omit<SellerBody, 'user'>;
type Errors = Partial<Record<(typeof FIELDS)[number], string>>;
type AccountErrors = Partial<Record<(typeof ACCOUNT_FIELDS)[number], string>>;

const EMPTY: Ficha = {
  name: '', is_active: true, kind: 'externo', notes: '', email: '', id_type: '', id_number: '', phone: '', address: '',
  bank_name: '', bank_account_type: '', bank_account_number: '',
};
const NO_ACCOUNT = { first_name: '', last_name: '', email: '', password: '', role: '' };

function fichaOf(seller: Seller): Ficha {
  return {
    name: seller.user === null ? seller.name : '', is_active: seller.is_selling,
    kind: seller.kind, notes: seller.notes, email: seller.email, id_type: seller.id_type, id_number: seller.id_number,
    phone: seller.phone, address: seller.address, bank_name: seller.bank_name, bank_account_type: seller.bank_account_type,
    bank_account_number: seller.bank_account_number,
  };
}

const trimmed = (form: Ficha): Ficha =>
  Object.fromEntries(Object.entries(form).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])) as Ficha;

export function SellerDialog({ seller, onClose, onCreated }: { seller?: Seller; onClose: () => void; onCreated?: (seller: Seller) => void }) {
  const can = useCan();
  const queryClient = useQueryClient();
  const { user: me } = useAuth();
  const canCreateUser = can('team.create');
  // Como el alta de Equipo: el rol sólo lo elige quien asigna roles; si no, entra como «Sólo lectura».
  const canAssign = can('team.assign_roles');
  const canAdmin = !!(me?.is_tenant_owner || me?.is_superuser);
  const creating = !seller;
  const linkable = creating || seller.user === null; // se le puede enlazar un usuario del equipo
  const candidatesQ = useSellerCandidates({ enabled: linkable });
  const candidates = candidatesQ.data ?? [];
  const [access, setAccess] = useState<Access>('none');
  const [form, setForm] = useState<Ficha>(() => (seller ? fichaOf(seller) : EMPTY));
  const [teamUser, setTeamUser] = useState('');
  const [account, setAccount] = useState(NO_ACCOUNT);
  const [errors, setErrors] = useState<Errors>({});
  const [accountErrors, setAccountErrors] = useState<AccountErrors>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const rolesQ = useQuery({ queryKey: ['roles'], queryFn: () => rolesAPI.list(), enabled: canCreateUser && canAssign && access === 'new' });
  // Nadie da un rol con permisos que él no tiene; «admin», sólo el dueño (igual que el backend).
  const offered = useMemo(
    () => (rolesQ.data ?? []).filter((r) => (canAdmin ? true : r.key !== 'admin' && r.permissions.every((c) => can(c)))),
    [rolesQ.data, canAdmin, can],
  );
  useEffect(() => {
    if (!account.role && offered.some((r) => r.key === 'viewer')) setAccount((a) => ({ ...a, role: 'viewer' }));
  }, [account.role, offered]);
  const busy = useRef(false);
  const set = <K extends keyof Ficha>(key: K, value: Ficha[K]) => setForm((f) => ({ ...f, [key]: value }));
  const setAcc = <K extends keyof typeof NO_ACCOUNT>(key: K, value: (typeof NO_ACCOUNT)[K]) => setAccount((a) => ({ ...a, [key]: value }));
  const named = access === 'none' && linkable; // el nombre lo escribe quien da de alta

  async function save(): Promise<Seller> {
    const body: SellerBody = trimmed(form);
    if (access === 'new') body.email = ''; // su correo es el de acceso
    if (access === 'team') body.user = Number(teamUser);
    if (access === 'new') {
      // Primero el usuario (con las reglas de Equipo); si luego falla la ficha, queda en «Ya es del equipo».
      let user;
      try {
        const email = account.email.trim();
        const data: CreateUserData = {
          first_name: account.first_name.trim(), last_name: account.last_name.trim(), email, password: account.password,
        };
        if (canAssign) data.role = account.role;
        user = await usersAPI.createTeamMember(data);
      } catch (err) {
        const byField = fieldErrorsFrom(err, ACCOUNT_FIELDS);
        const username = fieldErrorsFrom(err, ['username']).username;
        if (username && !byField.email) byField.email = username;
        setAccountErrors(byField);
        if (Object.keys(byField).length === 0) setGeneral(constructoraError(err, 'No se pudo crear el usuario.'));
        throw HANDLED;
      }
      body.user = Number(user.id);
      setAccess('team');
      setTeamUser(String(user.id));
      setAccount(NO_ACCOUNT);
      void queryClient.invalidateQueries({ queryKey: CONSTRUCTORA_KEY });
    }
    if (body.user !== undefined) body.name = '';
    return seller ? constructoraAPI.putSeller(seller.id, body) : constructoraAPI.createSeller(body);
  }

  function validate(): boolean {
    const next: Errors = {};
    const acc: AccountErrors = {};
    if (named && !form.name.trim()) next.name = 'Escribe el nombre del vendedor.';
    if (access === 'team' && !teamUser) next.user = 'Elige a la persona del equipo.';
    if (access === 'new') {
      if (!account.first_name.trim()) acc.first_name = 'Escribe el nombre.';
      if (!account.last_name.trim()) acc.last_name = 'Escribe el apellido.';
      if (!account.email.trim()) acc.email = 'Escribe el correo con que va a entrar.';
      if (account.password.length < 8) acc.password = 'La clave lleva al menos 8 caracteres.';
      if (canAssign && !offered.some((r) => r.key === account.role)) acc.role = 'Elige un rol.';
    }
    setErrors(next);
    setAccountErrors(acc);
    return Object.keys(next).length + Object.keys(acc).length === 0;
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy.current) return;
    setGeneral(null);
    if (!validate()) return;
    busy.current = true;
    setPending(true);
    save()
      .then((saved) => {
        void queryClient.invalidateQueries({ queryKey: CONSTRUCTORA_KEY });
        toast.success(creating ? 'Vendedor agregado' : 'Vendedor actualizado');
        if (creating) onCreated?.(saved);
        onClose();
      })
      .catch((err) => {
        if (err === HANDLED) return; // el alta del usuario ya dejó su mensaje
        const byField = fieldErrorsFrom(err, FIELDS);
        setErrors(byField);
        if (Object.keys(byField).length === 0) setGeneral(constructoraError(err, 'No se pudo guardar el vendedor.'));
      })
      .finally(() => { busy.current = false; setPending(false); });
  }

  const options: [Access, string, string][] = [
    ['none', 'No entra al sistema', 'Sólo queda su ficha: figura en las ventas y cobra su comisión.'],
    ['team', 'Ya es del equipo', 'Alguien que ya tiene usuario y todavía no es vendedor.'],
    ...(creating && canCreateUser ? [['new', 'Crearle un usuario', 'Entra al sistema con su correo y su clave.'] as [Access, string, string]] : []),
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{seller ? seller.name : 'Agregar vendedor'}</DialogTitle>
          <DialogDescription>
            {creating ? 'Un vendedor puede ser alguien del equipo o alguien de fuera que nunca entra al sistema. ' : 'Ficha del vendedor. '}
            Su documento, contacto y cuenta salen en el comprobante de la comisión. Un vendedor externo cobra su comisión aparte de la oficina.
          </DialogDescription>
        </DialogHeader>
        {seller && <SellerPhotoField seller={seller} />}
        <form onSubmit={submit} noValidate className="space-y-6">
          {general && <Alert variant="destructive" role="alert"><AlertDescription>{general}</AlertDescription></Alert>}
          {linkable ? (
            <fieldset>
              <legend className="cf-label">Acceso al sistema</legend>
              <div className="mt-2 grid gap-2 sm:grid-cols-3">
                {options.map(([value, label, hint]) => (
                  <label key={value} className={`flex cursor-pointer gap-2.5 rounded border px-3 py-2.5 text-[13px] ${access === value ? 'border-forest-900 bg-forest-900/[0.03]' : 'border-forest-900/15'}`}>
                    <input type="radio" name="seller-access" className="mt-0.5" checked={access === value} onChange={() => { setAccess(value); setErrors({}); setAccountErrors({}); }} />
                    <span><span className="block font-medium text-forest-900">{label}</span><span className="block text-[12px] text-sage-600">{hint}</span></span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
            <p className="text-[13px] text-sage-600">
              {seller.has_access ? 'Entra al sistema con su usuario del equipo; su nombre se cambia en Equipo.' : 'Su usuario del equipo está inactivo; su nombre se cambia en Equipo.'}
            </p>
          )}
          {named && (
            <FieldRow id="seller-name" label="Nombre completo" error={errors.name}>
              {(p) => <input {...p} maxLength={150} className="cf-input" value={form.name} onChange={(e) => set('name', e.target.value)} />}
            </FieldRow>
          )}
          {access === 'team' && (
            <FieldRow id="seller-user" label="Persona del equipo" error={errors.user} hint={candidatesQ.data && candidates.length === 0 ? 'Todos los del equipo ya son vendedores.' : undefined}>
              {(p) => (
                <select {...p} className="cf-select-line" value={teamUser} onChange={(e) => setTeamUser(e.target.value)}>
                  <option value="">Elegir…</option>
                  {candidates.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.email}</option>)}
                </select>
              )}
            </FieldRow>
          )}
          {access === 'new' && (
            <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
              <FieldRow id="seller-first-name" label="Nombre" error={accountErrors.first_name}>
                {(p) => <input {...p} maxLength={150} className="cf-input" value={account.first_name} onChange={(e) => setAcc('first_name', e.target.value)} />}
              </FieldRow>
              <FieldRow id="seller-last-name" label="Apellido" error={accountErrors.last_name}>
                {(p) => <input {...p} maxLength={150} className="cf-input" value={account.last_name} onChange={(e) => setAcc('last_name', e.target.value)} />}
              </FieldRow>
              <FieldRow id="seller-login-email" label="Correo de acceso" error={accountErrors.email}>
                {(p) => <input {...p} type="email" maxLength={254} autoComplete="off" className="cf-input" value={account.email} onChange={(e) => setAcc('email', e.target.value)} />}
              </FieldRow>
              <FieldRow id="seller-password" label="Clave" error={accountErrors.password} hint="Al menos 8 caracteres.">
                {(p) => <input {...p} type="password" autoComplete="new-password" className="cf-input" value={account.password} onChange={(e) => setAcc('password', e.target.value)} />}
              </FieldRow>
              {canAssign ? (
                <FieldRow
                  id="seller-role" label="Rol en el sistema"
                  error={accountErrors.role ?? (rolesQ.isError ? 'No se pudieron cargar los roles.' : undefined)}
                  hint="Lo que puede ver y hacer; se cambia después en Equipo."
                >
                  {(p) => (
                    <select {...p} className="cf-select-line" value={account.role} disabled={rolesQ.isLoading} onChange={(e) => setAcc('role', e.target.value)}>
                      <option value="">{rolesQ.isLoading ? 'Cargando roles…' : 'Elige un rol'}</option>
                      {offered.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}
                    </select>
                  )}
                </FieldRow>
              ) : (
                <p className="text-[13px] text-sage-600 sm:self-end">Entra como «Sólo lectura»; quien asigna roles se lo cambia en Equipo.</p>
              )}
            </div>
          )}
          <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
            <FieldRow id="seller-kind" label="Tipo" error={errors.kind}>
              {(p) => (
                <select {...p} className="cf-select-line" value={form.kind} onChange={(e) => set('kind', e.target.value as SellerKind)}>
                  <option value="oficina">De la oficina</option>
                  <option value="externo">Externo</option>
                </select>
              )}
            </FieldRow>
            <FieldRow id="seller-phone" label="Teléfono" error={errors.phone}>
              {(p) => <input {...p} type="tel" maxLength={30} className="cf-input cf-input--mono" value={form.phone} onChange={(e) => set('phone', e.target.value)} />}
            </FieldRow>
            {access !== 'new' && <FieldRow id="seller-email" label={access === 'none' && linkable ? 'Correo' : 'Correo de contacto'} error={errors.email} hint={access === 'none' && linkable ? 'Para contactarlo y para el comprobante.' : 'Para contactarlo y para el comprobante. Vacío, se usa el de su usuario; no cambia el correo con que entra.'}>
              {(p) => <input {...p} type="email" maxLength={254} autoComplete="off" className="cf-input" value={form.email} onChange={(e) => set('email', e.target.value)} />}
            </FieldRow>}
            {access !== 'new' && <div className="hidden sm:block" aria-hidden="true" />}
            <FieldRow id="seller-id-type" label="Documento" error={errors.id_type}>
              {(p) => (
                <select {...p} className="cf-select-line" value={form.id_type} onChange={(e) => set('id_type', e.target.value as SellerBody['id_type'])}>
                  <option value="">Sin documento</option>
                  <option value="cedula">Cédula</option>
                  <option value="rnc">RNC</option>
                  <option value="passport">Pasaporte</option>
                </select>
              )}
            </FieldRow>
            <FieldRow id="seller-id-number" label="Número de documento" error={errors.id_number} hint={form.id_type === 'cedula' ? '11 dígitos' : form.id_type === 'rnc' ? '9 dígitos' : undefined}>
              {(p) => <input {...p} maxLength={30} className="cf-input cf-input--mono" value={form.id_number} onChange={(e) => set('id_number', e.target.value)} />}
            </FieldRow>
          </div>
          <FieldRow id="seller-address" label="Dirección" error={errors.address}>
            {(p) => <input {...p} maxLength={255} className="cf-input" value={form.address} onChange={(e) => set('address', e.target.value)} />}
          </FieldRow>
          <fieldset>
            <legend className="cf-label">Cuenta donde cobra la comisión</legend>
            <div className="mt-2 grid gap-x-6 gap-y-5 sm:grid-cols-3">
              <FieldRow id="seller-bank" label="Banco" error={errors.bank_name}>
                {(p) => <input {...p} maxLength={100} className="cf-input" value={form.bank_name} onChange={(e) => set('bank_name', e.target.value)} />}
              </FieldRow>
              <FieldRow id="seller-account-type" label="Tipo de cuenta" error={errors.bank_account_type}>
                {(p) => (
                  <select {...p} className="cf-select-line" value={form.bank_account_type} onChange={(e) => set('bank_account_type', e.target.value as SellerBody['bank_account_type'])}>
                    <option value="">—</option>
                    <option value="ahorros">Ahorros</option>
                    <option value="corriente">Corriente</option>
                  </select>
                )}
              </FieldRow>
              <FieldRow id="seller-account" label="Número de cuenta" error={errors.bank_account_number}>
                {(p) => <input {...p} maxLength={40} className="cf-input cf-input--mono" value={form.bank_account_number} onChange={(e) => set('bank_account_number', e.target.value)} />}
              </FieldRow>
            </div>
          </fieldset>
          <FieldRow id="seller-notes" label="Notas" error={errors.notes} hint="Opcional, hasta 255 caracteres.">
            {(p) => <input {...p} maxLength={255} className="cf-input" value={form.notes} onChange={(e) => set('notes', e.target.value)} />}
          </FieldRow>
          {seller && (
            <label className="flex items-start gap-2.5 text-[13px] text-forest-900">
              <input type="checkbox" className="mt-0.5" checked={form.is_active} onChange={(e) => set('is_active', e.target.checked)} />
              <span>Sigue vendiendo<span className="block text-[12px] text-sage-600">Sin marcar ya no sale para ventas nuevas; sus ventas y comisiones se conservan.</span></span>
            </label>
          )}
          {creating && <p className="text-[12px] text-sage-600">La foto de perfil se agrega después, en su ficha.</p>}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={pending}>Cancelar</button>
            <button type="submit" className="cf-btn cf-btn--primary" disabled={pending}>
              {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {creating ? 'Agregar vendedor' : 'Guardar'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
