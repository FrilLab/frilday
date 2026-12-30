import { describe, expect, mock, spyOn, test } from 'bun:test';
import { createUpdater } from '../src/infrastructure/web/updater';

class FakeWorker extends EventTarget {
  state = 'installing';
  sent: unknown[] = [];
  onMessage = () => {};
  postMessage(message: unknown) {
    this.sent.push(message);
    this.onMessage();
  }
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

function setup({ controlled = true, hold = async () => () => {} } = {}) {
  const container = Object.assign(new EventTarget(), {
    controller: (controlled ? {} : null) as ServiceWorker | null,
  });
  const registration = Object.assign(new EventTarget(), {
    waiting: null as FakeWorker | null,
    installing: null as FakeWorker | null,
  });
  const reload = mock(() => {});
  const updater = createUpdater({ container, hold, reload, timeoutMs: 40 });
  updater.watch(registration as unknown as ServiceWorkerRegistration);
  const install = () => {
    const worker = new FakeWorker();
    registration.installing = worker;
    registration.dispatchEvent(new Event('updatefound'));
    registration.waiting = worker;
    worker.become('installed');
    return worker;
  };
  const switchWorker = () => {
    container.controller = {} as ServiceWorker;
    container.dispatchEvent(new Event('controllerchange'));
  };
  return { updater, reload, install, switchWorker };
}

describe('web updates', () => {
  test('the first installation is not an update', () => {
    const { updater, reload, install, switchWorker } = setup({ controlled: false });
    install();
    switchWorker();
    expect(updater.state()).toBe('none');
    expect(reload).not.toHaveBeenCalled();
  });

  test('a new version waits until the person asks', async () => {
    const { updater, reload, install, switchWorker } = setup();
    const seen: string[] = [];
    updater.subscribe(() => seen.push(updater.state()));
    const worker = install();
    expect(updater.state()).toBe('ready');
    expect(worker.sent).toEqual([]);

    worker.onMessage = switchWorker;
    await updater.apply();
    expect(worker.sent).toEqual(['activate']);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(['ready', 'applying']);
  });

  test('nothing switches before pending changes are stored', async () => {
    let stored: (release: () => void) => void = () => {};
    const { updater, reload, install, switchWorker } = setup({
      hold: () => new Promise((resolve) => (stored = resolve)),
    });
    const worker = install();
    worker.onMessage = switchWorker;
    const applying = updater.apply();
    void updater.apply(); // A second tap does nothing.
    await Promise.resolve();
    expect(worker.sent).toEqual([]);
    stored(() => {});
    await applying;
    expect(worker.sent).toEqual(['activate']);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('a stuck update gives control back and can be tried again', async () => {
    const quiet = spyOn(console, 'error').mockImplementation(() => {});
    const release = mock(() => {});
    const { updater, reload, install, switchWorker } = setup({ hold: async () => release });
    const worker = install();
    await updater.apply();
    expect(updater.state()).toBe('failed');
    expect(release).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();

    worker.onMessage = switchWorker;
    await updater.apply();
    expect(reload).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
  });

  test('a switch made in another window never reloads this one unasked', async () => {
    const { updater, reload, install, switchWorker } = setup();
    const worker = install();
    switchWorker();
    expect(updater.state()).toBe('ready');
    expect(reload).not.toHaveBeenCalled();
    await updater.apply();
    // The worker is already active, so there is nothing left to wait for.
    expect(reload).toHaveBeenCalledTimes(1);
    expect(worker.sent).toEqual([]);
  });
});

test('a timed-out refresh releases a late storage hold and never reloads afterwards', async () => {
  const { reloadWhenStored } = await import('../src/infrastructure/web/updater');
  const held = Promise.withResolvers<() => void>();
  const release = mock(() => {});
  const reload = mock(() => {});
  const refresh = reloadWhenStored({ hold: () => held.promise, reload, timeoutMs: 10 });
  await expect(refresh).rejects.toThrow('did not finish');
  held.resolve(release);
  await held.promise;
  expect(release).toHaveBeenCalledTimes(1);
  expect(reload).not.toHaveBeenCalled();
});
