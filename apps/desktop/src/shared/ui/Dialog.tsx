import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';
import clsx from 'clsx';
import { getTabbableElements, restoreDialogFocus } from './dialogFocus';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  closeLabel: string;
  children: ReactNode;
  footer?: ReactNode;
  variant?: 'dialog' | 'sheet';
  maxWidthClassName?: string;
  bodyClassName?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  restoreFocus?: boolean;
  /**
   * Set while the dialog holds a form. Closing it any other way than the
   * form's own buttons asks this first once something was entered.
   */
  confirmDiscard?: string;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  closeLabel,
  children,
  footer,
  variant = 'dialog',
  maxWidthClassName = 'max-w-lg',
  bodyClassName,
  initialFocusRef,
  onEscapeKeyDown,
  restoreFocus = true,
  confirmDiscard,
}: DialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const edited = useRef(false);
  const requestClose = () => {
    if (confirmDiscard && edited.current && !window.confirm(confirmDiscard)) return;
    onClose();
  };
  const onCloseRef = useRef(requestClose);
  const onEscapeKeyDownRef = useRef(onEscapeKeyDown);
  const restoreFocusRef = useRef(restoreFocus);

  useEffect(() => {
    onCloseRef.current = requestClose;
    onEscapeKeyDownRef.current = onEscapeKeyDown;
    restoreFocusRef.current = restoreFocus;
  });

  useEffect(() => {
    edited.current = false;
  }, [open, confirmDiscard]);

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const panel = panelRef.current;
    const requestedInitialFocus = initialFocusRef?.current ?? null;
    if (requestedInitialFocus) {
      requestedInitialFocus.focus();
    } else if (panel) {
      const firstFocusable = getTabbableElements(panel)[0];
      (firstFocusable ?? panel).focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (event.isComposing) return;
        onEscapeKeyDownRef.current?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab' || !panelRef.current) return;
      const focusables = getTabbableElements(panelRef.current);
      if (focusables.length === 0) {
        event.preventDefault();
        panelRef.current.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const activeElement = document.activeElement;
      const activeIndex =
        activeElement instanceof HTMLElement
          ? focusables.indexOf(activeElement)
          : -1;

      if (event.shiftKey) {
        if (activeIndex <= 0) {
          event.preventDefault();
          last.focus();
        }
      } else if (activeIndex === -1 || activeIndex === focusables.length - 1) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const previousFocus = previousFocusRef.current;
      previousFocusRef.current = null;
      if (restoreFocusRef.current) {
        restoreDialogFocus(previousFocus);
      }
    };
  }, [open, initialFocusRef]);

  if (!open) return null;

  return (
    <div
      className={clsx(
        'dialog-layer fixed inset-0 z-50 flex bg-[var(--backdrop)]',
        variant === 'sheet'
          ? 'justify-end'
          : 'items-center justify-center p-3 sm:p-4',
      )}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          requestClose();
        }
      }}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        onInput={() => {
          edited.current = true;
        }}
        className={clsx(
          'flex min-h-0 flex-col border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-xl outline-none',
          variant === 'sheet'
            ? 'h-full w-full max-w-md border-l'
            : clsx(
                'max-h-full w-full rounded-lg border',
                maxWidthClassName,
              ),
        )}>
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="truncate text-sm font-semibold text-[var(--text-primary)]">
              {title}
            </h2>
            {description && (
              <p
                id={descriptionId}
                className="mt-0.5 text-xs text-[var(--text-secondary)]">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label={closeLabel}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]">
            <X size={15} />
          </button>
        </div>

        <div
          className={clsx(
            'scroll-region min-h-0 flex-1 overflow-y-auto px-4 py-3.5',
            bodyClassName,
          )}>
          {children}
        </div>

        {footer && (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-4 py-2.5">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
