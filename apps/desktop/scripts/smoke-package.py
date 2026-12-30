"""Exercise a packaged binary with disposable fresh and upgraded profiles."""

import os
import sqlite3
import subprocess
import sys
import time
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory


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


def launch(executable, env, database, expected, entries):
    process = subprocess.Popen([str(executable)], env=env)
    try:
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
                    print(f"Verified {expected or 'fresh'} profile and WebView startup")
                if expected == "running":
                    reject_duplicate(executable, env, database, process)
                return
            except sqlite3.OperationalError as error:
                if "locked" not in str(error) and "no such table" not in str(error):
                    raise
        raise TimeoutError("Packaged client did not initialize its database")
    finally:
        if process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def smoke(executable, home):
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
        launch(executable, env, database, None, [])
        current.rename(Path(staging) / "fresh")

    old.mkdir(parents=True)
    with closing(sqlite3.connect(old / "daily_check.db")) as db:
        db.execute("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        db.execute("INSERT INTO app_meta VALUES ('package_smoke', 'legacy')")
        db.execute("""CREATE TABLE time_entries (
            id TEXT PRIMARY KEY, task_id TEXT NOT NULL, date TEXT NOT NULL,
            started_at TEXT NOT NULL, ended_at TEXT, minutes INTEGER NOT NULL
        )""")
        db.execute("""INSERT INTO time_entries VALUES (
            'legacy-session', 'old-task', '2026-01-05',
            '2026-01-05T09:00:00.000Z', '2026-01-05T09:20:00.000Z', 20
        )""")
        db.commit()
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
    launch(executable, env, database, "paused", history + [("session", 4, paused, None, 240000)])
    with closing(sqlite3.connect(old / "daily_check.db")) as db:
        if db.execute("SELECT * FROM app_meta").fetchall() != [("package_smoke", "legacy")]:
            raise RuntimeError("Migration changed the source profile")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="FrilDay 검증 ") as directory:
        smoke(Path(sys.argv[1]).absolute(), Path(directory))
