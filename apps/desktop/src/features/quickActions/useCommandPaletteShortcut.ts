import { useEffect } from 'react';
import {
  detectShortcutPlatform,
  isCommandPaletteShortcutEvent,
  type KeyboardShortcutEventLike,
  type ShortcutPlatform,
} from './shortcuts';

export type CommandPaletteShortcutDecision = 'open' | 'close' | 'ignore';

export function resolveCommandPaletteShortcutDecision(input: {
  event: KeyboardShortcutEventLike;
  platform: ShortcutPlatform;
  isOpen: boolean;
  hasOtherOpenModal: boolean;
}): CommandPaletteShortcutDecision {
  if (!isCommandPaletteShortcutEvent(input.event, input.platform)) {
    return 'ignore';
  }
  if (input.isOpen) {
    return 'close';
  }
  if (input.hasOtherOpenModal) {
    return 'ignore';
  }
  return 'open';
}

export function useCommandPaletteShortcut(props: {
  enabled: boolean;
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
  platform?: ShortcutPlatform;
}) {
  const { enabled, isOpen, onOpen, onClose, platform } = props;

  useEffect(() => {
    if (!enabled) return;

    const resolvedPlatform = platform ?? detectShortcutPlatform();

    const onKeyDown = (event: KeyboardEvent) => {
      const hasOtherOpenModal =
        !isOpen &&
        typeof document !== 'undefined' &&
        document.querySelector('[role="dialog"][aria-modal="true"]') != null;

      const decision = resolveCommandPaletteShortcutDecision({
        event,
        platform: resolvedPlatform,
        isOpen,
        hasOtherOpenModal,
      });

      if (decision === 'ignore') return;

      event.preventDefault();
      if (decision === 'close') {
        onClose();
      } else {
        onOpen();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [enabled, isOpen, onOpen, onClose, platform]);
}
