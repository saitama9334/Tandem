import { useEffect, useRef, useState } from 'react';
import type { ProjectPresenceUser } from '@/types/models';
import { Avatar } from '@/components/ui';
import { cn } from '@/lib/cn';

export interface PresenceBarProps {
  users: ProjectPresenceUser[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  currentUserId: string | null;
  onRetry?: () => void;
}

const MAX_STACK = 4;

export function PresenceBar({ users, status, error, currentUserId, onRetry }: PresenceBarProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    panelRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
    };
  }, [open]);

  if (status === 'loading') {
    return <span className="ws__presence">Loading presence…</span>;
  }

  if (error) {
    return (
      <span className="ws__presence ws__presence-error">
        Presence unavailable
        {onRetry && (
          <button
            type="button"
            className="ws__presence-retry"
            onClick={() => onRetry()}
            aria-label="Retry loading presence"
          >
            Retry
          </button>
        )}
      </span>
    );
  }

  const ordered = [...users].sort((a, b) => {
    const aSelf = a.userId === currentUserId ? 1 : 0;
    const bSelf = b.userId === currentUserId ? 1 : 0;
    return aSelf - bSelf;
  });

  const others = ordered.filter((user) => user.userId !== currentUserId);
  const onlineOthers = others.filter((user) => user.status === 'online').length;
  const idleOthers = others.length - onlineOthers;

  let summary = 'No other members present';
  if (others.length > 0) {
    if (onlineOthers === others.length) {
      summary = `${others.length} other${others.length > 1 ? 's' : ''} online`;
    } else if (onlineOthers === 0) {
      summary = `${others.length} other${others.length > 1 ? 's' : ''} idle`;
    } else {
      summary = `${onlineOthers} online · ${idleOthers} idle`;
    }
  }

  const visible = ordered.slice(0, MAX_STACK);
  const extra = ordered.length - visible.length;

  return (
    <div className="presence" ref={containerRef}>
      <button
        type="button"
        className="presence__trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls="presence-panel"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="presence__stack" aria-hidden="true">
          {visible.map((user) => (
            <Avatar
              key={user.userId}
              name={user.name}
              size="sm"
              className="presence__avatar"
            />
          ))}
          {extra > 0 && <span className="presence__extra">+{extra}</span>}
        </span>
        <span className="presence__summary">{summary}</span>
        <span className="presence__status-dot" aria-hidden="true" />
      </button>

      {open && (
        <div
          id="presence-panel"
          ref={panelRef}
          className="presence__panel"
          role="dialog"
          aria-modal="false"
          aria-label="People in this project"
          tabIndex={-1}
        >
          <div className="presence__panel-head">
            <span className="presence__panel-title">In this project</span>
            <button
              type="button"
              className="presence__close"
              aria-label="Close presence details"
              onClick={() => setOpen(false)}
            >
              ×
            </button>
          </div>

          {ordered.length === 0 ? (
            <p className="presence__empty">No one is here right now.</p>
          ) : (
            <ul className="presence__list" aria-label="Present project members">
              {ordered.map((user) => {
                const isSelf = user.userId === currentUserId;
                return (
                  <li key={user.userId} className="presence__row">
                    <Avatar name={user.name} size="sm" />
                    <div className="presence__row-text">
                      <span className="presence__name">
                        {user.name}
                        {isSelf && <span className="presence__you">You</span>}
                      </span>
                      <span className="presence__meta">
                        <span
                          className={cn('presence__dot', `presence__dot--${user.status}`)}
                          aria-hidden="true"
                        />
                        {user.status.charAt(0).toUpperCase() + user.status.slice(1)}
                        {isSelf && ' · this is you'}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <p className="presence__note">
            Presence updates live. People disappear shortly after they leave.
          </p>
        </div>
      )}
    </div>
  );
}
