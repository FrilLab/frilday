import {
  addPlan,
  expect,
  openPage,
  saveJournalMemo,
  sharedFile,
  startTimer,
  stored,
  test,
} from './fixtures.ts';

test('a slow or blocked script leaves a visible launch screen and recovery guidance', async ({ browser, host }) => {
  const page = await browser.newPage({
    javaScriptEnabled: false,
    colorScheme: 'dark',
    viewport: { width: 320, height: 568 },
  });
  try {
    const icon = page.waitForResponse((response) => response.url().includes('/assets/128x128-'));
    await page.goto(host.origin);
    const launch = page.getByRole('status');
    await expect(launch).toContainText('FrilDay');
    await expect(launch).toHaveCSS('background-color', 'rgb(17, 17, 19)');
    expect((await icon).headers()['content-type']).toBe('image/png');
    const guidance = page.getByText(/Keep the app and its stored data/);
    await expect(guidance).toBeHidden();
    await expect(guidance).toBeVisible({ timeout: 10_000 });
    await expect(guidance).toBeInViewport({ ratio: 1 });
  } finally {
    await page.close();
  }
});

test('plans, times and reviews a day without the host', async ({ app, phone, host }) => {
  await host.stop();
  await app.reload();
  await addPlan(app, 'Offline work');
  await startTimer(app);

  // Quit for 25 minutes, then opened again while still offline.
  await phone.close();
  await phone.pass(25);
  const reopened = await phone.open();
  await expect(reopened.getByRole('timer').first()).toHaveText(/^25:\d\d$/);

  await reopened.getByRole('button', { name: 'Pause', exact: true }).click();
  await phone.pass(10);
  await reopened.getByRole('button', { name: 'Resume', exact: true }).click();
  await phone.pass(5);
  await reopened.getByRole('button', { name: 'Finish', exact: true }).click();
  await saveJournalMemo(reopened, 'Written offline');

  // The 10 paused minutes are not tracked.
  await openPage(reopened, 'Review');
  await reopened.getByRole('button', { name: 'Day', exact: true }).click();
  const summary = reopened.getByRole('region', { name: /time summary$/ });
  await expect(summary).toContainText(/Planned\s*30m/);
  await expect(summary).toContainText(/Actual\s*30m/);
  await expect(reopened.getByText('Written offline')).toBeVisible();
});

test('a timer left running can be corrected', async ({ app, phone }) => {
  await addPlan(app, 'Left running');
  await startTimer(app);
  await phone.pass(180);
  await app.getByRole('button', { name: 'Finish', exact: true }).click();

  await openPage(app, 'Review');
  await app.getByRole('tab', { name: 'History', exact: true }).click();
  await app.getByRole('button', { name: 'Correct time: Left running' }).click();
  const dialog = app.getByRole('dialog', { name: 'Correct recorded time' });
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await expect(dialog).toContainText('3h');
  await expect(save).toBeDisabled();

  // Time can never be added.
  await dialog.getByLabel('Actual time (min)').fill('181');
  await expect(dialog).toContainText('Enter less than 3h.');
  await expect(save).toBeDisabled();

  await dialog.getByLabel('Actual time (min)').fill('45');
  await expect(dialog).toContainText('45m');
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(app.getByText(/^1 sessions? · 45m$/)).toBeVisible();

  await app.reload();
  await openPage(app, 'Review');
  await app.getByRole('button', { name: 'Day', exact: true }).click();
  const summary = app.getByRole('region', { name: /time summary$/ });
  await expect(summary).toContainText(/Actual\s*45m/);
});

