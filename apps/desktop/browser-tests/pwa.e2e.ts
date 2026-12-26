import {
  addPlan,
  expect,
  openPage,
  saveJournalMemo,
  sharedFile,
  startTimer,
  test,
} from './fixtures.ts';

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

test('an update waits for the person and keeps a running timer', async ({ app, phone, host }) => {
  await addPlan(app, 'Work across an update');
  await startTimer(app);
  await phone.pass(12);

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
  await expect(app.getByRole('timer').first()).toHaveText(/^12:\d\d$/);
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

test('unreadable data is reported, kept and can be saved', async ({ app }) => {
  await addPlan(app, 'Before the damage');
  const stored = (state?: string) =>
    app.evaluate(
      (next) =>
        new Promise<unknown>((resolve, reject) => {
          const open = indexedDB.open('frilday');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const work = open.result.transaction('vault', 'readwrite');
            const store = work.objectStore('vault');
            if (next !== undefined) store.put(next, 'state');
            const read = store.get('state');
            work.oncomplete = () => {
              open.result.close();
              resolve(read.result);
            };
          };
        }),
      state,
    );
  await stored('{"damaged":');
  await app.reload();

  await expect(app.getByRole('alert')).toContainText('cannot read the stored data');
  await app.getByRole('button', { name: 'Try again' }).click();
  await expect(app.getByRole('alert')).toContainText('cannot read the stored data');
  expect(await sharedFile(app, 'Save a copy of the data')).toBe('{"damaged":');
  expect(await stored()).toBe('{"damaged":');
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
