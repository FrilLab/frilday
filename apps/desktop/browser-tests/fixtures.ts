import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  devices,
  expect,
  test as base,
  webkit,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { Host } from './server.ts';

/**
 * FrilDay in WebKit at iPhone size, with storage on disk like a real browser.
 * This is not Safari on iOS: the iPhone checklist in docs/IPHONE.md still applies.
 */
export class Phone {
  readonly problems: string[] = [];
  /** Questions the app asked, and whether they are answered with OK. */
  readonly questions: string[] = [];
  agree = true;
  private context: BrowserContext | null = null;
  // Mid-morning, so moving the clock forward never crosses midnight.
  private now = new Date('2026-03-10T10:00:00+09:00').getTime();
  private readonly directory: string;
  private readonly origin: string;
  /** The device language and region. */
  locale = 'en-US';

  constructor(directory: string, origin: string) {
    this.directory = directory;
    this.origin = origin;
  }

  async open(): Promise<Page> {
    const context = await webkit.launchPersistentContext(this.directory, {
      ...devices['iPhone 15'],
      locale: this.locale,
      timezoneId: 'Asia/Seoul',
    });
    this.context = context;
    context.on('weberror', (error) => this.problems.push(error.error().message));
    context.on('console', (message) => {
      if (/Content.Security.Policy|Refused to/i.test(message.text())) {
        this.problems.push(message.text());
      }
    });
    context.on('dialog', (dialog) => {
      this.questions.push(dialog.message());
      void (this.agree ? dialog.accept() : dialog.dismiss());
    });
    await context.clock.install({ time: this.now });
    // The share sheet belongs to the system, so keep what it was given.
    await context.addInitScript(() => {
      navigator.canShare = () => true;
      navigator.share = async (data) => {
        sessionStorage.setItem('shared', (await data?.files?.[0]?.text()) ?? '');
      };
    });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(this.origin);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // Stored for offline use from here on.
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    return page;
  }

  async pass(minutes: number): Promise<void> {
    this.now += minutes * 60_000;
    await this.context?.clock.fastForward(minutes * 60_000);
  }

  async close(): Promise<void> {
    await this.context?.close();
    this.context = null;
  }
}

export const test = base.extend<{ host: Host; phone: Phone; app: Page }>({
  // Each test has its own host and its own origin.
  // eslint-disable-next-line no-empty-pattern
  host: async ({}, provide, testInfo) => {
    const host = new Host(4870 + testInfo.parallelIndex);
    await host.start();
    await provide(host);
    await host.stop();
  },
  phone: async ({ host }, provide) => {
    const directory = await mkdtemp(join(tmpdir(), 'frilday-browser-'));
    const phone = new Phone(directory, host.origin);
    await provide(phone);
    await phone.close();
    await rm(directory, { recursive: true, force: true });
    expect(phone.problems, 'errors in the page').toEqual([]);
  },
  app: async ({ phone }, provide) => {
    await provide(await phone.open());
  },
});

/** Taps a button that shares a file and returns what was shared. */
export async function sharedFile(page: Page, button: string): Promise<string> {
  await page.evaluate(() => sessionStorage.removeItem('shared'));
  await page.getByRole('button', { name: button, exact: true }).click();
  const shared = () => page.evaluate(() => sessionStorage.getItem('shared'));
  await expect.poll(shared).not.toBeNull();
  return (await shared()) ?? '';
}

export async function openPage(page: Page, name: string): Promise<void> {
  await page.getByRole('navigation').getByRole('button', { name }).click();
}

/** Adds a 30-minute plan for today, which opens on the dial. */
export async function addPlan(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Add plan' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Title').fill(title);
  await dialog.getByRole('button', { name: '30m' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('region', { name: title })).toBeVisible();
}

export async function startTimer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Start timer', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
}

export async function saveJournalMemo(page: Page, text: string): Promise<void> {
  await page.getByRole('tab', { name: 'Journal' }).click();
  await page.getByLabel('Quick journal memo').fill(text);
  await page.getByRole('button', { name: 'Save quick memo' }).click();
  await expect(page.getByLabel('Quick journal memo')).toHaveValue('');
}

export { expect };
