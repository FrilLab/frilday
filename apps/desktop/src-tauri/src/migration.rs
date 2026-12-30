use std::{
    fs,
    path::{Path, PathBuf},
};

use sqlx::{sqlite::SqliteConnectOptions, Connection, SqliteConnection};
use tauri::Manager;

// This filename is persisted user data; changing it requires a migration.
const DB_FILE_NAME: &str = "daily_check.db";
// Keep all prior identifiers so changing the product identifier does not
// strand an existing local database.
const LEGACY_IDENTIFIERS: [&str; 3] = ["app.dailycheck", "com.mars112.dailycheck", "dailycheck"];

fn find_legacy_database(config_root: &Path) -> std::io::Result<Option<PathBuf>> {
    for identifier in LEGACY_IDENTIFIERS {
        let path = config_root.join(identifier).join(DB_FILE_NAME);
        if path.try_exists()? {
            return Ok(Some(path));
        }
    }
    Ok(None)
}

// SQLite includes committed WAL pages in a snapshot. A plain file copy can
// silently lose them. Publish only a complete, checked, private database.
pub(crate) async fn snapshot(
    source: &mut SqliteConnection,
    destination: &Path,
) -> Result<(), Box<dyn std::error::Error>> {
    let directory = destination.parent().ok_or("Invalid snapshot destination")?;
    let temp = tempfile::NamedTempFile::new_in(directory)?;
    let path = temp.path().to_str().ok_or("Unsupported snapshot path")?;
    sqlx::query("VACUUM INTO ?")
        .bind(path)
        .execute(source)
        .await?;
    let options = SqliteConnectOptions::new().filename(path).read_only(true);
    let mut check = SqliteConnection::connect_with(&options).await?;
    let valid: String = sqlx::query_scalar("PRAGMA quick_check")
        .fetch_one(&mut check)
        .await?;
    check.close().await?;
    if valid != "ok" {
        return Err("SQLite failed to verify the snapshot".into());
    }
    temp.as_file().sync_all()?;
    temp.persist_noclobber(destination)?;
    Ok(())
}

pub fn migrate_legacy_app_config_dir(
    app: &tauri::AppHandle,
) -> Result<(), Box<dyn std::error::Error>> {
    let directory = app.path().app_config_dir()?;
    tauri::async_runtime::block_on(migrate(&directory))
}

async fn migrate(directory: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let destination = directory.join(DB_FILE_NAME);
    if destination.try_exists()? {
        return Ok(());
    }
    let root = directory
        .parent()
        .ok_or("Missing application config directory")?;
    let Some(source) = find_legacy_database(root)? else {
        return Ok(());
    };
    fs::create_dir_all(directory)?;
    let options = SqliteConnectOptions::new().filename(source).read_only(true);
    let mut db = SqliteConnection::connect_with(&options).await?;
    snapshot(&mut db, &destination).await?;
    db.close().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn finds_legacy_database_in_the_config_root() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock should be after Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "frilday-migration-test-{}-{nonce}",
            std::process::id()
        ));
        let legacy_db_path = root.join("app.dailycheck").join(DB_FILE_NAME);

        fs::create_dir_all(legacy_db_path.parent().expect("database has a parent"))
            .expect("legacy config directory should be created");
        fs::write(&legacy_db_path, b"legacy database").expect("legacy database should be created");

        assert_eq!(find_legacy_database(&root).unwrap(), Some(legacy_db_path));

        fs::remove_dir_all(root).expect("temporary migration directory should be removed");
    }

    #[test]
    fn migration_includes_wal_and_never_replaces_current_data() {
        tauri::async_runtime::block_on(async {
            let root = tempfile::tempdir().unwrap();
            let old = root.path().join(LEGACY_IDENTIFIERS[0]);
            let new = root.path().join("com.frillab.frilday");
            fs::create_dir(&old).unwrap();
            let options = SqliteConnectOptions::new()
                .filename(old.join(DB_FILE_NAME))
                .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
                .create_if_missing(true);
            let mut writer = SqliteConnection::connect_with(&options).await.unwrap();
            sqlx::query("CREATE TABLE notes(text TEXT)")
                .execute(&mut writer)
                .await
                .unwrap();
            sqlx::query("INSERT INTO notes VALUES ('from WAL')")
                .execute(&mut writer)
                .await
                .unwrap();
            assert!(old.join("daily_check.db-wal").exists());
            migrate(&new).await.unwrap();
            sqlx::query("DELETE FROM notes")
                .execute(&mut writer)
                .await
                .unwrap();
            migrate(&new).await.unwrap();
            let mut db = SqliteConnection::connect_with(
                &SqliteConnectOptions::new().filename(new.join(DB_FILE_NAME)),
            )
            .await
            .unwrap();
            let text: String = sqlx::query_scalar("SELECT text FROM notes")
                .fetch_one(&mut db)
                .await
                .unwrap();
            assert_eq!(text, "from WAL");
            db.close().await.unwrap();
            writer.close().await.unwrap();
        });
    }

    #[test]
    fn unreadable_legacy_file_does_not_create_a_new_database() {
        let root = tempfile::tempdir().unwrap();
        let old = root.path().join(LEGACY_IDENTIFIERS[0]);
        let new = root.path().join("com.frillab.frilday");
        fs::create_dir(&old).unwrap();
        fs::write(old.join(DB_FILE_NAME), b"damaged").unwrap();
        assert!(tauri::async_runtime::block_on(migrate(&new)).is_err());
        assert!(!new.join(DB_FILE_NAME).exists());
        assert_eq!(fs::read(old.join(DB_FILE_NAME)).unwrap(), b"damaged");
    }
}
