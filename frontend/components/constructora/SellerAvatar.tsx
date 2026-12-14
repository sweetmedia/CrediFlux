import { cn } from '@/lib/utils';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** Foto de perfil del vendedor; sin foto, sus iniciales. Decorativa: el nombre va al lado. */
export function SellerAvatar({ name, photo, size = 32, className }: { name: string; photo: string | null; size?: number; className?: string }) {
  const box = cn('inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-forest-900/[0.08]', className);
  return photo ? (
    <img src={photo} alt="" width={size} height={size} className={cn(box, 'object-cover')} style={{ width: size, height: size }} />
  ) : (
    <span aria-hidden="true" className={cn(box, 'font-mono font-medium text-forest-900')} style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}>
      {initials(name)}
    </span>
  );
}
