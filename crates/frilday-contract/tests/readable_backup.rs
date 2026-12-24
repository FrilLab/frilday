//! Files exported by the iPhone client. Changing the format must keep them
//! readable or introduce a new version.

use frilday_contract::backup;

const V1: &str = include_str!("fixtures/readable-backup-v1.json");
/// Every collection, with activities that have no target duration.
const V1_OPEN_ENDED: &str = include_str!("fixtures/readable-backup-v1-open-ended.json");

#[test]
fn version_one_files_stay_readable_and_re_export_identically() {
    for (file, expected) in [(V1, (1, 1, 1)), (V1_OPEN_ENDED, (4, 4, 1))] {
        let backup = backup::parse(file).unwrap();
        let summary = backup::summarize(&backup);
        assert_eq!(
            (summary.plans, summary.sessions, summary.journal_entries),
            expected
        );
        assert_eq!(summary.unresolved_references, 0);
        let again = backup::export(
            backup.data.clone(),
            backup.settings.clone(),
            backup.exported_at_millis,
        )
        .unwrap();
        assert_eq!(again, file);
    }
}

#[test]
fn an_absent_target_stays_absent() {
    let data = backup::parse(V1_OPEN_ENDED).unwrap().data;
    let routine = data.tasks.iter().find(|task| task.id == "sketch").unwrap();
    assert_eq!(routine.duration_minutes, None);
    let plan = data
        .plans
        .iter()
        .find(|plan| plan.id == "one-off:open")
        .unwrap();
    assert_eq!(plan.baseline_duration_minutes, None);
}
