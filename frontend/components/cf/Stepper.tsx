import { Fragment } from 'react';

interface StepperProps {
  steps: string[];
  /** Índice (base 0) del paso actual. */
  current: number;
  onStep?: (index: number) => void;
  label?: string;
}

/** Los pasos completados son botones; el actual y los futuros no se pueden pulsar. */
export function Stepper({ steps, current, onStep, label = 'Pasos' }: StepperProps) {
  return (
    <nav aria-label={label}>
      <ol className="cf-steps" style={{ listStyle: 'none', margin: 0, padding: 0, overflowX: 'auto' }}>
        {steps.map((name, i) => {
          const done = i < current;
          const active = i === current;
          const cls = `cf-step${active ? ' active' : ''}${done ? ' completed' : ''}${!done && !active ? ' disabled' : ''}`;
          const inner = (
            <>
              <span className="cf-step__dot">{done ? '✓' : i + 1}</span>
              <span className="cf-step__label">{name}</span>
            </>
          );
          return (
            <Fragment key={`${i}-${name}`}>
              <li style={{ display: 'contents' }}>
                {done ? (
                  <button type="button" className={cls} onClick={() => onStep?.(i)}>
                    {inner}
                  </button>
                ) : (
                  <span className={cls} style={{ cursor: 'default' }} aria-current={active ? 'step' : undefined}>{inner}</span>
                )}
              </li>
              {i < steps.length - 1 ? <span aria-hidden="true" className={`cf-step__line${done ? ' completed' : ''}`} /> : null}
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
