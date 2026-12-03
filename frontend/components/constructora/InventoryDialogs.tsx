import { useState, type FormEvent, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldRow, fieldErrorsFrom } from '@/components/constructora/FieldRow';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import type { Building, Unit, UnitType } from '@/types/constructora';

/**
 * Altas y ediciones del inventario (edificios, tipos y unidades). Cada diálogo se monta sólo
 * mientras está abierto, así que arranca con el estado limpio. Con `projects.manage` (lo decide
 * quien los abre).
 */
function FormDialog({ title, description, onClose, onSubmit, pending, general, submitLabel, children }: {
  title: string; description?: string; onClose: () => void; onSubmit: (e: FormEvent) => void;
  pending: boolean; general: string | null; submitLabel: string; children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : <DialogDescription className="sr-only">{title}</DialogDescription>}
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="space-y-5">
          {general && (
            <Alert variant="destructive" role="alert"><AlertDescription>{general}</AlertDescription></Alert>
          )}
          {children}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={pending}>Cancelar</button>
            <button type="submit" className="cf-btn cf-btn--primary" disabled={pending}>
              {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {submitLabel}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const BUILDING_FIELDS = ['name', 'floors'] as const;

export function BuildingDialog({ projectId, building, onClose }: { projectId: string; building?: Building; onClose: () => void }) {
  const [name, setName] = useState(building?.name ?? '');
  const [floors, setFloors] = useState(String(building?.floors ?? ''));
  const [errors, setErrors] = useState<Partial<Record<(typeof BUILDING_FIELDS)[number], string>>>({});
  const [general, setGeneral] = useState<string | null>(null);

  const save = useConstructoraMutation((body: { name: string; floors: number }) =>
    building ? constructoraAPI.updateBuilding(building.id, body) : constructoraAPI.createBuilding({ ...body, project: projectId }),
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    const missing: typeof errors = {};
    if (!name.trim()) missing.name = 'Indica el nombre del edificio.';
    if (!/^\d+$/.test(floors) || Number(floors) < 1) missing.floors = 'Indica cuántos pisos tiene (al menos 1).';
    setErrors(missing);
    setGeneral(null);
    if (Object.keys(missing).length) return;
    save.mutate({ name: name.trim(), floors: Number(floors) }, {
      onSuccess: () => { toast.success(building ? 'Edificio actualizado' : 'Edificio creado'); onClose(); },
      onError: (err) => {
        const byField = fieldErrorsFrom(err, BUILDING_FIELDS);
        setErrors(byField);
        if (Object.keys(byField).length === 0) setGeneral(constructoraError(err, 'No se pudo guardar el edificio.'));
      },
    });
  }

  return (
    <FormDialog
      title={building ? `Editar ${building.name}` : 'Nuevo edificio'}
      onClose={onClose} onSubmit={submit} pending={save.isPending} general={general}
      submitLabel={save.isPending ? 'Guardando…' : building ? 'Guardar cambios' : 'Crear edificio'}
    >
      <FieldRow id="building-name" label="Nombre" error={errors.name} hint="Como se verá en el mapa: «Ed. 1», «Torre A»">
        {(p) => <input {...p} className="cf-input" value={name} onChange={(e) => setName(e.target.value)} />}
      </FieldRow>
      <FieldRow id="building-floors" label="Pisos" error={errors.floors}>
        {(p) => <input {...p} inputMode="numeric" className="cf-input cf-input--mono" value={floors} onChange={(e) => setFloors(e.target.value)} />}
      </FieldRow>
    </FormDialog>
  );
}

const TYPE_FIELDS = ['name', 'area_m2', 'bedrooms', 'bathrooms', 'floor_plan'] as const;
type TypeField = (typeof TYPE_FIELDS)[number];

export function UnitTypeDialog({ projectId, unitType, onClose }: { projectId: string; unitType?: UnitType; onClose: () => void }) {
  const [values, setValues] = useState({
    name: unitType?.name ?? '', area_m2: unitType?.area_m2 ?? '', bedrooms: String(unitType?.bedrooms ?? ''), bathrooms: unitType?.bathrooms ?? '',
  });
  const [plan, setPlan] = useState<File | null>(null);
  const [errors, setErrors] = useState<Partial<Record<TypeField, string>>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const save = useConstructoraMutation((body: FormData) => constructoraAPI.saveUnitType(unitType?.id ?? null, body));
  const set = (k: keyof typeof values) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [k]: e.target.value }));

  function submit(e: FormEvent) {
    e.preventDefault();
    const missing: typeof errors = {};
    if (!values.name.trim()) missing.name = 'Indica el nombre del tipo.';
    if (!values.area_m2.trim()) missing.area_m2 = 'Indica el área en m².';
    if (!/^\d+$/.test(values.bedrooms)) missing.bedrooms = 'Indica las habitaciones.';
    if (!values.bathrooms.trim()) missing.bathrooms = 'Indica los baños.';
    setErrors(missing);
    setGeneral(null);
    if (Object.keys(missing).length) return;
    const body = new FormData();
    if (!unitType) body.append('project', projectId);
    body.append('name', values.name.trim());
    body.append('area_m2', values.area_m2.trim());
    body.append('bedrooms', values.bedrooms);
    body.append('bathrooms', values.bathrooms.trim());
    if (plan) body.append('floor_plan', plan);
    save.mutate(body, {
      onSuccess: () => { toast.success(unitType ? 'Tipo actualizado' : 'Tipo creado'); onClose(); },
      onError: (err) => {
        const byField = fieldErrorsFrom(err, TYPE_FIELDS);
        setErrors(byField);
        if (Object.keys(byField).length === 0) setGeneral(constructoraError(err, 'No se pudo guardar el tipo.'));
      },
    });
  }

  return (
    <FormDialog
      title={unitType ? `Editar ${unitType.name}` : 'Nuevo tipo de unidad'}
      description="El plano del tipo lo usan las unidades que no tienen plano propio."
      onClose={onClose} onSubmit={submit} pending={save.isPending} general={general}
      submitLabel={save.isPending ? 'Guardando…' : unitType ? 'Guardar cambios' : 'Crear tipo'}
    >
      <FieldRow id="type-name" label="Nombre" error={errors.name}>
        {(p) => <input {...p} className="cf-input" value={values.name} onChange={set('name')} />}
      </FieldRow>
      <div className="grid grid-cols-3 gap-6">
        <FieldRow id="type-area" label="Área (m²)" error={errors.area_m2}>
          {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={values.area_m2} onChange={set('area_m2')} />}
        </FieldRow>
        <FieldRow id="type-bedrooms" label="Habitaciones" error={errors.bedrooms}>
          {(p) => <input {...p} inputMode="numeric" className="cf-input cf-input--mono" value={values.bedrooms} onChange={set('bedrooms')} />}
        </FieldRow>
        <FieldRow id="type-bathrooms" label="Baños" error={errors.bathrooms}>
          {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={values.bathrooms} onChange={set('bathrooms')} />}
        </FieldRow>
      </div>
      <FieldRow id="type-plan" label="Plano" error={errors.floor_plan} hint="Imagen o PDF">
        {(p) => <input {...p} type="file" accept="image/*,application/pdf" onChange={(ev) => setPlan(ev.target.files?.[0] ?? null)} />}
      </FieldRow>
    </FormDialog>
  );
}

