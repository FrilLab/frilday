//! A file exported by the iPhone client. Changing the format must keep it
//! readable or introduce a new version.

use frilday_contract::backup;

const V1: &str = include_str!("fixtures/readable-backup-v1.json");

#[test]
fn version_one_files_stay_readable_and_re_export_identically() {
    let backup = backup::parse(V1).unwrap();
    let summary = backup::summarize(&backup);
    assert_eq!(
        (summary.plans, summary.sessions, summary.journal_entries),
        (1, 1, 1)
    );
    assert_eq!(summary.unresolved_references, 0);
    let again = backup::export(
        backup.data.clone(),
        backup.settings.clone(),
        backup.exported_at_millis,
    )
    .unwrap();
    assert_eq!(again, V1);
}
