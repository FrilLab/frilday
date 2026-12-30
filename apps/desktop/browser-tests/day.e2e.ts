import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { addPlan, expect, openPage, saveJournalMemo, sharedFile, startTimer, stored, test } from './fixtures.ts';

const day = async (page: Page) => JSON.parse(await stored(page)).data;

test('reading and a journal memo work offline without inventing timer minutes', async ({ app, host }) => {
  await host.stop();
  await app.reload();
  await app.getByRole('tab', { name: 'Daily reading' }).tap();
  await app.getByRole('button', { name: 'Reading library' }).tap();
  const library = app.getByRole('dialog');
  await library.getByRole('button', { name: 'Add passage' }).tap();
  await library.getByLabel('Passage', { exact: true }).fill('My private passage');
  await library.getByRole('button', { name: 'Save', exact: true }).tap();
  await expect(library.getByText('My private passage').first()).toBeVisible();
  await library.getByRole('button', { name: 'Close', exact: true }).tap();
  const read = app.getByRole('button', { name: 'Mark as read', exact: true });
  const unread = app.getByRole('button', { name: 'Mark as unread', exact: true });
  await read.tap();
  await unread.tap();
  await read.tap();
  await expect(unread).toBeVisible();
  await saveJournalMemo(app, 'Reflect on the passage');
  await app.reload();
  await app.getByRole('tab', { name: 'Daily reading' }).tap();
  await expect(unread).toBeVisible();
  const data = await day(app);
  expect(data.readingItems).toHaveLength(1);
  expect(data.readingAcknowledgements).toHaveLength(1);
  expect(data.journalEntries).toHaveLength(1);
  expect(data.timeEntries).toHaveLength(0);
  expect(data.completions).toHaveLength(0);
});

test('offline calendar import keeps local time, deduplicates and protects recorded work', async ({ app, phone, host }) => {
  await host.stop();
  await app.reload();
  await openPage(app, 'Settings');
  const pick = (title: string) => app.locator('input[accept*=".ics"]').setInputFiles({
    name: 'work.ics',
    mimeType: 'text/calendar',
    buffer: Buffer.from([
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//FrilDay//Local QA//EN',
      'BEGIN:VEVENT', 'UID:qa-event-1', 'DTSTAMP:20260301T080000Z',
      'DTSTART:20260310T011500Z', 'DTEND:20260310T014500Z',
      'SUMMARY:[frilday] ' + title, 'END:VEVENT', 'END:VCALENDAR', '',
    ].join('\r\n')),
  });
  const preview = app.getByRole('dialog', { name: 'Import calendar file' });
  const commit = preview.getByRole('button', { name: 'Import', exact: true });
  await pick('Offline calendar');
  await expect(preview).toContainText('Offline calendar');
  // A native or keyboard navigation request must not dismiss the dialog.
  await commit.focus();
  await app.keyboard.press('Alt+Shift+t');
  await expect(preview).toBeVisible();
  await commit.tap();
  await expect(preview).toBeHidden();
  const original = await day(app);
  expect(original.plans).toHaveLength(1);
  expect(original.plans[0]).toMatchObject({
    date: '2026-03-10', baselineDurationMinutes: 30, scheduledMinute: 615,
  });
  expect(original.timeEntries).toHaveLength(0);

  await pick('Offline calendar');
  await expect(commit).toBeDisabled();
  await preview.getByRole('button', { name: 'Cancel', exact: true }).last().click();
  await openPage(app, 'Today');
  await startTimer(app);
  await phone.pass(9);
  await app.getByRole('button', { name: 'Finish', exact: true }).tap();
  await expect(app.getByRole('button', { name: 'Back to plan' })).toBeVisible();
  await openPage(app, 'Settings');
  await pick('Changed title');
  await expect(commit).toBeDisabled();
  expect((await day(app)).plans).toEqual(original.plans);
  expect((await day(app)).timeEntries[0]).toMatchObject({ planId: original.plans[0].id, minutes: 9 });
});

