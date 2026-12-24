import { useContext, useId, useRef, useState } from 'react';
import { LocaleContext } from '../../i18n/context';
import type { LinkedCalendarState } from '../../infrastructure/tauri/calendarProvider';
import { Button, Input } from '../../shared/ui';
import {
  CalendarProviderSettings,
  type CalendarProviderActions,
} from './CalendarProviderSettings';

type CalDavActions = CalendarProviderActions<LinkedCalendarState> & {
  connect: (request?: Record<string, string>) => Promise<LinkedCalendarState>;
};

function ConnectForm(props: {
  state: LinkedCalendarState;
  busy: boolean;
  onSubmit: (request: Record<string, string>) => void;
}) {
  const { t } = useContext(LocaleContext);
  const id = useId();
  const [serverUrl, setServerUrl] = useState(props.state.serverUrl ?? '');
  const [username, setUsername] = useState(props.state.username ?? '');
  // Never in React state: it goes to the credential store, and the field is
  // emptied as soon as it is submitted.
  const passwordRef = useRef<HTMLInputElement>(null);

  return (
    <form
      className="max-w-md space-y-3 text-xs text-[var(--text-secondary)]"
      onSubmit={(event) => {
        event.preventDefault();
        const field = passwordRef.current;
        if (!field) return;
        const password = field.value;
        field.value = '';
        props.onSubmit({ serverUrl, username, password });
      }}>
      <div className="space-y-1">
        <label htmlFor={`${id}-server`} className="font-medium text-[var(--text-primary)]">
          {t('settings.caldav.serverUrl')}
        </label>
        <Input
          id={`${id}-server`}
          type="url"
          required
          pattern="https://.*"
          placeholder="https://caldav.icloud.com"
          autoComplete="off"
          value={serverUrl}
          disabled={props.busy}
          onChange={(event) => setServerUrl(event.target.value)}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor={`${id}-user`} className="font-medium text-[var(--text-primary)]">
          {t('settings.caldav.username')}
        </label>
        <Input
          id={`${id}-user`}
          required
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          disabled={props.busy}
          onChange={(event) => setUsername(event.target.value)}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor={`${id}-password`} className="font-medium text-[var(--text-primary)]">
          {t('settings.caldav.password')}
        </label>
        <Input
          id={`${id}-password`}
          ref={passwordRef}
          type="password"
          required
          autoComplete="off"
          disabled={props.busy}
          aria-describedby={`${id}-hint`}
        />
        <p id={`${id}-hint`}>{t('settings.caldav.passwordHint')}</p>
      </div>
      <Button type="submit" variant="primary" size="sm" disabled={props.busy}>
        {t(
          props.state.reauthorizationRequired
            ? 'settings.caldav.reconnect'
            : 'settings.caldav.connect',
        )}
      </Button>
    </form>
  );
}

export function CalDavSettings({ actions }: { actions: CalDavActions }) {
  return (
    <CalendarProviderSettings
      actions={actions}
      messages="settings.caldav"
      renderConnect={({ state, busy, connect }) => (
        <ConnectForm
          state={state}
          busy={busy}
          onSubmit={(request) => void connect(() => actions.connect(request))}
        />
      )}
    />
  );
}
