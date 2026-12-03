import { cn } from '@/lib/utils';
import { formatMoneyIn } from '@/lib/constructora/money';
import type { Currency } from '@/types/constructora';

interface MoneyTextProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** Texto decimal del servidor («511.84»). */
  amount: string | number | null | undefined;
  /** Moneda del proyecto o de la venta; sin ella, RD$. */
  currency?: Currency | null;
}

/** Monto con símbolo y moneda («US$ 133,894.00») en mono tabular, sin partirse en dos líneas. */
export function MoneyText({ amount, currency, className, ...props }: MoneyTextProps) {
  return (
    <span className={cn('font-mono tabular-nums whitespace-nowrap', className)} {...props}>
      {formatMoneyIn(amount ?? '0', currency ?? 'DOP')}
    </span>
  );
}