test('a desktop backup survives import, cancellation of the share sheet and a phone round trip', async ({ app }) => {
  const input = JSON.parse(await readFile(new URL(
    '../../../crates/frilday-contract/tests/fixtures/readable-backup-v1-open-ended.json', import.meta.url,
  ), 'utf8'));
  input.settings.locale = 'en';
  // Compare at the exporting device's instant, before the next reading day.
  await app.clock.setSystemTime(new Date(input.exportedAtMillis));
  await app.reload();
  await openPage(app, 'Settings');
  await app.locator('input[accept*="json"]').first().setInputFiles({
    name: 'desktop.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(input)),
  });
  await app.getByRole('button', { name: 'Replace my data' }).click();
  await expect(app.getByRole('dialog')).toBeHidden();
  await openPage(app, 'Settings');
  const output = JSON.parse(await sharedFile(app, 'Export'));
  for (const key of Object.keys(input.data)) {
    expect(output.data[key], key).toEqual(expect.arrayContaining(input.data[key]));
    expect(output.data[key], key).toHaveLength(input.data[key].length);
  }
  expect(output.settings).toEqual(input.settings);
  await app.evaluate(() => {
    navigator.share = async () => { throw new DOMException('Closed', 'AbortError'); };
  });
  const downloads: string[] = [];
  app.on('download', (download) => downloads.push(download.suggestedFilename()));
  await app.getByRole('button', { name: 'Export', exact: true }).tap();
  await expect(app.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
  await expect(app.getByText(/Saved to frilday-backup/)).toHaveCount(0);
  expect(downloads).toEqual([]);

  // Five days later is Monday, with one new scheduled reading.
  await app.clock.fastForward(5 * 24 * 60 * 60_000);
  const occurrences = async () => (await day(app)).reminderOccurrences;
  await expect.poll(occurrences).toHaveLength(input.data.reminderOccurrences.length + 1);
  expect(await occurrences()).toEqual(expect.arrayContaining([
    ...input.data.reminderOccurrences,
    expect.objectContaining({ date: '2026-12-28', scheduleId: 'reading:7:passage', status: 'missed' }),
  ]));
});

for (const [transition, start, expected] of [
  ['spring forward', '2026-03-08T01:50:00-05:00', 3],
  ['fall back', '2026-11-01T01:50:00-04:00', 1],
] as const) {
  test(`elapsed time follows the instant during ${transition}`, async ({ phone }) => {
    phone.timezoneId = 'America/New_York';
    const page = await phone.open();
    await page.clock.setSystemTime(new Date(start));
    await page.reload();
    await addPlan(page, 'Clock change');
    await startTimer(page);
    await phone.pass(20);
    expect(await page.evaluate(() => new Date().getHours())).toBe(expected);
    await expect(page.getByRole('timer').first()).toHaveText(/^20:\d\d$/);
    await page.getByRole('button', { name: 'Finish', exact: true }).tap();
    await expect.poll(async () => (await day(page)).timeEntries[0]?.minutes).toBe(20);
  });
}

async function recordNotifications(app: Page, permission: string) {
  await app.context().addInitScript((state) => {
    Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: state } });
    ServiceWorkerRegistration.prototype.showNotification = async (title, options) => {
      const previous = JSON.parse(localStorage.getItem('deliveries') ?? '[]');
      localStorage.setItem('deliveries', JSON.stringify([...previous, { title, body: options?.body }]));
    };
  }, permission);
}

async function schedulePrivateReminder(app: Page) {
  await app.reload();
  await app.getByRole('tab', { name: 'Reminders' }).tap();
  await app.getByRole('button', { name: 'Manage reminders' }).tap();
  const dialog = app.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Add reminder' }).tap();
  await dialog.getByLabel('Private label (optional)').fill('Private appointment details');
  await dialog.getByLabel('Local time').fill('10:02');
  await dialog.getByRole('button', { name: 'Save', exact: true }).tap();
  await expect(dialog.getByText('Private appointment details')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close', exact: true }).tap();
}

test('a due reminder survives a cold start with a different saved language', async ({ app }) => {
  await recordNotifications(app, 'granted');
  await schedulePrivateReminder(app);
  await openPage(app, 'Settings');
  await app.getByRole('combobox', { name: 'Language' }).selectOption('ko');
  await expect.poll(async () => JSON.parse(await stored(app)).settings.locale).toBe('ko');
  await app.clock.setSystemTime(new Date('2026-03-10T10:02:00+09:00'));
  await app.reload();
  await expect(app.locator('html')).toHaveAttribute('lang', 'ko');
  await expect.poll(async () => (await day(app)).reminderOccurrences[0]?.status).toBe('delivered');
  await app.reload();
  await expect(app.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await app.evaluate(() => JSON.parse(localStorage.getItem('deliveries') ?? '[]'))).toEqual([
    { title: 'FrilDay 알림', body: '예정된 알림이 있습니다.' },
  ]);
});

for (const permission of ['granted', 'denied']) {
  test(`reminder privacy, delivery and restart with permission ${permission}`, async ({ app, phone }) => {
    await recordNotifications(app, permission);
    await schedulePrivateReminder(app);
    await phone.pass(2);
    const status = permission === 'granted' ? 'delivered' : 'permissionDenied';
    await expect.poll(async () => (await day(app)).reminderOccurrences[0]?.status).toBe(status);
    await app.reload();
    await expect(app.getByRole('heading', { level: 1 })).toBeVisible();
    await phone.pass(1);
    const deliveries = await app.evaluate(() => JSON.parse(localStorage.getItem('deliveries') ?? '[]'));
    expect(deliveries).toEqual(permission === 'granted'
      ? [{ title: 'FrilDay reminder', body: 'You have a scheduled reminder.' }]
      : []);
    expect((await day(app)).reminderOccurrences).toHaveLength(1);
  });
}

test('reminder permissions refresh after returning from system settings', async ({ app }) => {
  const setPermission = (permission: string) => app.evaluate((value) => {
    Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: value } });
    window.dispatchEvent(new Event('focus'));
  }, permission);
  await setPermission('denied');
  await app.getByRole('tab', { name: 'Reminders' }).tap();
  await app.getByRole('button', { name: 'Manage reminders' }).tap();
  const dialog = app.getByRole('dialog');
  await expect(dialog).toContainText('There are no background alarms');
  await expect(dialog).toContainText('Notifications are blocked');
  await setPermission('granted');
  await expect(dialog).toContainText('Notifications are allowed');
  await setPermission('default');
  await expect(dialog.getByRole('button', { name: 'Enable notifications' })).toBeVisible();
  await expect(dialog).not.toContainText('Notifications are allowed');
});