test('a short screen shows the first plan and brings a selected plan back to the dial', async ({ app }) => {
  await app.setViewportSize({ width: 375, height: 667 });
  await addPlan(app, 'Chapter 1');
  const rows = app.locator('[data-task-row]');
  await expect(rows.first()).toBeInViewport({ ratio: 1 });
  for (let i = 2; i <= 6; i++) await addPlan(app, `Chapter ${i}`);
  const last = rows.last();
  const title = await last.getByText(/^Chapter \d+$/).innerText();
  await last.getByRole('button', { name: /^Chapter/ }).tap();
  const dial = app.getByRole('region', { name: title, exact: true });
  await expect(dial.getByRole('button', { name: 'Start timer' })).toBeInViewport({ ratio: 1 });
  await startTimer(app);
  await rows.nth(1).getByRole('button', { name: /^Chapter/ }).tap();
  await expect(app.getByRole('button', { name: 'Return to active' })).toBeInViewport();
  await app.getByRole('tab', { name: 'Journal' }).tap();
  await app.getByRole('button', { name: 'Expand timer' }).tap();
  await expect(dial.getByRole('button', { name: 'Pause' })).toBeInViewport({ ratio: 1 });

  // At the desktop app's initial window size the same UI has room for two columns.
  await app.setViewportSize({ width: 800, height: 600 });
  const [timerBox, listBox] = await Promise.all([dial.boundingBox(), rows.first().boundingBox()]);
  expect(timerBox!.x + timerBox!.width).toBeLessThanOrEqual(listBox!.x);
});

test('remaining and overtime each show elapsed time alongside the countdown', async ({ app, phone }) => {
  await addPlan(app, 'Read');
  await startTimer(app);
  await phone.pass(10);
  await app.getByRole('button', { name: 'Remaining', exact: true }).tap();
  const dial = app.getByRole('region', { name: 'Read', exact: true });
  await expect(dial.getByRole('timer')).toHaveText(/^(20:00|19:5\d)$/);
  await expect(dial).toContainText(/10:\d\d elapsed/);
  await expect(dial).not.toContainText(/\d\d:\d\d left/);
  await phone.pass(22);
  await expect(dial.getByRole('timer')).toHaveText(/^\+02:\d\d$/);
  await expect(dial).toContainText(/32:\d\d elapsed/);
  await expect(dial).not.toContainText(/\+02:\d\d over/);
  await app.getByRole('button', { name: 'Elapsed', exact: true }).tap();
  await expect(dial.getByRole('timer')).toHaveText(/^32:\d\d$/);
  await expect(dial.getByText(/\+02:\d\d over/)).toHaveCount(1);
});

test('a journal draft survives navigation without being saved or exported', async ({ app }) => {
  const journal = app.getByRole('tab', { name: 'Journal' });
  const memo = app.getByLabel('Quick journal memo');
  const text = 'A private draft';
  await journal.tap();
  await memo.fill(text);
  await openPage(app, 'Settings');
  expect(await sharedFile(app, 'Export')).not.toContain(text);
  await openPage(app, 'Today');
  await journal.tap();
  await expect(memo).toHaveValue(text);
  await app.getByRole('button', { name: 'Save quick memo' }).tap();
  await expect(memo).toHaveValue('');
  await openPage(app, 'Review');
  await expect(app.getByText(text, { exact: true })).toHaveCount(1);
});

test('a journal draft kept through midnight still belongs to its original day', async ({ app, phone }) => {
  await app.getByRole('tab', { name: 'Journal' }).tap();
  const memo = app.getByLabel('Quick journal memo');
  await memo.fill('Last night');
  await phone.pass(15 * 60);
  const journal = app.getByRole('tabpanel', { name: 'Journal' });
  await expect(journal.getByText('2026-03-10')).toBeVisible();
  await expect(memo).toHaveValue('Last night');
  await journal.getByRole('button', { name: 'Save quick memo' }).tap();
  await expect(memo).toHaveValue('');
  await journal.getByRole('button', { name: 'Journal', exact: true }).tap();
  const dialog = app.getByRole('dialog');
  await expect(dialog.getByLabel('Date', { exact: true })).toHaveValue('2026-03-10');
  await expect(dialog.getByText('Last night')).toHaveCount(1);
});

