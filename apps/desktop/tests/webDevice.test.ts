import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  getDeviceStorage,
  handOffFile,
  isInstalled,
  requestPersistentStorage,
} from '../src/infrastructure/web/device';

const original = {
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
};

let media: Set<string>;
let device: Record<string, unknown>;
let downloads: string[];

beforeEach(() => {
  media = new Set(['(pointer: coarse)']);
  device = {};
  downloads = [];
  const define = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  define('window', {
    matchMedia: (query: string) => ({ matches: media.has(query) }),
    setTimeout: () => 0,
  });
  define('navigator', device);
  define('document', {
    createElement: () => {
      const link = { href: '', download: '', click: () => downloads.push(link.download) };
      return link;
    },
  });
});

afterAll(() => {
  for (const [name, descriptor] of Object.entries(original)) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const failing = (name: string) => async () => {
  throw new DOMException(name, name);
};

describe('handing a file to the person', () => {
  test('uses the share sheet on a touch device', async () => {
    let shared: File | undefined;
    device.canShare = () => true;
    device.share = async (data: { files: File[] }) => {
      shared = data.files[0];
    };
    expect(await handOffFile('backup.json', '{}')).toBe(true);
    expect(shared?.name).toBe('backup.json');
    expect(await shared?.text()).toBe('{}');
    expect(downloads).toEqual([]);
  });

  test('closing the sheet is not an export and starts no download', async () => {
    device.canShare = () => true;
    for (const name of ['AbortError', 'InvalidStateError']) {
      device.share = failing(name);
      expect(await handOffFile('backup.json', '{}')).toBe(false);
    }
    expect(downloads).toEqual([]);
  });

  test('downloads when sharing is refused, unsupported or on a desktop', async () => {
    device.canShare = () => true;
    device.share = failing('NotAllowedError');
    expect(await handOffFile('refused.json', '{}')).toBe(true);
    device.canShare = () => false;
    expect(await handOffFile('unsupported.json', '{}')).toBe(true);
    media.clear();
    device.canShare = () => true;
    expect(await handOffFile('desktop.json', '{}')).toBe(true);
    expect(downloads).toEqual(['refused.json', 'unsupported.json', 'desktop.json']);
  });
});

describe('device storage', () => {
  test('knows a Home Screen app from a browser tab', () => {
    expect(isInstalled()).toBe(false);
    device.standalone = true;
    expect(isInstalled()).toBe(true);
    device.standalone = false;
    media.add('(display-mode: standalone)');
    expect(isInstalled()).toBe(true);
  });

  test('reports protection only when the browser grants it', async () => {
    let persisted = false;
    let grants = false;
    device.storage = {
      persisted: async () => persisted,
      persist: async () => (persisted = grants),
    };
    expect(await requestPersistentStorage()).toMatchObject({ persisted: false, canProtect: true });
    grants = true;
    expect(await requestPersistentStorage()).toMatchObject({ persisted: true });
  });

  test('works where storage protection does not exist or fails', async () => {
    const none = { persisted: false, installed: false, canProtect: false };
    expect(await getDeviceStorage()).toEqual(none);
    expect(await requestPersistentStorage()).toEqual(none);
    device.storage = { persisted: failing('TypeError'), persist: failing('TypeError') };
    expect(await requestPersistentStorage()).toMatchObject({ persisted: false });
  });
});
