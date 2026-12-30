import type { Page } from '@playwright/test';
import { addPlan, expect, openPage, sharedFile, startTimer, stored, test } from './fixtures.ts';

async function openCopy(app: Page) {
  const other = await app.context().newPage();
  await other.goto(app.url());
  await expect(other.getByRole('heading', { level: 1 })).toBeVisible();
  return other;
}

async function wake(page: Page) {
  await page.bringToFront();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

const sessions = async (page: Page) => JSON.parse(await stored(page)).data.timeEntries;
const finish = (page: Page) => page.getByRole('button', { name: 'Finish', exact: true }).tap();
const chooseBackup = (page: Page, backup: string) =>
  page.locator('input[type=file]').first().setInputFiles({
    name: 'day.json', mimeType: 'application/json', buffer: Buffer.from(backup),
  });

test('midnight, sleep and a paused restart keep all time on the day of the plan', async ({ app, phone }) => {
  await phone.pass(13 * 60 + 45);
  await addPlan(app, 'Night shift');
  await startTimer(app);
  await phone.pass(5);
  await finish(app);
  await expect(app.getByRole('button', { name: 'Back to plan' })).toBeVisible();
  await app.reload();
  await startTimer(app);
  await phone.pass(12);
  await expect(app.getByRole('timer').first()).toHaveText(/^17:\d\d$/);
  await app.getByRole('button', { name: 'Pause', exact: true }).tap();
  await expect(app.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();

  await phone.close();
  await phone.pass(120);
  const next = await phone.open();
  await expect(next.getByRole('timer').first()).toHaveText(/^17:\d\d$/);
  await next.getByRole('button', { name: 'Resume', exact: true }).tap();
  await expect(next.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await phone.pass(4);
  await finish(next);
  await expect(next.getByRole('timer').first()).toHaveText(/^21:\d\d$/);
  await expect(next.getByRole('button', { name: 'Mark complete', exact: true })).toHaveCount(0);
  const entries = await sessions(next);
  expect(entries.map((entry: { date: string }) => entry.date)).toEqual(['2026-03-10', '2026-03-10']);
  expect(entries.map((entry: { minutes: number }) => entry.minutes).sort((a: number, b: number) => a - b)).toEqual([5, 16]);
});

test('a late finish in a second window cannot stop a replacement session of the same plan', async ({ app }) => {
  await addPlan(app, 'Reopened');
  await startTimer(app);
  const other = await openCopy(app);
  await finish(other);
  await expect(other.getByRole('button', { name: 'Back to plan' })).toBeVisible();
  await other.reload();
  await startTimer(other);
  const before = await sessions(other);
  expect(before).toHaveLength(2);
  await wake(app);
  await finish(app);
  await expect(app.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  expect(await sessions(app)).toEqual(before);
  await expect(app.getByText('Timer finished', { exact: true })).toHaveCount(0);
});

test('another window editing the day leaves a private draft intact until it is saved', async ({ app }) => {
  await app.getByRole('tab', { name: 'Journal' }).tap();
  const memo = app.getByLabel('Quick journal memo');
  const note = 'Keep my draft while switching windows';
  await memo.fill(note);
  const other = await openCopy(app);
  await addPlan(other, 'Elsewhere');
  await wake(app);
  const reload = app.getByRole('button', { name: 'Reload', exact: true });
  await expect(reload).toBeDisabled();
  await expect(memo).toHaveValue(note);
  await app.getByRole('button', { name: 'Save quick memo' }).tap();
  await expect(reload).toBeEnabled();
  await reload.tap();
  await expect(app.getByText('Elsewhere').first()).toBeVisible();
  await openPage(app, 'Review');
  await expect(app.getByText(note, { exact: true })).toHaveCount(1);
});

test('a stale restore preview refuses to replace changes in a second window', async ({ app }) => {
  await addPlan(app, 'Before');
  await openPage(app, 'Settings');
  const backup = await sharedFile(app, 'Export');
  await chooseBackup(app, backup);
  const confirm = app.getByRole('button', { name: 'Replace my data' });
  await expect(confirm).toBeVisible();
  const other = await openCopy(app);
  await addPlan(other, 'After preview');
  await wake(app);
  await confirm.click();
  await expect(app.getByText(/changed in another window at the same time/)).toBeVisible();
  expect(await stored(app)).toContain('After preview');
});

test('updates and restores protect a journal draft kept outside settings', async ({ app, host }) => {
  await openPage(app, 'Settings');
  const backup = await sharedFile(app, 'Export');
  await openPage(app, 'Today');
  await app.getByRole('tab', { name: 'Journal' }).tap();
  const memo = app.getByLabel('Quick journal memo');
  await memo.fill('Still writing');
  host.publishNextBuild();
  await app.evaluate(async () => (await navigator.serviceWorker.ready).update().then(() => {}));
  const update = app.getByRole('button', { name: 'Update', exact: true });
  await expect(update).toBeDisabled();
  await openPage(app, 'Settings');
  await chooseBackup(app, backup);
  await app.getByRole('button', { name: 'Replace my data' }).click();
  await expect(app.getByRole('dialog')).toBeHidden();
  await openPage(app, 'Today');
  await app.getByRole('tab', { name: 'Journal' }).tap();
  await expect(memo).toHaveValue('Still writing');
  await app.getByRole('button', { name: 'Save quick memo' }).tap();
  await expect(update).toBeEnabled();
  await update.tap();
  await expect(update).toBeHidden();
  await openPage(app, 'Review');
  await expect(app.getByText('Still writing', { exact: true })).toHaveCount(1);
});

test('a failed save at the storage limit leaves the old data and a retryable note', async ({ app }) => {
  await addPlan(app, 'Keep this plan');
  await app.getByRole('tab', { name: 'Journal' }).tap();
  const memo = app.getByLabel('Quick journal memo');
  const save = app.getByRole('button', { name: 'Save quick memo' });
  await memo.fill('Out of space');
  const before = await stored(app);
  // Simulate a synchronous exception after queuing the revision update.
  await app.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      if (this.name === 'vault' && key === 'state') {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Storage full', 'QuotaExceededError');
      }
      return put.call(this, value, key);
    };
  });
  await save.tap();
  await expect(app.getByText(/no room to store/).first()).toBeVisible();
  expect(await stored(app)).toEqual(before);
  await expect(memo).toHaveValue('Out of space');
  await save.tap();
  await expect(memo).toHaveValue('');
  await app.reload();
  await expect(app.getByText('Keep this plan').first()).toBeVisible();
  await openPage(app, 'Review');
  await expect(app.getByText('Out of space', { exact: true })).toHaveCount(1);
});

async function expectReadoutInsideDial(page: Page) {
  // Each rendered line must clear the inner revolution ring (r=89.5 of 280).
  const radius = await page.locator('[data-timer-dial]').evaluate((element) => {
    const dial = element.getBoundingClientRect();
    const range = document.createRange();
    let max = 0;
    for (const span of element.querySelectorAll('span')) {
      range.selectNodeContents(span);
      for (const line of range.getClientRects()) {
        const horizontal = Math.abs(line.left + line.width / 2 - dial.left - dial.width / 2);
        const vertical = Math.abs(line.top + line.height / 2 - dial.top - dial.height / 2);
        const corner = Math.hypot(horizontal + line.width / 2, vertical + line.height / 2);
        max = Math.max(max, corner / dial.width);
      }
    }
    return max;
  });
  expect(radius).toBeGreaterThan(0);
  expect(radius).toBeLessThan(89.5 / 280);
}

test('a compact display keeps the sections and active controls reachable after rotation', async ({ app, phone }) => {
  await app.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await app.setViewportSize({ width: 320, height: 568 });
  await app.evaluate(() => { document.documentElement.style.fontSize = '20px'; });
  await addPlan(app, 'A long session with a long title written at a larger text size');
  await startTimer(app);
  await phone.pass(230);
  await expectReadoutInsideDial(app);
  const tabs = app.getByRole('tablist');
  for (const button of await tabs.getByRole('tab').all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
    expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await expect(app.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await app.evaluate(() => {
    document.documentElement.style.fontSize = '';
    // Reserve both screen cutouts even when the host browser reports zero.
    document.querySelector<HTMLElement>('.app-shell')!.style.paddingInline = '44px';
  });
  for (const [width, height] of [[568, 320], [667, 375], [844, 390]]) {
    await app.setViewportSize({ width, height });
    for (const name of ['Pause', 'Finish']) {
      const button = app.getByRole('button', { name, exact: true });
      await expect(button).toBeInViewport({ ratio: 1 });
      const box = (await button.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 44);
    }
    await expect(app.locator('[data-timer-dial]')).toBeInViewport({ ratio: 1 });
    await expect(app.getByRole('timer').first()).toHaveText(/^3:50:\d\d$/);
    await expectReadoutInsideDial(app);
    await app.getByRole('button', { name: 'Remaining', exact: true }).tap();
    await expect(app.getByRole('timer').first()).toHaveText(/^\+3:20:\d\d$/);
    await expectReadoutInsideDial(app);
    await app.getByRole('button', { name: 'Elapsed', exact: true }).tap();
  }
  await app.getByRole('button', { name: 'Pause', exact: true }).tap();
  await expect(app.getByRole('button', { name: 'Resume', exact: true })).toBeInViewport({ ratio: 1 });
  await finish(app);
  await expect(app.getByRole('button', { name: 'Back to plan' })).toBeVisible();
});

test('three-digit overtime stays readable on a small landscape screen', async ({ app, phone }) => {
  await addPlan(app, 'Overtime');
  await startTimer(app);
  await app.getByRole('button', { name: 'Remaining', exact: true }).tap();
  await app.setViewportSize({ width: 568, height: 320 });
  await phone.pass(101 * 60);
  await expect(app.getByRole('timer').first()).toHaveText(/^\+100:30:\d\d$/);
  await expect(app.locator('[data-timer-dial]')).toContainText(/101:00:\d\d elapsed/);
  await expectReadoutInsideDial(app);
});

test('an outdated WebView shows the update path before touching the day', async ({ app }) => {
  await addPlan(app, 'Preserve on upgrade');
  const before = await stored(app);
  await app.addInitScript(() => {
    const supported = CSS.supports.bind(CSS);
    CSS.supports = (key: string, value?: string) =>
      key === 'container-type' ? false : value == null ? supported(key) : supported(key, value);
  });
  await app.reload();
  await expect(app.getByRole('alert')).toContainText('WebView2');
  await expect(app.getByRole('navigation')).toHaveCount(0);
  expect(await stored(app)).toEqual(before);
});

test('a failed initial installation warns before going offline and recovers on reopen', async ({ host, phone }) => {
  host.publishNextBuild(/^icon-maskable-512\.png$/);
  const page = await phone.open({ waitForOffline: false });
  const warning = page.getByText(/Offline setup failed/);
  await expect(warning).toBeVisible();
  await addPlan(page, 'Retained across setup');
  host.publishNextBuild();
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await expect(warning).toBeHidden();
  await host.stop();
  await page.reload();
  await expect(page.getByText('Retained across setup').first()).toBeVisible();
  await openPage(page, 'Settings');
  await expect(page.getByText(/Ready to open offline/)).toBeVisible();
});

test('a window left open when storage was cleared cannot recreate the deleted profile', async ({ app }) => {
  await addPlan(app, 'Cleared');
  await app.getByRole('tab', { name: 'Journal' }).tap();
  const memo = app.getByLabel('Quick journal memo');
  await memo.fill('Still in the editor');
  await app.evaluate(() => new Promise<void>((resolve, reject) => {
    const remove = indexedDB.deleteDatabase('frilday');
    remove.onsuccess = () => resolve();
    remove.onerror = () => reject(remove.error);
  }));
  await app.getByRole('button', { name: 'Save quick memo' }).tap();
  await expect(app.getByText(/Storage was cleared/).first()).toBeVisible();
  await expect(memo).toHaveValue('Still in the editor');
  await expect.poll(() => app.evaluate(async () =>
    (await indexedDB.databases()).some((db) => db.name === 'frilday'),
  )).toBe(false);
});

test('restricted storage and file sharing still allow a readable backup download', async ({ app }) => {
  await addPlan(app, 'Offline export');
  await app.evaluate(() => {
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      get() { throw new DOMException('Restricted', 'SecurityError'); },
    });
    navigator.canShare = () => { throw new DOMException('Restricted', 'SecurityError'); };
  });
  await openPage(app, 'Settings');
  await expect(app.getByText(/Not protected yet/)).toBeVisible();
  await expect(app.getByRole('button', { name: 'Protect data' })).toHaveCount(0);
  const download = app.waitForEvent('download');
  await app.getByRole('button', { name: 'Export', exact: true }).tap();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^frilday-backup.*\.json$/);
  const { readFile } = await import('node:fs/promises');
  const backup = JSON.parse(await readFile(await file.path(), 'utf8'));
  expect(backup.data.plans).toHaveLength(1);
  expect(backup.data.plans[0].title).toBe('Offline export');
});