test('an open-ended session adds actual time without changing the target variance', async ({ app, phone }) => {
  await addPlan(app, 'Planned reading');
  await app.getByRole('button', { name: 'Add plan' }).first().tap();
  const dialog = app.getByRole('dialog');
  await dialog.getByLabel('Title').fill('Walk');
  await dialog.getByLabel('No target duration').check();
  await dialog.getByRole('button', { name: 'Save' }).tap();
  await app.locator('[data-task-row]').getByRole('button', { name: /^Walk/ }).tap();
  await startTimer(app);
  await phone.pass(12);
  await expect(app.getByRole('button', { name: 'Remaining', exact: true })).toHaveCount(0);
  await app.getByRole('button', { name: 'Finish', exact: true }).tap();
  await openPage(app, 'Review');
  const summary = app.getByRole('region', { name: /time summary$/ });
  await expect(summary).toContainText(/Planned\s*30m/);
  await expect(summary).toContainText(/Actual\s*12m/);
  await expect(summary).toContainText('0m targeted · 12m open-ended');
  await expect(summary).toContainText(/Variance\s*−30m/);
  const planned = await summary.getByText('Planned', { exact: true }).boundingBox();
  const actual = await summary.getByText('Actual', { exact: true }).boundingBox();
  expect(actual!.y).toBe(planned!.y);
  expect(actual!.x).toBeGreaterThan(planned!.x);
});

