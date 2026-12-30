import { cn } from '@/lib/cn';

interface LogoProps {
  size?: 'sm' | 'md';
  showWordmark?: boolean;
  className?: string;
}

/** Brand mark: two offset tiles that suggest working side by side. */
export function Logo({ size = 'md', showWordmark = true, className }: LogoProps) {
  return (
    <span className={cn('ui-logo', `ui-logo--${size}`, className)}>
      <svg className="ui-logo__mark" viewBox="0 0 28 28" aria-hidden="true" focusable="false">
        <rect
          x="2.2"
          y="2.2"
          width="15.5"
          height="15.5"
          rx="4.8"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
        />
        <rect x="10.4" y="10.4" width="15.4" height="15.4" rx="4.8" fill="var(--accent)" />
      </svg>
      {showWordmark && <span className="ui-logo__word">Tandem</span>}
    </span>
  );
}