async function rejectWrites(page: Page) {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    sessionStorage.setItem('full', 'true');
    IDBObjectStore.prototype.put = function(value, key) {
      if (this.name === 'vault' && key === 'state' && sessionStorage.getItem('full')) {
        throw new DOMException('Storage full', 'QuotaExceededError');
      }
      return put.call(this, value, key);
    };
  });
  return () => page.evaluate(() => sessionStorage.removeItem('full'));
}

test('create, archive and restore only report success after a durable write', async ({ app }) => {
  const retry = await rejectWrites(app);
  await app.getByRole('button', { name: 'Create routine' }).click();
  const dialog = app.getByRole('dialog');
  const title = dialog.getByRole('combobox', { name: 'Title' });
  const submit = dialog.getByRole('button', { name: 'Add', exact: true });
  await title.fill('Keep history');
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText('Failed to save routine');
  await expect(title).toHaveValue('Keep history');
  await expect(app.getByText(/Routine created/)).toHaveCount(0);
  await retry();
  await submit.click();
  await expect(dialog).toBeHidden();
  await expect(app.getByText(/Routine created/)).toBeVisible();
  await app.reload();
  await openPage(app, 'Manage');

  const archive = app.getByRole('button', { name: 'Archive', exact: true });
  const space = await rejectWrites(app);
  await archive.click();
  await expect(app.getByRole('alert')).toContainText('Failed to archive routine');
  await expect(archive).toBeVisible();
  await expect(app.getByText(/Routine archived/)).toHaveCount(0);
  await space();
  await archive.click();
  await expect(app.getByText(/Routine archived/)).toBeVisible();
  await app.reload();
  await openPage(app, 'Manage');
  await expect(archive).toHaveCount(0);
  await app.getByRole('button', { name: 'Show archived' }).click();
  const restore = app.getByRole('button', { name: 'Restore', exact: true });
  await restore.click();
  await expect(app.getByText('Routine restored')).toBeVisible();
  await app.reload();
  await openPage(app, 'Manage');
  await expect(archive).toBeVisible();
  expect(JSON.parse(await stored(app)).data.tasks).toHaveLength(1);
});

