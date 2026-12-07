import { useState } from 'react';
import { FieldRow } from '@/components/constructora/FieldRow';
import { parseLines } from '@/lib/constructora/settings';

interface ListEditorProps {
  id: string;
  label: string;
  value: string[];
  onChange: (value: string[]) => void;
  hint?: string;
  error?: string;
  placeholder?: string;
  rows?: number;
  /** Tecla para `inputMode` (teléfonos, correos). */
  inputMode?: 'text' | 'email' | 'tel' | 'url';
}

/**
 * Lista de textos, uno por línea. El texto se guarda tal cual lo escribe la persona (las líneas en
 * blanco no estorban mientras escribe); `onChange` recibe la lista ya limpia. Si la lista cambia desde
 * fuera (el servidor la normalizó, se agregó un elemento) el texto se reescribe.
 */
export function ListEditor({ id, label, value, onChange, hint, error, placeholder, rows = 4, inputMode }: ListEditorProps) {
  const [text, setText] = useState(() => value.join('\n'));
  const [seen, setSeen] = useState(value);
  // Si la lista cambió desde fuera y ya no coincide con lo escrito, se reescribe (sin efecto: se ajusta al renderizar).
  if (seen !== value) {
    setSeen(value);
    if (JSON.stringify(parseLines(text)) !== JSON.stringify(value)) setText(value.join('\n'));
  }

  return (
    <FieldRow id={id} label={label} hint={hint} error={error}>
      {(p) => (
        <textarea
          {...p}
          rows={rows}
          inputMode={inputMode}
          placeholder={placeholder}
          spellCheck={false}
          className="cf-input cf-input--mono"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            onChange(parseLines(e.target.value));
          }}
        />
      )}
    </FieldRow>
  );
}
