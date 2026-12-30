import { Component, StrictMode, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import App from './app/App.tsx';
import { MiniTimerApp } from './app/MiniTimerApp.tsx';
import { LocaleProvider } from './i18n/provider.tsx';
import { ThemeProvider } from './app/theme/ThemeProvider.tsx';
import { initializePlatform } from './infrastructure/platform';
import { isMiniTimerSurface } from './infrastructure/tauri/desktopShell';
import { useFrilDayStore } from './app/store/useFrilDayStore';
import { WebStartError } from './features/web/WebStartError';
import { message } from './i18n/current';

type BootState = { ready: boolean };

class RootErrorBoundary extends Component<
  { children: ReactNode },
  { error: string | null }
> {
  state = { error: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return {
      error: error instanceof Error ? error.message : message('error.unknown'),
    };
  }

  componentDidCatch(error: unknown) {
    console.error('Root render failed', error);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-screen w-screen items-center justify-center bg-[var(--surface-base)] px-6 text-[var(--text-primary)]">
          <div className="w-full max-w-lg rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-5">
            <h1 className="text-sm font-semibold text-[var(--status-danger-fg)]">
              {message('error.render')}
            </h1>
            <p className="mt-2 text-xs text-[var(--text-secondary)]">
              {this.state.error}
            </p>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

function BootstrapApp() {
  const isMiniTimer = isMiniTimerSurface();
  const [boot, setBoot] = useState<BootState>({ ready: isMiniTimer });
  const [startError, setStartError] = useState<unknown>(null);

  useEffect(() => {
    if (isMiniTimer) {
      return;
    }

    let alive = true;

    void (async () => {
      // Constant in each build, so the desktop bundle contains no web client.
      if (import.meta.env.VITE_FRILDAY_TARGET === 'web') {
        try {
          const { startWebClient } = await import('./infrastructure/web/start');
          await startWebClient();
        } catch (error) {
          console.error('Web client failed to start', error);
          if (alive) setStartError(error);
          return;
        }
      }
      const platformError = await initializePlatform();
      if (platformError) {
        if (alive) setStartError(new Error(platformError));
        return;
      }

      try {
        await useFrilDayStore.getState().hydrate();
      } catch {
        // Parse diagnostics may contain private record values.
        if (alive) setStartError(new Error(message('error.loadAppData')));
        return;
      }

      if (alive) {
        setBoot({ ready: true });
      }
    })();

    return () => {
      alive = false;
    };
  }, [isMiniTimer]);

  if (import.meta.env.VITE_FRILDAY_TARGET === 'web' && startError != null) {
    return (
      <ThemeProvider>
        <WebStartError error={startError} />
      </ThemeProvider>
    );
  }

  if (startError != null) {
    return (
      <div role="alert" className="app-shell flex flex-col items-center justify-center gap-3 p-6 text-center">
        <h1 className="text-lg font-semibold">{message('error.start')}</h1>
        <p className="max-w-sm text-sm">{message('error.openStorage')}</p>
        <button className="rounded-md border px-4 py-2" onClick={() => window.location.reload()}>
          {message('web.start.retry')}
        </button>
      </div>
    );
  }

  if (!boot.ready) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[var(--surface-base)] text-xs text-[var(--text-muted)]">
        {message('common.loading')}
      </div>
    );
  }

  return (
    <RootErrorBoundary>
      <ThemeProvider>
        <LocaleProvider>
          {isMiniTimer ? <MiniTimerApp /> : <App />}
        </LocaleProvider>
      </ThemeProvider>
    </RootErrorBoundary>
  );
}

const root = document.getElementById('root')!;
// Older system WebViews may run the JavaScript but hide essential controls.
// Detect the features used by both builds without relying on a user agent.
if (!globalThis.CSS?.supports('container-type', 'inline-size') ||
    !CSS.supports('color', 'color-mix(in oklab, black, white)') ||
    !('inert' in HTMLElement.prototype)) {
  root.setAttribute('role', 'alert');
  root.textContent = message('error.webViewUpdate');
} else {
  createRoot(root).render(
    <StrictMode>
      <BootstrapApp />
    </StrictMode>,
  );
}