test('a failed daily memo can be retrieved after leaving Today and saved once', async ({ app }) => {
  await addPlan(app, 'Notes');
  const retry = await rejectWrites(app);
  await app.getByRole('button', { name: /Toggle memo/ }).click();
  const memo = app.getByPlaceholder('Write today-specific notes for this task');
  await memo.fill('Remember my draft');
  await openPage(app, 'Review');
  const recovery = app.getByRole('button', { name: /Unsaved memo.*2026-03-10/ });
  await expect(recovery).toBeVisible();
  await expect(app.getByText('Memo saved')).toHaveCount(0);
  expect(JSON.parse(await stored(app)).data.taskDailyMemos).toHaveLength(0);
  await openPage(app, 'Settings');
  expect(await sharedFile(app, 'Export')).not.toContain('Remember my draft');
  await retry();
  await recovery.click();
  const dialog = app.getByRole('dialog', { name: 'Unsaved memo' });
  await expect(dialog.getByRole('textbox')).toHaveValue('Remember my draft');
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(app.getByText('Memo saved')).toBeVisible();
  await app.reload();
  await expect(app.getByRole('heading', { level: 1 })).toBeVisible();
  expect(JSON.parse(await stored(app)).data.taskDailyMemos).toEqual([
    expect.objectContaining({ text: 'Remember my draft', date: '2026-03-10' }),
  ]);
});

