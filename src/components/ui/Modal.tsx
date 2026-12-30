import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md';
}

/** Accessible dialog built on the native <dialog> element. */
export function Modal({ open, onClose, title, description, children, footer, size = 'md' }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  function handleBackdrop(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === ref.current) onClose();
  }

  const titleId = `modal-title-${title.replace(/\s+/g, '-').toLowerCase()}`;

  return (
    <dialog
      ref={ref}
      className={`ui-modal ui-modal--${size}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={handleBackdrop}
    >
      {open && (
        <div className="ui-modal__panel">
          <header className="ui-modal__head">
            <div>
              <h2 id={titleId} className="ui-modal__title">
                {title}
              </h2>
              {description && <p className="ui-modal__desc">{description}</p>}
            </div>
            <button type="button" className="ui-icon-btn" onClick={onClose} aria-label="Close dialog">
              <X size={18} />
            </button>
          </header>
          {children && <div className="ui-modal__body">{children}</div>}
          {footer && <footer className="ui-modal__foot">{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}
