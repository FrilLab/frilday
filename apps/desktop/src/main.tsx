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

type BootState = { ready: boolean };

class RootErrorBoundary extends Component<
  { children: ReactNode },
  { error: string | null }
> {
  state = { error: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return {
      error: error instanceof Error ? error.message : 'Unknown render error',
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
              App failed to render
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
  const [startError, setStartError] = useState<string | null>(null);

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
          if (alive) setStartError(error instanceof Error ? error.message : String(error));
          return;
        }
      }
      const platformError = await initializePlatform();
      if (platformError) {
        useFrilDayStore.setState({ errorMsg: platformError });
      }

      try {
        await useFrilDayStore.getState().hydrate();
      } catch (error) {
        const detail =
          error instanceof Error
            ? error.stack || error.message
            : typeof error === 'string'
              ? error
              : 'Unknown initialization error';
        console.error('App bootstrap failed', error);
        useFrilDayStore.setState({
          hydrated: true,
          errorMsg: `App bootstrap failed. ${detail}`,
        });
      }

      if (alive) {
        setBoot({ ready: true });
      }
    })();

    return () => {
      alive = false;
    };
  }, [isMiniTimer]);

  if (startError) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-3 bg-[var(--surface-base)] px-6 text-center text-sm text-[var(--text-primary)]">
        <p role="alert">FrilDay could not open its data on this device.</p>
        <p className="text-xs text-[var(--text-secondary)]">{startError}</p>
        <button
          type="button"
          className="min-h-11 rounded-md border border-[var(--border-default)] px-4"
          onClick={() => window.location.reload()}>
          Try again
        </button>
      </div>
    );
  }

  if (!boot.ready) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[var(--surface-base)] text-xs text-[var(--text-muted)]">
        Loading data...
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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BootstrapApp />
  </StrictMode>,
);