test('a plan and its reminder survive failed saves, rescheduling and deletion together', async ({ app }) => {
  await app.getByRole('button', { name: 'Add plan' }).first().tap();
  const dialog = app.getByRole('dialog');
  const save = dialog.getByRole('button', { name: 'Save' });
  const alert = dialog.getByRole('alert');
  const title = dialog.getByLabel('Title');
  const time = dialog.getByLabel('Start time (optional)', { exact: true });
  const remind = dialog.getByLabel('Remind me at the start time');
  const data = async () => JSON.parse(await stored(app)).data;
  const before = await stored(app);
  await title.fill('Meeting');
  await time.fill('12:30');
  await remind.check();
  const recover = await rejectWrites(app);
  await save.tap();
  await expect(alert).toContainText('Failed to save plan');
  await expect(title).toHaveValue('Meeting');
  expect(await stored(app)).toBe(before);
  await recover();
  await save.tap();
  await expect(dialog).toBeHidden();
  await app.reload();
  const edit = app.getByRole('button', { name: /Edit plan.*Meeting/ });
  await edit.tap();
  await expect(remind).toBeChecked();
  const plan = (await data()).plans[0];
  const original = (await data()).reminderSchedules[0];
  expect(original).toMatchObject({
    id: 'plan-reminder:' + plan.id, targetId: plan.id, minuteOfDay: 750, isEnabled: true,
  });
  await time.fill('13:00');
  await save.tap();
  await expect(dialog).toBeHidden();
  const schedules = (await data()).reminderSchedules;
  expect(schedules).toHaveLength(1);
  expect(schedules[0]).toMatchObject({
    id: original.id, minuteOfDay: 780, isEnabled: true, createdAtMillis: original.createdAtMillis,
  });
  await edit.tap();
  const remove = dialog.getByRole('button', { name: 'Delete' });
  const freeSpace = await rejectWrites(app);
  await remove.tap();
  await expect(alert).toContainText('Failed to remove plan');
  expect((await data()).plans[0].scheduledMinute).toBe(780);
  expect((await data()).reminderSchedules[0].isEnabled).toBe(true);
  await freeSpace();
  await remove.tap();
  await expect(dialog).toBeHidden();
  await app.reload();
  await expect(app.getByRole('heading', { level: 1 })).toBeVisible();
  expect((await data()).plans).toHaveLength(0);
  expect((await data()).reminderSchedules[0].isEnabled).toBe(false);
});

