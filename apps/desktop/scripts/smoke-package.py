"""Exercise a packaged binary with disposable fresh and upgraded profiles."""

import argparse
import os
import platform
import signal
import sqlite3
import subprocess
import sys
import time
from contextlib import closing, suppress
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory


def verify_migration(db):
    plan = "routine-plan:8:old-task:2026-01-05"
    checks = [
        ("SELECT title, is_active, scheduled_minute FROM tasks", ("한글 기록", 1, None)),
        ("SELECT id, baseline_duration_minutes FROM plans WHERE routine_id='old-task'",
         (plan, 30)),
        ("SELECT task_id, plan_id, date FROM completions", ("old-task", plan, "2026-01-05")),
        ("SELECT plan_id FROM time_entries WHERE id='legacy-session'", (plan,)),
        ("SELECT id, task_id, date, text FROM task_daily_memos",
         ("old-note", "old-task", "2026-01-05", "기존 메모")),
        ("SELECT value FROM settings_kv WHERE key='locale'", ('"ko"',)),
    ]
    for query, expected in checks:
        if db.execute(query).fetchall() != [expected]:
            raise RuntimeError(f"Unexpected or duplicate migrated data for {query}")


def reject_duplicate(executable, env, database, owner):
    second = subprocess.run([str(executable)], env=env, timeout=25, check=False)
    if second.returncode != 0 or owner.poll() is not None:
        raise RuntimeError("Second launch did not keep the original process")
    deadline = time.monotonic() + 10
    while (database.parent / ".frilday.reopen").exists():
        if time.monotonic() >= deadline or owner.poll() is not None:
            raise RuntimeError("Original process did not handle the reopen request")
        time.sleep(0.1)
    print("Verified single profile ownership on double launch")


def drive_ui(process, *args):
    # Use the installed binary and its real accessibility tree, including on
    # Windows where a synchronous WebView2 launch can leave the mini window blank.
    if sys.platform == "win32":
        driver = ["powershell.exe", "-NoProfile", "-NonInteractive", "-File",
                  str(Path(__file__).with_name("smoke-windows-ui.ps1"))]
    elif sys.platform == "linux":
        driver = ["/usr/bin/python3", str(Path(__file__).with_name("smoke-linux-ui.py"))]
    else:
        raise RuntimeError("No accessibility driver for this OS")
    subprocess.run([*driver, str(process.pid), *args], check=True, timeout=105)


def check_controls(process, database):
    drive_ui(process)
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline and process.poll() is None:
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
            rows = db.execute(
                "SELECT id, minutes, accumulated_millis, ended_at FROM time_entries ORDER BY id"
            ).fetchall()
            if len(rows) != 2 or rows[0][:2] != ("legacy-session", 20) or rows[1][0] != "session":
                raise RuntimeError("Cross-window controls changed session identity or history")
            if rows[1][3] is not None:
                if rows[1][1] != 4 or not 240_000 <= rows[1][2] < 300_000:
                    raise RuntimeError("Unexpected duration after resuming the paused session")
                verify_migration(db)
                print("Verified Mini Timer, main window, finished session and legacy records")
                return
        time.sleep(0.2)
    raise TimeoutError("Mini Timer did not finish the original session")


def check_hidden(process, *, hide=False):
    # NSRunningApplication caches the current state until the main run loop
    # advances. A fixed delay can still return the state from before hide().
    subprocess.run(["osascript", "-l", "JavaScript", "-e", f"""
        ObjC.import('AppKit');
        const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier({process.pid});
        const tick = () => $.NSRunLoop.mainRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1));
        if ({str(hide).lower()}) {{
            for (let n = 0; !app.isFinishedLaunching && n < 30; n++) tick();
            if (!app.isHidden) app.hide;
            for (let n = 0; (!app.isHidden || app.isActive) && n < 40; n++) tick();
        }}
        if (!app.isHidden || app.isActive) throw Error('The test app is not hidden');
    """], check=True, timeout=10)


