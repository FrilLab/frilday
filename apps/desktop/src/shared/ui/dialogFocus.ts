export const TABBABLE_SELECTOR =
  'button:not([disabled]):not([tabindex="-1"]), [href]:not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';

export function isTabbableElement(
  element: Pick<HTMLElement, 'tabIndex' | 'getAttribute' | 'hasAttribute'>,
): boolean {
  if (element.hasAttribute('disabled')) return false;
  const rawTabIndex = element.getAttribute('tabindex');
  if (rawTabIndex !== null) {
    const parsed = Number.parseInt(rawTabIndex, 10);
    if (Number.isNaN(parsed) || parsed < 0) return false;
  }
  return element.tabIndex >= 0;
}

export function getTabbableElements(
  container: Pick<ParentNode, 'querySelectorAll'>,
): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR),
  ).filter((element) => isTabbableElement(element));
}

export function restoreDialogFocus(
  previousFocus: HTMLElement | null,
  doc: Pick<Document, 'querySelector'> = document,
): void {
  if (previousFocus && previousFocus.isConnected) {
    previousFocus.focus();
    return;
  }

  const activeNav = doc.querySelector<HTMLElement>(
    '[data-nav-tab][aria-current="page"]',
  );
  if (activeNav) {
    activeNav.focus();
    return;
  }

  const mainRegion = doc.querySelector<HTMLElement>('main');
  if (mainRegion) {
    if (!mainRegion.hasAttribute('tabindex')) {
      mainRegion.setAttribute('tabindex', '-1');
    }
    mainRegion.focus();
  }
}

/** Native actions and keyboard shortcuts must not unmount an open editor. */
export function isModalOpen(): boolean {
  return typeof document !== 'undefined' &&
    document.querySelector('[role="dialog"][aria-modal="true"], .app-shell[inert]') != null;
}
