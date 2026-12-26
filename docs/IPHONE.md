# FrilDay on iPhone (interim PWA)

An installable web app for iPhone until the native client (#97) ships. It uses
the desktop React UI and the same Rust rules, compiled to WebAssembly. There is
no server, account or remote push: the host only serves static files, and your
data stays in the browser on your phone.

## Build

Needs Bun, Rust with the `wasm32-unknown-unknown` target, and the
`wasm-bindgen` CLI at exactly the version in `Cargo.lock`.

```sh
rustup target add wasm32-unknown-unknown
grep -A 1 '^name = "wasm-bindgen"$' Cargo.lock   # the version to install
wasm-bindgen --version                           # the version you have
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cd apps/desktop
bun install --frozen-lockfile
bun run build         # writes the desktop bundle, which the check compares
bun run build:web     # writes apps/desktop/dist-web
bun run check:web     # both bundles are complete and separate
bun run preview:web   # open the printed localhost address
```

`build:web` checks the target and the CLI version first. If either is wrong, it
stops and prints the command to run. The preview does not apply `_headers`.

## Host

iPhone installs offline apps only from an HTTPS address, so a plain
`http://` address on the local network is not enough. `dist-web` is ready for
any static HTTPS host. Nothing is hosted yet: publishing, DNS and
`day.frillab.com` need the maintainer's authorization.

Once authorized, for example on Cloudflare Pages:

1. Run the build above and confirm that `bun run check:web` passes.
2. Upload the contents of `apps/desktop/dist-web`, including `_headers`, to the
   root of the site. No server function, variable or secret is needed.
3. Check the response headers of `/`, `/sw.js` and `/manifest.webmanifest` with
   `curl -sI`. Each needs `Cache-Control: no-cache` and the
   `Content-Security-Policy` from `_headers`. On a host that ignores `_headers`,
   set the same headers in its own configuration.
4. Turn off anything the host adds to pages, such as analytics or script
   optimization. The policy blocks foreign scripts, and a changed file fails the
   offline installation because every file is checked against its hash.
5. Open the site twice in a browser. The second time, the page comes from the
   offline copy.

On Cloudflare Pages, use
[Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/)
with the built folder, either by drag and drop in the dashboard or with:

```sh
npx wrangler login
npx wrangler pages project create <project>        # once
npx wrangler pages deploy apps/desktop/dist-web --project-name <project>
```

Then add the address under the project's custom domains. Do not add Functions or a
Worker.

Keep the address stable. Browser data belongs to the exact origin, so moving to
another address starts empty until you restore a backup there.

## Install

1. Open the address in Safari on the iPhone.
2. Tap Share, then **Add to Home Screen**.
3. Open FrilDay from the Home Screen while still online, once, so it can store
   itself for offline use.
4. In Settings → Data, tap **Protect data**.

Use only the Home Screen app after installing: it does not share data with the
Safari tab.

## Move data between Mac and iPhone

Settings → Data → **Export** on one device, send the file with AirDrop or Files,
then **Restore** on the other. Restore replaces everything on that device; it
does not merge. This is a manual transfer, not synchronization. The file is not
encrypted, so delete copies you no longer need.

If a restore was a mistake, Settings → Data offers the previous data back. On
the Mac, the previous database is kept beside the current one as
`daily_check.before-restore-<time>.db`.

## Limits

- iOS can delete browser data when storage runs low, or when you clear website
  data. Export backups regularly.
- Reminders and timer alerts appear only while FrilDay is open. Tracked time is
  calculated from saved timestamps, so it stays correct while the app is closed.
- Calendar files (`.ics`) can be imported. Google, Apple, Microsoft and CalDAV
  connections, the Mini Timer and the menu bar are desktop only.
- A new version downloads in the background and waits for you to tap **Update**.

- If the stored data cannot be read, FrilDay stops, deletes nothing and offers a
  copy of the data to save.

## Validation

### Automated

CI builds the PWA, checks both bundles, and runs the unit tests for storage,
updates, sharing and backups. Backup files exported by the web client restore
into the desktop SQLite database and export again byte for byte.

The **Browser** workflow opens the built PWA in Playwright's WebKit at iPhone
size. It runs every night, and on pull requests that change the service worker,
the web build or these tests. Start it by hand for any other branch before
merging a change to a main screen:

```sh
gh workflow run browser.yml --ref <branch>
```

The test host sends the headers from `_headers`, redirects `/index.html` to `/`
and answers a missing file with the start page, like Cloudflare Pages. It checks
that:

- a day can be planned, timed and reviewed after the host is gone, with the
  browser quit for 25 minutes while the timer runs;
- an update waits for **Update** and keeps a running timer;
- an update that is only partly published is not installed;
- unreadable data is reported, left unchanged and can be saved;
- a backup restores everything, and the restore can be undone;
- no main page scrolls sideways in English, Korean or Japanese.

Run the same checks after `build:web`:

```sh
bunx playwright install webkit   # once
bun run test:web
```

They do not replace the checks below, because Playwright's WebKit is not Safari
on iOS. Real storage limits, the Home Screen, the lock screen and the share sheet
need an iPhone.

### Real iPhone checklist

Every item is open until someone runs it on an iPhone, in Safari, from an HTTPS
address. Record the iPhone model, iOS version and FrilDay build with the result.
Export a backup first if the phone already holds FrilDay data.

**1. Install and open offline**

- [ ] In Safari, Share → Add to Home Screen. The icon has no white or black edge.
- [ ] Open it from the Home Screen once while online. There is no Safari toolbar,
      and nothing is hidden by the Dynamic Island or the home indicator.
- [ ] Turn on Airplane Mode, force-close FrilDay and open it again.

**2. Daily loop, still in Airplane Mode**

- [ ] Create a routine with 30 minutes and one with **No target duration**.
- [ ] Add a one-off plan without a target. Title suggestions can be tapped while
      the keyboard is open.
- [ ] Start, pause, resume and finish a timer for each.
- [ ] Mark a reading passage as read. Write a journal entry linked to a routine.
- [ ] Open Schedule, then Review → Overview, Routines and History. Open-ended time
      counts as actual time, with no planned time. No screen scrolls sideways.
- [ ] Repeat the main screens in dark mode, and in Korean and Japanese.

**3. Running timer**

- [ ] Start a timer and a stopwatch on another device. Lock the phone for 10
      minutes. The two still agree.
- [ ] Force-close FrilDay, wait 5 minutes, and open it. The two still agree.
- [ ] Restart the iPhone with a timer running. The two still agree.

**4. Data and storage protection**

- [ ] After the restart, all of the entries above are still there.
- [ ] Settings → Data → **Protect data** shows either protection or a clear
      refusal, and the same status after reopening.
- [ ] The limits on deletion, reminders and separate Safari data are readable.

**5. Backup, Mac to iPhone and back**

- [ ] On the Mac, export a backup that has tracked sessions, a routine without a
      target, a reading passage, a journal entry and a reminder.
- [ ] Send it with AirDrop, save it to Files, and restore it on the iPhone. The
      counts and Review totals match the Mac.
- [ ] **Bring it back** returns the earlier iPhone data. Tap it again to return to
      the Mac data.
- [ ] Track one session on the iPhone, export, and send the file to the Mac through
      the share sheet. Closing the sheet is not reported as an export.
- [ ] Restore it on the Mac. The new session is there and nothing else changed.

- [ ] Settings → Integrations → **Choose file** opens Files. Import an `.ics` file
      saved there: the times are local, and importing it again adds nothing.

**6. Update**

- [ ] With a timer running, publish a second build to the same address, then
      reopen FrilDay. It offers the update and does not apply it alone.
- [ ] Tap **Update**. FrilDay reopens on the new build, the timer still agrees with
      the stopwatch, and the data is unchanged.

**7. Hosting**

- [ ] The maintainer authorized the address, and it is served over HTTPS with the
      headers in [Host](#host).
