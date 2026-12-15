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