const UNIT_FIELDS = ['list_price', 'area_m2', 'photo', 'floor_plan'] as const;
type UnitField = (typeof UNIT_FIELDS)[number];

export function UnitDialog({ unit, onClose }: { unit: Unit; onClose: () => void }) {
  const [price, setPrice] = useState(unit.list_price);
  const [area, setArea] = useState(unit.area_m2);
  const [photo, setPhoto] = useState<File | null>(null);
  const [plan, setPlan] = useState<File | null>(null);
  const [errors, setErrors] = useState<Partial<Record<UnitField, string>>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const save = useConstructoraMutation((body: FormData) => constructoraAPI.saveUnit(unit.id, body));

  function submit(e: FormEvent) {
    e.preventDefault();
    const missing: typeof errors = {};
    if (!price.trim()) missing.list_price = 'Indica el precio de lista.';
    if (!area.trim()) missing.area_m2 = 'Indica el área en m².';
    setErrors(missing);
    setGeneral(null);
    if (Object.keys(missing).length) return;
    const body = new FormData();
    body.append('list_price', price.trim());
    body.append('area_m2', area.trim());
    if (photo) body.append('photo', photo);
    if (plan) body.append('floor_plan', plan);
    save.mutate(body, {
      onSuccess: () => { toast.success('Unidad actualizada'); onClose(); },
      onError: (err) => {
        const byField = fieldErrorsFrom(err, UNIT_FIELDS);
        setErrors(byField);
        if (Object.keys(byField).length === 0) setGeneral(constructoraError(err, 'No se pudo guardar la unidad.'));
      },
    });
  }

  return (
    <FormDialog
      title={`Editar ${unit.building_name} · ${unit.number}`}
      description="El precio de lista no cambia las ventas que ya existen."
      onClose={onClose} onSubmit={submit} pending={save.isPending} general={general}
      submitLabel={save.isPending ? 'Guardando…' : 'Guardar cambios'}
    >
      <div className="grid grid-cols-2 gap-6">
        <FieldRow id="unit-price" label="Precio de lista" error={errors.list_price}>
          {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={price} onChange={(e) => setPrice(e.target.value)} />}
        </FieldRow>
        <FieldRow id="unit-area" label="Área (m²)" error={errors.area_m2}>
          {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={area} onChange={(e) => setArea(e.target.value)} />}
        </FieldRow>
      </div>
      <FieldRow id="unit-photo" label="Foto de la unidad" error={errors.photo} hint="JPG o PNG">
        {(p) => <input {...p} type="file" accept="image/*" onChange={(ev) => setPhoto(ev.target.files?.[0] ?? null)} />}
      </FieldRow>
      <FieldRow id="unit-plan" label="Plano propio de la unidad" error={errors.floor_plan} hint="Si no se sube, usa el plano del tipo">
        {(p) => <input {...p} type="file" accept="image/*,application/pdf" onChange={(ev) => setPlan(ev.target.files?.[0] ?? null)} />}
      </FieldRow>
    </FormDialog>
  );
}
