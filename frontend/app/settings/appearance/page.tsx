import { Field } from '@/components/ui/field';
import { Seccion } from '../loans/secciones/campos';
import { MarcoAjustes } from '../MarcoAjustes';
import { useBorradorFinanciera, type Errores, type Specs } from '../useBorradorFinanciera';

type Apariencia = { primary_color: string };

const COLOR_POR_DEFECTO = '#163300';
const HEX = /^#[0-9A-Fa-f]{6}$/;

const SPECS: Specs<Apariencia> = {
  primary_color: { etiqueta: 'color', defecto: COLOR_POR_DEFECTO },
};

/** Muestras: el color de la financiera es un dato que elige cada una, no un token del DS. */
const MUESTRAS: { nombre: string; hex: string }[] = [
  { nombre: 'Bosque', hex: '#163300' },
  { nombre: 'Azul', hex: '#1d4ed8' },
  { nombre: 'Verde azulado', hex: '#0f766e' },
  { nombre: 'Terracota', hex: '#9a3412' },
  { nombre: 'Morado', hex: '#6d28d9' },
  { nombre: 'Carmín', hex: '#be123c' },
];

const ERROR_HEX = 'Escribe un color como #163300.';

function validar(b: Apariencia): Errores<Apariencia> {
  return HEX.test(b.primary_color.trim()) ? {} : { primary_color: ERROR_HEX };
}

const OPCIONES = { validar, exito: 'Color guardado.' };

/** Texto legible sobre `hex`: negro si el color es claro, blanco si es oscuro. */
function tinta(hex: string): 'black' | 'white' {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? 'black' : 'white';
}

export default function AppearancePage() {
  const b = useBorradorFinanciera<Apariencia>(SPECS, OPCIONES);

  const contenido = () => {
    const valor = b.borrador!.primary_color;
    const valido = HEX.test(valor.trim());
    const muestra = valido ? valor.trim() : (b.original?.primary_color ?? COLOR_POR_DEFECTO);
    const texto = tinta(muestra);
    const elegido = valor.trim().toLowerCase();

    return (
      <Seccion
        id="ap-color"
        n="01"
        titulo="Color de la financiera"
        desc="Se usa en la barra lateral y en los botones principales de la app de tu equipo."
        ultima
      >
        <div className="grid grid-cols-1 gap-8 md:grid-cols-2">
          <div className="space-y-5">
            <div role="radiogroup" aria-label="Muestras de color" className="flex flex-wrap gap-2.5">
              {MUESTRAS.map((m) => (
                <label key={m.hex} className="relative cursor-pointer" title={`${m.nombre} · ${m.hex}`}>
                  <input
                    type="radio"
                    name="ap-muestra"
                    className="peer sr-only"
                    aria-label={`${m.nombre} · ${m.hex}`}
                    checked={elegido === m.hex}
                    onChange={() => b.set('primary_color', m.hex)}
                  />
                  <span
                    aria-hidden="true"
                    className="block h-9 w-9 rounded-full border border-forest-900/15 ring-offset-2 peer-checked:ring-2 peer-checked:ring-forest-900 peer-focus-visible:ring-2 peer-focus-visible:ring-sun-500"
                    style={{ background: m.hex }}
                  />
                </label>
              ))}
            </div>

            <div className="flex items-end gap-3">
              <div className="min-w-0 flex-1 sm:max-w-[220px]">
                <Field label="Color en hexadecimal" error={b.errores.primary_color} hint="Seis dígitos, p. ej. #163300.">
                  <input
                    id="ap-hex"
                    type="text"
                    className="cf-input cf-mono"
                    spellCheck={false}
                    maxLength={7}
                    value={valor}
                    onChange={(e) => b.set('primary_color', e.target.value)}
                  />
                </Field>
              </div>
              <input
                type="color"
                aria-label="Elegir otro color"
                className="mb-[26px] h-10 w-12 cursor-pointer rounded border border-forest-900/15 bg-transparent p-0.5"
                value={muestra}
                onChange={(e) => b.set('primary_color', e.target.value)}
              />
            </div>
          </div>

          <div data-testid="vista-previa-color" aria-label="Vista previa" className="cf-card overflow-hidden" style={{ padding: 0 }}>
            <div className="flex h-44">
              <div className="flex w-2/5 flex-col gap-2 p-3" style={{ background: muestra }}>
                <span className="h-2 w-16 rounded-sm opacity-90" style={{ background: texto }} />
                <span className="h-1.5 w-12 rounded-sm opacity-50" style={{ background: texto }} />
                <span className="h-1.5 w-14 rounded-sm opacity-50" style={{ background: texto }} />
                <span className="h-1.5 w-10 rounded-sm opacity-50" style={{ background: texto }} />
              </div>
              <div className="flex flex-1 flex-col justify-between p-4">
                <div className="space-y-2">
                  <span className="block h-2 w-24 rounded-sm bg-forest-900/70" />
                  <span className="block h-1.5 w-20 rounded-sm bg-forest-900/20" />
                  <span className="block h-1.5 w-16 rounded-sm bg-forest-900/20" />
                </div>
                <span
                  className="inline-flex h-8 w-fit items-center rounded px-3 text-[12px] font-medium"
                  style={{ background: muestra, color: texto }}
                >
                  Registrar pago
                </span>
              </div>
            </div>
            <p className="border-t border-forest-900/10 px-4 py-2 text-[12px] text-sage-600">
              Vista previa · barra lateral y botón con <span className="cf-mono">{muestra}</span>
            </p>
          </div>
        </div>
      </Seccion>
    );
  };

  return (
    <MarcoAjustes
      b={b}
      eyebrow={<>Configuración &nbsp;—&nbsp; la financiera</>}
      titulo="Apariencia"
      subtitulo="Cómo se ve la app para tu equipo."
      cargando="Cargando la apariencia…"
    >
      {contenido}
    </MarcoAjustes>
  );
}