test('completion and auto-archive retry once without fabricating elapsed time', async ({ app }) => {
  await app.getByRole('button', { name: 'Create routine' }).tap();
  const dialog = app.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Title' }).fill('Final rehearsal');
  await dialog.getByRole('button', { name: 'Advanced options' }).tap();
  await dialog.getByLabel('Auto-archive after completions').fill('1');
  await dialog.getByRole('button', { name: 'Add', exact: true }).tap();
  await expect(dialog).toBeHidden();
  await openPage(app, 'Today');
  const complete = app.getByRole('button', { name: 'Mark "Final rehearsal" complete' });
  const recover = await rejectWrites(app);
  await complete.tap();
  await expect(app.getByRole('alert')).toContainText('Failed to update completion');
  await expect(complete).toHaveAttribute('aria-pressed', 'false');
  await expect(app.getByText(/Archived after its last completion/)).toHaveCount(0);
  const before = JSON.parse(await stored(app)).data;
  expect(before.tasks[0].isActive).toBe(true);
  expect(before.completions).toHaveLength(0);
  expect(before.plans).toHaveLength(0);
  await recover();
  await complete.tap();
  await expect(app.getByText(/Archived after its last completion/)).toBeVisible();
  await app.reload();
  await expect(app.getByRole('heading', { level: 1 })).toBeVisible();
  const after = JSON.parse(await stored(app)).data;
  expect(after.tasks[0].isActive).toBe(false);
  expect(after.plans).toHaveLength(1);
  expect(after.completions).toEqual([
    { date: '2026-03-10', taskId: after.tasks[0].id, planId: after.plans[0].id },
  ]);
  expect(after.timeEntries).toHaveLength(0);
});

