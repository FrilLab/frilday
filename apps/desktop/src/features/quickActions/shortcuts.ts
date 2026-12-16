export type ShortcutPlatform = 'macos' | 'other';

export type ShortcutId =
  | 'command-palette'
  | 'timer-start'
  | 'timer-pause'
  | 'timer-finish'
  | 'timer-today'
  | 'global-quick-actions';

export interface ShortcutModifiers {
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

export interface ShortcutBinding {
  key: string;
  code?: string;
  modifiers: ShortcutModifiers;
}

export interface ShortcutDefinition extends ShortcutBinding {
  id: ShortcutId;
  labelKey: string;
  scope: 'in-app' | 'global';
}

export interface ShortcutConflict {
  signature: string;
  ids: ShortcutId[];
}

export type ShortcutValidationError =
  | 'empty'
  | 'missing-modifier'
  | 'missing-key'
  | 'invalid-key'
  | 'conflict';

export type ShortcutValidationResult =
  | { ok: true; binding: ShortcutBinding; signature: string }
  | {
      ok: false;
      reason: ShortcutValidationError;
      conflictWith?: ShortcutId;
    };

export type KeyboardShortcutEventLike = Pick<
  KeyboardEvent,
  'key' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'defaultPrevented'
> & {
  code?: string;
  isComposing?: boolean;
  keyCode?: number;
};

const VALID_SINGLE_KEYS = /^[a-z0-9]$/;
const VALID_NAMED_KEYS = new Set([
  'space',
  'enter',
  'tab',
  'escape',
  'backspace',
  'delete',
  'up',
  'down',
  'left',
  'right',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
  'f9',
  'f10',
  'f11',
  'f12',
]);

export const DEFAULT_GLOBAL_QUICK_ACTIONS_SHORTCUT =
  'CommandOrControl+Shift+Space';

export function detectShortcutPlatform(
  navigatorLike?: { platform?: string; userAgent?: string } | null,
): ShortcutPlatform {
  const nav =
    navigatorLike === undefined
      ? typeof navigator !== 'undefined'
        ? navigator
        : null
      : navigatorLike;
  if (!nav) return 'other';
  const source = `${nav.platform ?? ''} ${nav.userAgent ?? ''}`;
  return /mac|iphone|ipad|ipod/i.test(source) ? 'macos' : 'other';
}

export function getBuiltInShortcuts(
  platform: ShortcutPlatform,
): ShortcutDefinition[] {
  return [
    {
      id: 'command-palette',
      labelKey: 'keyboard.commandPalette',
      scope: 'in-app',
      key: 'k',
      code: 'KeyK',
      modifiers: {
        ctrl: platform !== 'macos',
        meta: platform === 'macos',
        alt: false,
        shift: false,
      },
    },
    {
      id: 'timer-start',
      labelKey: 'keyboard.start',
      scope: 'in-app',
      key: 's',
      code: 'KeyS',
      modifiers: { ctrl: false, meta: false, alt: true, shift: true },
    },
    {
      id: 'timer-pause',
      labelKey: 'keyboard.pause',
      scope: 'in-app',
      key: 'p',
      code: 'KeyP',
      modifiers: { ctrl: false, meta: false, alt: true, shift: true },
    },
    {
      id: 'timer-finish',
      labelKey: 'keyboard.finish',
      scope: 'in-app',
      key: 'f',
      code: 'KeyF',
      modifiers: { ctrl: false, meta: false, alt: true, shift: true },
    },
    {
      id: 'timer-today',
      labelKey: 'keyboard.today',
      scope: 'in-app',
      key: 't',
      code: 'KeyT',
      modifiers: { ctrl: false, meta: false, alt: true, shift: true },
    },
  ];
}

export function normalizeShortcutSignature(binding: ShortcutBinding): string {
  const parts: string[] = [];
  if (binding.modifiers.ctrl) parts.push('ctrl');
  if (binding.modifiers.meta) parts.push('meta');
  if (binding.modifiers.alt) parts.push('alt');
  if (binding.modifiers.shift) parts.push('shift');
  parts.push(binding.key.trim().toLowerCase());
  return parts.join('+');
}

export function detectShortcutConflicts(
  definitions: readonly ShortcutDefinition[],
): ShortcutConflict[] {
  const bySignature = new Map<string, ShortcutId[]>();
  for (const def of definitions) {
    const signature = normalizeShortcutSignature(def);
    const list = bySignature.get(signature);
    if (list) {
      list.push(def.id);
    } else {
      bySignature.set(signature, [def.id]);
    }
  }

  const conflicts: ShortcutConflict[] = [];
  for (const [signature, ids] of bySignature.entries()) {
    if (ids.length > 1) {
      conflicts.push({ signature, ids });
    }
  }
  return conflicts;
}

export function parseShortcutString(
  raw: string,
  platform: ShortcutPlatform,
): ShortcutValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: 'empty' };
  }

  const tokens = trimmed
    .split('+')
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);

  if (tokens.length === 0) {
    return { ok: false, reason: 'empty' };
  }

  const modifiers: ShortcutModifiers = {
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
  };
  let keyToken: string | null = null;

  for (const token of tokens) {
    if (token === 'cmdorctrl' || token === 'commandorcontrol' || token === 'mod') {
      if (platform === 'macos') {
        modifiers.meta = true;
      } else {
        modifiers.ctrl = true;
      }
      continue;
    }
    if (token === 'ctrl' || token === 'control') {
      modifiers.ctrl = true;
      continue;
    }
    if (token === 'cmd' || token === 'command' || token === 'meta' || token === 'super') {
      modifiers.meta = true;
      continue;
    }
    if (token === 'alt' || token === 'option' || token === 'opt') {
      modifiers.alt = true;
      continue;
    }
    if (token === 'shift') {
      modifiers.shift = true;
      continue;
    }

    if (keyToken != null) {
      return { ok: false, reason: 'invalid-key' };
    }
    keyToken = token;
  }

  if (!keyToken) {
    return { ok: false, reason: 'missing-key' };
  }

  if (!VALID_SINGLE_KEYS.test(keyToken) && !VALID_NAMED_KEYS.has(keyToken)) {
    return { ok: false, reason: 'invalid-key' };
  }

  // Require at least one non-Shift modifier so normal typing is never captured.
  if (!modifiers.ctrl && !modifiers.meta && !modifiers.alt) {
    return { ok: false, reason: 'missing-modifier' };
  }

  const binding: ShortcutBinding = {
    key: keyToken,
    code:
      /^[a-z]$/.test(keyToken) ? `Key${keyToken.toUpperCase()}` : undefined,
    modifiers,
  };

  return {
    ok: true,
    binding,
    signature: normalizeShortcutSignature(binding),
  };
}

