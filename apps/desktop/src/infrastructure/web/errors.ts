import { currentLocale } from '../../i18n/current';
import { translate } from '../../i18n/translate';

export type VaultErrorCode =
  | 'conflict'
  | 'cleared'
  | 'full'
  | 'unreadable'
  | 'blocked'
  | 'storage'
  | 'nothingToUndo'
  | 'undoUnreadable'
  | 'timerActive';

/** A storage failure with a message the person can act on. */
export class VaultError extends Error {
  readonly code: VaultErrorCode;

  constructor(code: VaultErrorCode, cause?: unknown) {
    super(translate(currentLocale(), `web.error.${code}`), { cause });
    this.name = 'VaultError';
    this.code = code;
  }
}

/** Another window stored first. Nothing was written. */
export class VaultConflictError extends VaultError {
  constructor() {
    super('conflict');
  }
}

/** Browser storage failures arrive as DOMExceptions with technical text. */
export function toVaultError(error: unknown): VaultError {
  if (error instanceof VaultError) return error;
  const name = (error as { name?: unknown } | null)?.name;
  return new VaultError(name === 'QuotaExceededError' ? 'full' : 'storage', error);
}