test('a week of adjustments, overtime and archiving preserves the daily comparison', async ({ app, phone, host }) => {
  await host.stop();
  await app.setViewportSize({ width: 800, height: 600 });
  const dialog = app.getByRole('dialog');
  const click = (name: string) => app.getByRole('button', { name, exact: true }).click();
  await click('Create routine');
  await dialog.getByRole('combobox', { name: 'Title' }).fill('Practice');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog).toBeHidden();

  await openPage(app, 'Schedule');
  const dateTab = (date: string, minutes: number) =>
    app.getByRole('tab', { name: new RegExp(`2026-03-${date}, ${minutes}m`) });
  await click('Adjust plan');
  await dialog.getByRole('spinbutton').fill('20');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dateTab('10', 20)).toBeVisible();
  await dateTab('11', 30).click();
  await click('Adjust plan');
  await click('Skip plan');
  await expect(dateTab('11', 0)).toBeVisible();
  await dateTab('12', 30).click();
  await click('Adjust plan');
  await dialog.getByLabel('Move to date').fill('2026-03-14');
  await click('Move plan');
  await expect(dateTab('12', 0)).toBeVisible();
  await expect(dateTab('14', 30)).toBeVisible();

  await openPage(app, 'Today');
  await startTimer(app);
  await phone.pass(10);
  await click('Pause');
  await expect(app.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
  await phone.pass(5);
  await click('Resume');
  await expect(app.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await phone.pass(15);
  await click('Finish');
  await expect(app.getByRole('button', { name: 'Mark complete', exact: true })).toBeVisible();
  expect((await day(app)).completions).toHaveLength(0);
  await click('Mark complete');
  await click('Back to plan');
  await click('Expand timer');
  await addPlan(app, 'Read');
  await startTimer(app);
  await phone.pass(10);
  await click('Finish');
  await expect.poll(async () => (await day(app)).timeEntries.map(
    (entry: { minutes: number }) => entry.minutes,
  ).sort((a: number, b: number) => a - b)).toEqual([10, 25]);

  await app.setViewportSize({ width: 375, height: 667 });
  await app.reload();
  await openPage(app, 'Review');
  const summary = app.getByRole('region', { name: /time summary$/ });
  await click('Week');
  await expect(summary).toContainText(/Planned\s*1h 50m\s*Actual\s*35m\s*Variance\s*−1h 15m/);
  await openPage(app, 'Manage');
  await click('Archive');
  await expect(app.getByText(/Routine archived/)).toBeVisible();
  await app.reload();
  await openPage(app, 'Review');
  await click('Day');
  await expect(summary).toContainText(/Planned\s*50m\s*Actual\s*35m\s*Variance\s*−15m/);
  await expect(summary).toContainText('1 of 2 planned occurrences marked complete');
  const routine = app.getByRole('region', { name: 'By Routine' });
  await expect(routine).toContainText('Archived Routine');
  await expect(routine).toContainText(/Variance:\s*\+5m/);
});