export function shortcutStringFromKeyboardEvent(
  event: KeyboardShortcutEventLike,
): string | null {
  const keyMap: Record<string, string> = {
    ' ': 'Space',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
  };
  const code = event.code ?? '';
  const physicalKey = /^Key[A-Z]$/.test(code)
    ? code.slice(3)
    : /^Digit[0-9]$/.test(code)
      ? code.slice(5)
      : /^F(?:[1-9]|1[0-2])$/.test(code)
        ? code
        : null;
  const rawKey =
    physicalKey ??
    keyMap[event.key] ??
    (code === 'Space' ? 'Space' : event.key);
  const key = rawKey.toLowerCase();
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.metaKey) parts.push('Cmd');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (!key || parts.length === 0) return null;
  parts.push(key);

  const candidate = parts.join('+');
  return parseShortcutString(candidate, 'other').ok ? candidate : null;
}

export function validateShortcutCandidate(
  raw: string,
  existingDefinitions: readonly ShortcutDefinition[],
  platform: ShortcutPlatform,
  excludeId?: ShortcutId,
): ShortcutValidationResult {
  const parsed = parseShortcutString(raw, platform);
  if (!parsed.ok) return parsed;

  const conflict = existingDefinitions.find(
    (def) =>
      def.id !== excludeId &&
      normalizeShortcutSignature(def) === parsed.signature,
  );
  if (conflict) {
    return {
      ok: false,
      reason: 'conflict',
      conflictWith: conflict.id,
    };
  }

  return parsed;
}

export function formatShortcutLabel(
  binding: ShortcutBinding,
  platform: ShortcutPlatform,
): string {
  const keyLabel =
    binding.key.length === 1
      ? binding.key.toUpperCase()
      : binding.key.charAt(0).toUpperCase() + binding.key.slice(1);

  if (
    platform === 'macos' &&
    binding.modifiers.meta &&
    !binding.modifiers.ctrl &&
    !binding.modifiers.alt &&
    !binding.modifiers.shift
  ) {
    return `⌘${keyLabel}`;
  }

  const parts: string[] = [];
  if (binding.modifiers.ctrl) parts.push('Ctrl');
  if (binding.modifiers.meta) parts.push(platform === 'macos' ? 'Cmd' : 'Meta');
  if (binding.modifiers.alt) parts.push('Alt');
  if (binding.modifiers.shift) parts.push('Shift');
  parts.push(keyLabel);
  return parts.join(' + ');
}

export function formatShortcutAriaLabel(
  binding: ShortcutBinding,
  platform: ShortcutPlatform,
): string {
  const keyLabel =
    binding.key.length === 1
      ? binding.key.toUpperCase()
      : binding.key.charAt(0).toUpperCase() + binding.key.slice(1);
  const parts: string[] = [];
  if (binding.modifiers.ctrl) parts.push('Control');
  if (binding.modifiers.meta) parts.push(platform === 'macos' ? 'Command' : 'Meta');
  if (binding.modifiers.alt) parts.push(platform === 'macos' ? 'Option' : 'Alt');
  if (binding.modifiers.shift) parts.push('Shift');
  parts.push(keyLabel);
  return parts.join(' + ');
}

export function getCommandPaletteShortcutLabel(
  platform: ShortcutPlatform,
): string {
  return platform === 'macos' ? '⌘K' : 'Ctrl+K';
}

export function isImeComposingEvent(event: {
  isComposing?: boolean;
  key?: string;
  keyCode?: number;
}): boolean {
  return Boolean(
    event.isComposing || event.key === 'Process' || event.keyCode === 229,
  );
}

export function isCommandPaletteShortcutEvent(
  event: KeyboardShortcutEventLike,
  platform: ShortcutPlatform,
): boolean {
  if (event.defaultPrevented || isImeComposingEvent(event)) {
    return false;
  }

  const expectedPrimary =
    platform === 'macos'
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey;

  if (!expectedPrimary || event.altKey || event.shiftKey) {
    return false;
  }

  return event.key.toLowerCase() === 'k' || event.code === 'KeyK';
}

export function isSubmitShortcutEvent(
  event: KeyboardShortcutEventLike,
  platform: ShortcutPlatform,
): boolean {
  if (event.defaultPrevented || isImeComposingEvent(event)) {
    return false;
  }

  const expectedPrimary =
    platform === 'macos'
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey;

  return (
    expectedPrimary &&
    !event.altKey &&
    !event.shiftKey &&
    event.key === 'Enter'
  );
}