def check_background_reminders(process, database):
    # Hide only the test copy. WebKit can suspend its timers after a short
    # grace period, even when the app is still running in the menu bar.
    if int(platform.mac_ver()[0].split(".")[0]) < 14:
        return  # WebKit does not expose a background scheduling policy here.
    check_hidden(process, hide=True)
    time.sleep(13)
    # An expired claim should become missed on the next background check.
    # It can never send a real notification, including across midnight.
    with closing(sqlite3.connect(database)) as db:
        today = date.today()
        for day in (today, today + timedelta(days=1)):
            key = f"hidden-{day}"
            db.execute("""INSERT INTO reminder_schedules
                (id, target_kind, label, start_date, minute_of_day, rule_kind, days_of_week,
                 is_enabled, created_at_millis, updated_at_millis)
                VALUES (?, 'custom', 'test', ?, 0, 'once', '[]', 1, 1, 1)""",
                       (key, day.isoformat()))
            db.execute("""INSERT INTO reminder_occurrences
                (schedule_id, occurrence_date, status, updated_at_millis)
                VALUES (?, ?, 'claimed', 1)""", (key, day.isoformat()))
        db.commit()
        deadline = time.monotonic() + 70
        while process.poll() is None and time.monotonic() < deadline:
            if db.execute("""SELECT 1 FROM reminder_occurrences
                            WHERE schedule_id LIKE 'hidden-%' AND status='missed'""").fetchone():
                check_hidden(process)
                print("Verified reminder reconciliation with the app in the background")
                return
            time.sleep(0.5)
    raise TimeoutError("Background window stopped reconciling reminders")


def launch(executable, env, database, expected, entries, controls=False):
    # Extract-and-run keeps the AppImage runtime as a parent. Give each
    # launch its own process group so a child cannot keep the profile locked.
    group = sys.platform == "linux"
    process = subprocess.Popen([str(executable)], env=env, start_new_session=group)
    try:
        if expected == "damaged":
            drive_ui(process, "recovery")
            if process.poll() is not None or database.exists():
                raise RuntimeError("Failed migration exited or replaced the profile")
            return
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(f"Application exited during startup ({process.returncode})")
            time.sleep(0.5)
            if not database.exists():
                continue
            try:
                with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
                    flags = dict(db.execute("SELECT key, value FROM app_meta"))
                    # The React client writes this marker through Tauri IPC after
                    # initializing the schema and checking its old storage.
                    if flags.get("legacy_storage_migrated_v1") != "1":
                        continue
                    if flags.get("legacy_settings_migrated_v1") != "1":
                        continue
                    if not db.execute("SELECT 1 FROM settings_kv WHERE key='locale'").fetchone():
                        continue
                    if flags.get("package_smoke") != expected:
                        raise RuntimeError("Migration lost or overwrote the profile")
                    if db.execute("PRAGMA quick_check").fetchone() != ("ok",):
                        raise RuntimeError("Database integrity check failed")
                    rows = db.execute(
                        "SELECT id, minutes, paused_at, active_started_at, accumulated_millis "
                        "FROM time_entries ORDER BY id"
                    ).fetchall()
                    if rows != entries:
                        raise RuntimeError(f"Session history changed on {expected} launch: {rows!r}")
                    if expected:
                        verify_migration(db)
                    print(f"Verified {expected or 'fresh'} profile and WebView startup")
                if expected is None and sys.platform == "darwin":
                    check_background_reminders(process, database)
                if expected == "running":
                    reject_duplicate(executable, env, database, process)
                if controls:
                    check_controls(process, database)
                return
            except sqlite3.OperationalError as error:
                if "locked" not in str(error) and "no such table" not in str(error):
                    raise
        raise TimeoutError("Packaged client did not initialize its database")
    finally:
        if group:
            with suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGTERM)
        elif process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            if group:
                with suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGKILL)
            else:
                process.kill()
            process.wait()


