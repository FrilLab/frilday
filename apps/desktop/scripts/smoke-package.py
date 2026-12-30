"""Launch a packaged desktop binary twice with a disposable legacy profile."""

import os
import sqlite3
import subprocess
import sys
import time
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory


def launch(executable, env, database, expected):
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
                        "SELECT id, minutes, paused_at FROM time_entries"
                    ).fetchall()
                    if rows != [("legacy-session", 20, None)]:
                        raise RuntimeError("Session history changed across migration")
                    print(f"Verified {expected} profile and WebView startup")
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
    database = current / "daily_check.db"
    launch(executable, env, database, "legacy")
    with closing(sqlite3.connect(database)) as db:
        db.execute("UPDATE app_meta SET value='restarted' WHERE key='package_smoke'")
        db.execute("DELETE FROM app_meta WHERE key='legacy_storage_migrated_v1'")
        db.commit()
    launch(executable, env, database, "restarted")


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        smoke(Path(sys.argv[1]).absolute(), Path(directory))