test('an update waits for the person and keeps a running timer', async ({ app, phone, host }) => {
  await addPlan(app, 'Work across an update');
  await startTimer(app);
  await phone.pass(12);
  const sessions = async () => JSON.parse(await stored(app)).data.timeEntries;
  const before = await sessions();
  expect(before).toHaveLength(1);
  expect(before[0].endedAt).toBeNull();
  const timer = app.getByRole('timer').first();
  await expect(timer).toHaveText(/^12:\d\d$/);

  host.publishNextBuild();
  await app.reload();
  const update = app.getByRole('button', { name: 'Update', exact: true });
  await expect(update).toBeVisible();
  const caches = () => app.evaluate(() => window.caches.keys());
  expect(await caches()).toContain('frilday-feedfacefeedface');
  expect(await caches()).toHaveLength(2);

  await update.click();
  await expect(update).toBeHidden();
  await expect.poll(caches).toEqual(['frilday-feedfacefeedface']);
  await expect(app.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  expect(await sessions()).toEqual(before);
  const now = await app.evaluate(() => Date.now());
  expect(now - Date.parse(before[0].startedAt)).toBeGreaterThanOrEqual(12 * 60_000);
  await expect(timer).toHaveText(/^12:\d\d$/);
});

test('a half-published update is not installed', async ({ app, host }) => {
  await addPlan(app, 'Work during a deployment');
  const registration = (check: 'update' | 'waiting') =>
    app.evaluate(async (name) => {
      const current = await navigator.serviceWorker.ready;
      if (name === 'waiting') return current.waiting !== null;
      const next = await current.update();
      const worker = next.installing;
      if (!worker) return 'none';
      return new Promise<string>((resolve) => {
        worker.addEventListener('statechange', () => resolve(worker.state));
      });
    }, check);

  host.publishNextBuild(/^assets\/.*\.js$/);
  expect(await registration('update')).toBe('redundant');
  expect(await registration('waiting')).toBe(false);
  await host.stop();
  await app.reload();
  await expect(app.getByRole('region', { name: 'Work during a deployment' })).toBeVisible();
});

test('starts in the device language until one is chosen', async ({ phone }) => {
  phone.locale = 'ko-KR';
  let page = await phone.open();
  await expect(page.getByRole('heading', { name: '오늘', level: 1 })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko');

  await openPage(page, '설정');
  await page.getByLabel('언어').selectOption('en');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await phone.close();
  page = await phone.open();
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('an empty day offers both ways to plan once', async ({ app }) => {
  await expect(app.getByText('Nothing is planned for today.')).toHaveCount(1);
  await expect(app.getByRole('button', { name: 'Add plan' })).toHaveCount(1);
  await app.getByRole('button', { name: 'Create routine' }).click();
  await expect(app.getByRole('dialog', { name: 'Create routine' })).toBeVisible();
  await app.keyboard.press('Escape');

  await openPage(app, 'Review');
  const summary = app.getByRole('region', { name: /time summary$/ });
  await expect(summary).toContainText('No plans in this period');
  await expect(summary).not.toContainText('No target');
});

test('a memo is saved once, and only when it changed', async ({ app, phone }) => {
  await addPlan(app, 'Write');
  const toggle = app.getByRole('button', { name: 'Toggle memo for "Write"' });
  const memo = app.getByPlaceholder('Write today-specific notes for this task');
  const saved = app.getByText('Memo saved');
  const leaveUnchanged = async () => {
    await toggle.click();
    await memo.click();
    await toggle.click();
    await expect(memo).toBeHidden();
  };
  await leaveUnchanged();
  // Counted at once: a notice would be gone after a retry.
  expect(await saved.count()).toBe(0);

  await toggle.click();
  await memo.fill('Chapter two');
  await app.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(saved).toHaveCount(1);
  await toggle.click();
  await phone.pass(1);
  await expect(saved).toHaveCount(0);

  await leaveUnchanged();
  expect(await saved.count()).toBe(0);
});

test('times and counts read the same everywhere', async ({ app, phone }) => {
  await addPlan(app, 'Long work');
  await expect(app.getByText('1 plan', { exact: true })).toBeVisible();
  await startTimer(app);
  await phone.pass(87);
  await app.getByRole('button', { name: 'Finish', exact: true }).click();
  await expect(app.locator('[data-task-row]')).toContainText('1h 27m / 30m');

  await openPage(app, 'Schedule');
  await expect(app.getByText('1 planned day · 1 plan', { exact: true })).toBeVisible();
  // One row of navigation: the month is reached through the date field.
  await expect(app.getByRole('button', { name: 'Previous month' })).toBeHidden();
  const [title, week] = await Promise.all([
    app.getByRole('heading', { name: 'Schedule' }).boundingBox(),
    app.getByRole('button', { name: 'This Week' }).boundingBox(),
  ]);
  expect(Math.abs(title!.y + title!.height / 2 - week!.y - week!.height / 2)).toBeLessThan(4);
});

test('unreadable data is reported, kept and can be saved', async ({ app }) => {
  await addPlan(app, 'Before the damage');
  await stored(app, '{"damaged":');
  await app.reload();

  await expect(app.getByRole('alert')).toContainText('cannot read the stored data');
  await app.getByRole('button', { name: 'Try again' }).click();
  await expect(app.getByRole('alert')).toContainText('cannot read the stored data');
  expect(await sharedFile(app, 'Save a copy of the data')).toBe('{"damaged":');
  expect(await stored(app)).toBe('{"damaged":');
});

test('typed text is not lost by a tap beside the form', async ({ app, phone }) => {
  const dialog = app.getByRole('dialog', { name: 'Add plan' });
  const title = dialog.getByLabel('Title');
  const open = () => app.getByRole('button', { name: 'Add plan' }).first().click();
  const tapBeside = () => app.mouse.click(5, 5);
  await open();
  await tapBeside();
  await expect(dialog).toBeHidden();
  expect(phone.questions).toEqual([]);

  await open();
  await title.fill('Half a thought');
  phone.agree = false;
  await tapBeside();
  await app.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(title).toHaveValue('Half a thought');
  expect(phone.questions).toEqual(Array(3).fill('Discard what you entered?'));

  phone.agree = true;
  await tapBeside();
  await expect(dialog).toBeHidden();
});

test('forms show their fields and buttons on a phone', async ({ app }) => {
  await addPlan(app, 'Read');
  await app.getByRole('button', { name: 'Add plan' }).first().click();
  const suggestions = app.getByRole('listbox', { name: 'Activity suggestions' });
  await expect(app.getByLabel('Title')).toBeFocused();
  // Counted at once: the list must not cover the date and time first.
  expect(await suggestions.count()).toBe(0);
  await app.getByLabel('Title').pressSequentially('R');
  await expect(suggestions).toBeVisible();
  await app.getByLabel('Title').fill('');
  await app.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await openPage(app, 'Manage');
  await app.getByRole('button', { name: 'Create routine' }).click();
  const add = app.getByRole('dialog').getByRole('button', { name: 'Add', exact: true });
  await expect(add).toBeInViewport({ ratio: 1 });
});

test('a repeating reminder is not ended by one tap and can return', async ({ app, phone }) => {
  await app.getByRole('tab', { name: 'Reminders' }).click();
  await app.getByRole('button', { name: 'Manage reminders' }).click();
  const dialog = app.getByRole('dialog', { name: 'Manage reminders' });
  await dialog.getByRole('button', { name: 'Add reminder' }).click();
  await dialog.getByLabel('Private label (optional)').fill('Stretch');
  await dialog.getByLabel('Local time').fill('18:00');
  await dialog.getByLabel('Repeat').selectOption('daily');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Stretch')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();

  const today = app.getByRole('tabpanel', { name: 'Reminders' });
  phone.agree = false;
  await today.getByRole('button', { name: 'Cancel reminder' }).click();
  await expect.poll(() => phone.questions).toEqual(['"Stretch" repeats. Turn it off for every day?']);
  await expect(today.getByText('Scheduled', { exact: true })).toBeVisible();

  phone.agree = true;
  await today.getByRole('button', { name: 'Cancel reminder' }).click();
  await today.getByRole('button', { name: 'Manage reminders' }).click();
  await expect(dialog.getByText('Off', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Turn on' }).click();
  await expect(dialog.getByRole('button', { name: 'Turn off' })).toBeVisible();
});

test('a backup restores everything and the restore can be undone', async ({ app }) => {
  await addPlan(app, 'In the backup');
  await saveJournalMemo(app, 'Also in the backup');
  await openPage(app, 'Settings');
  const backup = await sharedFile(app, 'Export');

  await openPage(app, 'Today');
  await addPlan(app, 'After the backup');
  await openPage(app, 'Settings');
  await app.locator('input[type=file]').first().setInputFiles({
    name: 'frilday-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(backup),
  });
  await app.getByRole('button', { name: 'Replace my data' }).click();
  await expect(app.getByRole('dialog')).toBeHidden();

  await openPage(app, 'Today');
  await expect(app.getByText('In the backup').first()).toBeVisible();
  await expect(app.getByText('After the backup')).toHaveCount(0);

  await openPage(app, 'Settings');
  await app.getByRole('button', { name: 'Bring it back' }).click();
  await openPage(app, 'Today');
  await expect(app.getByText('After the backup').first()).toBeVisible();
});

for (const language of ['en', 'ko', 'ja']) {
  test(`no page scrolls sideways in ${language}`, async ({ app }) => {
    await addPlan(app, 'A fairly long plan title that has to fit on a narrow phone screen');
    await startTimer(app);
    await openPage(app, 'Settings');
    await app.getByRole('combobox', { name: 'Language' }).selectOption(language);
    const pages = app.getByRole('navigation').getByRole('button');
    await expect(pages).toHaveCount(5);
    for (const page of await pages.all()) {
      await page.click();
      await expect(page).toHaveAttribute('aria-current', 'page');
      const wide = await app.evaluate(() =>
        [...document.querySelectorAll('html, body, main, main *')]
          .filter((element) => element.scrollWidth > element.clientWidth + 1)
          .filter(
            (element) =>
              element.matches('html, body, main') ||
              /auto|scroll/.test(getComputedStyle(element).overflowX),
          )
          .map((element) => element.outerHTML.slice(0, 120)),
      );
      expect(wide, (await page.getAttribute('aria-label')) ?? '').toEqual([]);
    }
  });
}