async function quickAction(page: Page, query: string) {
  const modifier = await page.evaluate(() =>
    /mac|iphone|ipad|ipod/i.test(navigator.platform + navigator.userAgent) ? 'Meta' : 'Control');
  await page.keyboard.press(modifier + '+k');
  const search = page.getByRole('combobox', { name: /Search quick actions/ });
  await expect(search).toBeFocused();
  await search.fill(query);
  await search.press('Enter');
  return modifier;
}

test('quick memo protects unsaved text through shortcut, back, dismissal and plan changes', async ({ app, phone }) => {
  await addPlan(app, 'Original plan');
  await addPlan(app, 'Other plan');
  const modifier = await quickAction(app, 'Quick memo');
  const dialog = app.getByRole('dialog');
  const editor = dialog.getByRole('textbox');
  const target = dialog.getByRole('combobox', { name: 'Plan' });
  const originalId = await target.inputValue();
  const text = 'This entry belongs to one plan';
  await editor.fill(text);
  phone.agree = false;
  for (const dismiss of [
    () => app.keyboard.press(modifier + '+k'),
    () => app.keyboard.press('Escape'),
    () => dialog.getByRole('button', { name: 'Back to actions list' }).click(),
    () => dialog.getByRole('button', { name: 'Close' }).click(),
    () => target.selectOption({ index: 1 }),
  ]) {
    const previous = phone.questions.length;
    await dismiss();
    await expect(editor).toHaveValue(text);
    await expect(target).toHaveValue(originalId);
    expect(phone.questions.length).toBe(previous + 1);
  }
  expect(JSON.parse(await stored(app)).data.taskDailyMemos).toHaveLength(0);
  await editor.press(modifier + '+Enter');
  await expect(dialog).toBeHidden();
  expect(JSON.parse(await stored(app)).data.taskDailyMemos).toEqual([
    expect.objectContaining({ taskId: originalId, date: '2026-03-10', text }),
  ]);
});

test('quick actions pause, resume and confirm finish on one session', async ({ app, phone }) => {
  await addPlan(app, 'Keyboard');
  await startTimer(app);
  await phone.pass(3);
  await quickAction(app, 'Pause');
  await expect(app.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
  await phone.pass(9);
  await quickAction(app, 'Resume');
  await expect(app.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await phone.pass(2);
  await quickAction(app, 'Finish');
  const dialog = app.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await app.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Finish session' })).toBeFocused();
  await app.keyboard.press('Enter');
  await expect(app.getByRole('button', { name: 'Back to plan' })).toBeVisible();
  expect(await sessions(app)).toEqual([expect.objectContaining({ minutes: 5 })]);
});
