import type { KeyboardEvent } from 'react';

export interface StatusTab {
  id: string;
  label: string;
  count?: number;
}

interface StatusTabsProps {
  tabs: StatusTab[];
  value: string;
  onChange: (id: string) => void;
  label?: string;
  /** `segmented`: selector compacto (`db-seg`), p. ej. el periodo del dashboard. */
  variant?: 'tabs' | 'segmented';
}

export function StatusTabs({ tabs, value, onChange, label = 'Estado', variant = 'tabs' }: StatusTabsProps) {
  const segmented = variant === 'segmented';
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next = (index + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    onChange(tabs[next].id);
    (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };

  return (
    <div className={segmented ? 'db-seg' : 'cf-tabs'} role="tablist" aria-label={label}>
      {tabs.map((tab, i) => {
        const selected = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={segmented ? undefined : `cf-tab${selected ? ' active' : ''}`}
            onClick={() => onChange(tab.id)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {tab.label}
            {tab.count !== undefined ? <span className="cf-tab__count">{tab.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