def smoke(executable, home, controls):
    env = dict(os.environ, HOME=str(home))
    if sys.platform == "win32":
        # Known folders on Windows ignore HOME. Only use a clean hosted runner.
        if env.get("RUNNER_ENVIRONMENT") != "github-hosted":
            raise RuntimeError("Windows smoke tests need a disposable GitHub runner")
        root = Path(env["APPDATA"])
    elif sys.platform == "darwin":
        root = home / "Library/Application Support"
        env["CFFIXED_USER_HOME"] = str(home)
    else:
        root = home / ".config"
        env["XDG_CONFIG_HOME"] = str(root)
    current = root / "com.frillab.frilday"
    old = root / "app.dailycheck"
    if current.exists() or old.exists():
        raise RuntimeError("Refusing to run with an existing profile")
    database = current / "daily_check.db"
    root.mkdir(parents=True, exist_ok=True)
    # Keep a fresh profile away from migration without touching any user data.
    with TemporaryDirectory(dir=root) as staging:
        if controls:
            old.mkdir()
            source = old / "daily_check.db"
            source.write_bytes(b"damaged")
            launch(executable, env, database, "damaged", [])
            if source.read_bytes() != b"damaged":
                raise RuntimeError("Failed migration changed the original file")
            old.rename(Path(staging) / "damaged")
            print("Verified recovery controls without replacing unreadable legacy data")
        launch(executable, env, database, None, [])
        current.rename(Path(staging) / "fresh")

    old.mkdir(parents=True)
    with closing(sqlite3.connect(old / "daily_check.db")) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA wal_autocheckpoint=0")
        db.execute("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        db.execute("INSERT INTO app_meta VALUES ('package_smoke', 'legacy')")
        db.executescript("""
            CREATE TABLE settings_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            INSERT INTO settings_kv VALUES ('locale', '"ko"');
            CREATE TABLE tasks (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,
                category TEXT NOT NULL, days_of_week TEXT NOT NULL, duration_minutes INTEGER NOT NULL,
                start_ymd TEXT, auto_archive_after INTEGER, repeat_count INTEGER,
                is_active INTEGER NOT NULL, created_at TEXT NOT NULL
            );
            INSERT INTO tasks VALUES (
                'old-task', '한글 기록', '', 'weekday', '["Mon"]', 30, NULL, NULL,
                NULL, 1, '2026-01-01T00:00:00.000Z'
            );
            CREATE TABLE completions (
                task_id TEXT NOT NULL, date TEXT NOT NULL, PRIMARY KEY (task_id, date)
            );
            INSERT INTO completions VALUES ('old-task', '2026-01-05');
            CREATE TABLE task_daily_memos (
                id TEXT PRIMARY KEY, task_id TEXT NOT NULL, date TEXT NOT NULL,
                text TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (task_id, date)
            );
            INSERT INTO task_daily_memos VALUES (
                'old-note', 'old-task', '2026-01-05', '기존 메모', '2026-01-05T09:20:00.000Z'
            );
        """)
        db.execute("""CREATE TABLE time_entries (
            id TEXT PRIMARY KEY, task_id TEXT NOT NULL, date TEXT NOT NULL,
            started_at TEXT NOT NULL, ended_at TEXT, minutes INTEGER NOT NULL
        )""")
        db.execute("""INSERT INTO time_entries VALUES (
            'legacy-session', 'old-task', '2026-01-05',
            '2026-01-05T09:00:00.000Z', '2026-01-05T09:20:00.000Z', 20
        )""")
        db.commit()
        # Keep committed changes in the WAL. Copying the main file alone
        # would silently drop both the journal text and the elapsed time.
        original = list(db.iterdump())
        history = [("legacy-session", 20, None, None, 0)]
        launch(executable, env, database, "legacy", history)
    started = "2026-01-05T10:00:00.000Z"
    paused = "2026-01-05T10:04:00.000Z"
    with closing(sqlite3.connect(database)) as db:
        db.execute("""INSERT INTO plans
            (id, title, date, baseline_duration_minutes, status)
            VALUES ('one-off:open', '밤 기록', '2026-01-05', NULL, 'planned')
        """)
        db.execute("""INSERT INTO time_entries
            (id, task_id, plan_id, date, started_at, active_started_at, minutes)
            VALUES ('session', 'one-off:open', 'one-off:open', '2026-01-05', ?, ?, 0)
        """, (started, started))
        db.execute("UPDATE app_meta SET value='running' WHERE key='package_smoke'")
        db.execute("DELETE FROM app_meta WHERE key='legacy_storage_migrated_v1'")
        db.commit()
    launch(executable, env, database, "running", history + [("session", 0, None, started, 0)])

    with closing(sqlite3.connect(database)) as db:
        db.execute("""UPDATE time_entries SET active_started_at=NULL, paused_at=?,
            accumulated_millis=240000, minutes=4 WHERE id='session'""", (paused,))
        db.execute("UPDATE app_meta SET value='paused' WHERE key='package_smoke'")
        db.execute("DELETE FROM app_meta WHERE key='legacy_storage_migrated_v1'")
        db.commit()
    launch(executable, env, database, "paused",
           history + [("session", 4, paused, None, 240000)], controls=controls)
    with closing(sqlite3.connect(old / "daily_check.db")) as db:
        if list(db.iterdump()) != original:
            raise RuntimeError("Migration changed the source profile")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path)
    parser.add_argument("--controls", action="store_true")
    args = parser.parse_args()
    with TemporaryDirectory(prefix="FrilDay 검증 ") as directory:
        smoke(args.executable.absolute(), Path(directory), args.controls)
