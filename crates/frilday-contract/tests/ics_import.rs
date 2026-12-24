//! Calendar file import, end to end: file text in, stored Plans out.

use frilday_contract::{
    backup,
    external_calendar::EventFilter,
    ics::{commit_import, preview_import, IcsImportPreview, IcsImportRequest, MAX_OCCURRENCES},
    records::{AppData, CompletionRecord, PlanRecord, TimeEntryRecord},
    zone::{LocalOffset, LocalTimeZone},
};

const NEW_YORK: &str = "BEGIN:VTIMEZONE\nTZID:America/New_York\n\
    BEGIN:DAYLIGHT\nTZOFFSETFROM:-0500\nTZOFFSETTO:-0400\nDTSTART:20070311T020000\n\
    RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU\nEND:DAYLIGHT\n\
    BEGIN:STANDARD\nTZOFFSETFROM:-0400\nTZOFFSETTO:-0500\nDTSTART:20071104T020000\n\
    RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU\nEND:STANDARD\nEND:VTIMEZONE\n";

fn seoul() -> LocalTimeZone {
    LocalTimeZone {
        id: Some("Asia/Seoul".to_owned()),
        offsets: vec![LocalOffset {
            from_unix_seconds: 0,
            offset_minutes: 540,
        }],
    }
}

fn event(uid: &str, summary: &str, lines: &str) -> String {
    format!("BEGIN:VEVENT\nUID:{uid}\nSUMMARY:{summary}\n{lines}\nEND:VEVENT\n")
}

fn calendar(name: &str, events: &[String]) -> String {
    format!(
        "BEGIN:VCALENDAR\nVERSION:2.0\nX-WR-CALNAME:{name}\n{NEW_YORK}{}END:VCALENDAR\n",
        events.concat()
    )
}

fn request(contents: String) -> IcsImportRequest {
    IcsImportRequest {
        contents,
        file_name: Some("Export 2026.ics".to_owned()),
        calendar_id: None,
        filter_mode: EventFilter::TaggedOrDedicated,
        start_ymd: "2026-01-01".to_owned(),
        end_ymd: "2026-12-31".to_owned(),
        local_time_zone: seoul(),
    }
}

fn empty() -> AppData {
    serde_json::from_value(serde_json::json!({
        "tasks": [], "completions": [], "timeEntries": [], "taskDailyMemos": []
    }))
    .unwrap()
}

fn import(data: &mut AppData, request: &IcsImportRequest) -> IcsImportPreview {
    let preview = preview_import(data, request).unwrap();
    let (changed, result) = commit_import(data, request).unwrap();
    assert_eq!(preview, result, "the preview must match what is stored");
    for plan in changed {
        match data.plans.iter_mut().find(|stored| stored.id == plan.id) {
            Some(stored) => *stored = plan,
            None => data.plans.push(plan),
        }
    }
    result
}

/// `MM-DD HH:MM+minutes title` of each Plan in date order.
fn plans(data: &AppData) -> Vec<String> {
    let mut plans = data.plans.iter().map(describe).collect::<Vec<_>>();
    plans.sort();
    plans
}

fn describe(plan: &PlanRecord) -> String {
    let minute = plan.scheduled_minute.unwrap();
    let gone = if plan.source.availability == "unavailable" {
        " (gone)"
    } else {
        ""
    };
    format!(
        "{} {:02}:{:02}+{} {}{gone}",
        &plan.date[5..],
        minute / 60,
        minute % 60,
        plan.baseline_duration_minutes.unwrap(),
        plan.title.as_deref().unwrap()
    )
}

fn imported(contents: String) -> (Vec<String>, IcsImportPreview) {
    let mut data = empty();
    let result = import(&mut data, &request(contents));
    (plans(&data), result)
}

#[test]
fn only_tagged_events_or_a_calendar_named_frilday_are_imported() {
    let events = [
        event(
            "tagged",
            "[frilday] Rust\\, async",
            "DTSTART:20260105T090000\nDTEND:20260105T103000",
        ),
        event(
            "plain",
            "Dentist",
            "DTSTART:20260106T090000\nDURATION:PT45M",
        ),
        event(
            "empty",
            "[frilday]",
            "DTSTART:20260107T090000\nDURATION:PT1H",
        ),
    ];
    let (work, result) = imported(calendar("Work", &events));
    assert_eq!(work, ["01-05 09:00+90 Rust, async"]);
    assert_eq!((result.to_add, result.skipped), (1, 2));
    assert_eq!(result.calendar_id, "work");
    assert_eq!(result.sample[0].title, "Rust, async");

    let both = ["01-05 09:00+90 Rust, async", "01-06 09:00+45 Dentist"];
    assert_eq!(imported(calendar("FrilDay", &events)).0, both);

    let mut data = empty();
    let mut all = request(calendar("Work", &events));
    all.filter_mode = EventFilter::AllTimed;
    import(&mut data, &all);
    assert_eq!(plans(&data), both);
}

#[test]
fn events_without_a_supported_timed_duration_are_skipped() {
    let (kept, result) = imported(calendar(
        "FrilDay",
        &[
            event(
                "all-day",
                "A",
                "DTSTART;VALUE=DATE:20260105\nDTEND;VALUE=DATE:20260106",
            ),
            event("no-end", "B", "DTSTART:20260105T090000"),
            event(
                "backwards",
                "C",
                "DTSTART:20260105T090000\nDTEND:20260105T080000",
            ),
            event(
                "long",
                "D",
                "DTSTART:20260105T080000\nDTEND:20260105T200100",
            ),
            event(
                "cancelled",
                "E",
                "STATUS:CANCELLED\nDTSTART:20260105T090000\nDURATION:PT1H",
            ),
            event("damaged", "F", "DTSTART:2026-01-05\nDURATION:PT1H"),
            event(
                "zone",
                "G",
                "DTSTART;TZID=Mars/Base:20260105T090000\nDURATION:PT1H",
            ),
            event(
                "rule",
                "H",
                "DTSTART:20260105T090000\nDURATION:PT1H\nRRULE:FREQ=HOURLY",
            ),
            event("", "I", "DTSTART:20260105T090000\nDURATION:PT1H"),
            event(
                "limit",
                "J",
                "DTSTART:20260105T080000\nDTEND:20260105T200059",
            ),
            event("night", "K", "DTSTART:20260105T233000\nDURATION:PT2H"),
        ],
    ));
    assert_eq!(kept, ["01-05 08:00+720 J", "01-05 23:30+120 K"]);
    assert_eq!(result.skipped, 9);
}

#[test]
fn absolute_times_become_the_devices_local_time() {
    let (kept, _) = imported(calendar(
        "FrilDay",
        &[
            event(
                "utc",
                "UTC",
                "DTSTART:20260105T230000Z\nDTEND:20260106T000000Z",
            ),
            event(
                "floating",
                "Floating",
                "DTSTART:20260105T070000\nDURATION:PT1H",
            ),
            event(
                "own",
                "Own zone",
                "DTSTART;TZID=Asia/Seoul:20260105T080000\nDURATION:PT1H",
            ),
            // 09:00 in New York is 23:00 in Seoul in winter and 22:00 in summer.
            event(
                "winter",
                "Winter",
                "DTSTART;TZID=America/New_York:20260105T090000\nDURATION:PT1H",
            ),
            event(
                "summer",
                "Summer",
                "DTSTART;TZID=America/New_York:20260706T090000\nDURATION:PT1H",
            ),
            // The clock skips an hour, so this lasts one hour, not two.
            event(
                "change",
                "Change",
                "DTSTART;TZID=America/New_York:20260308T013000\n\
                 DTEND;TZID=America/New_York:20260308T033000",
            ),
        ],
    ));
    assert_eq!(
        kept,
        [
            "01-05 07:00+60 Floating",
            "01-05 08:00+60 Own zone",
            "01-05 23:00+60 Winter",
            "01-06 08:00+60 UTC",
            "03-08 15:30+60 Change",
            "07-06 22:00+60 Summer",
        ]
    );
}

#[test]
fn the_device_offset_follows_its_own_clock_changes() {
    let mut data = empty();
    let mut berlin = request(calendar(
        "FrilDay",
        &[event(
            "daily",
            "Focus",
            "DTSTART:20260328T080000Z\nDURATION:PT1H\nRRULE:FREQ=DAILY;COUNT=2",
        )],
    ));
    berlin.local_time_zone = LocalTimeZone {
        id: Some("Europe/Berlin".to_owned()),
        offsets: vec![
            LocalOffset {
                from_unix_seconds: 0,
                offset_minutes: 60,
            },
            // 2026-03-29T01:00:00Z
            LocalOffset {
                from_unix_seconds: 1_774_746_000,
                offset_minutes: 120,
            },
        ],
    };
    import(&mut data, &berlin);
    assert_eq!(
        plans(&data),
        ["03-28 09:00+60 Focus", "03-29 10:00+60 Focus"]
    );
}

fn weekly(extra: &str) -> String {
    event(
        "series",
        "Rust",
        &format!(
            "DTSTART;TZID=America/New_York:20260302T090000\nDURATION:PT1H\n\
             RRULE:FREQ=WEEKLY;UNTIL=20260330T130000Z{extra}"
        ),
    )
}

#[test]
fn a_series_becomes_separate_plans_with_exclusions_and_changes() {
    let series = weekly("\nEXDATE;TZID=America/New_York:20260309T090000\nRDATE:20260310T130000Z");
    // The changed occurrence names its original start in UTC, the series in
    // New York time. Both must mean the same occurrence.
    let moved = event(
        "series",
        "Rust moved",
        "RECURRENCE-ID:20260316T130000Z\nDTSTART:20260317T010000Z\nDURATION:PT30M",
    );
    let cancelled = event(
        "series",
        "Rust",
        "RECURRENCE-ID;TZID=America/New_York:20260323T090000\nSTATUS:CANCELLED\n\
         DTSTART;TZID=America/New_York:20260323T090000\nDURATION:PT1H",
    );
    let mut data = empty();
    let result = import(
        &mut data,
        &request(calendar("FrilDay", &[moved, series, cancelled])),
    );
    assert_eq!(
        plans(&data),
        [
            "03-02 23:00+60 Rust",
            "03-10 22:00+60 Rust",
            "03-17 10:00+30 Rust moved",
            "03-30 22:00+60 Rust",
        ]
    );
    assert_eq!(result.skipped, 1);
    let mut occurrences = data
        .plans
        .iter()
        .map(|plan| {
            assert_eq!(plan.source.event_id.as_deref(), Some("series"));
            assert_eq!(plan.routine_id, None);
            plan.source.occurrence_id.clone().unwrap()
        })
        .collect::<Vec<_>>();
    occurrences.sort();
    assert_eq!(
        occurrences,
        [
            "20260302T140000Z",
            "20260310T130000Z",
            "20260316T130000Z",
            "20260330T130000Z"
        ]
    );
}

#[test]
fn importing_again_updates_instead_of_duplicating() {
    let mut data = empty();
    let first = request(calendar("FrilDay", &[weekly("")]));
    assert_eq!(import(&mut data, &first).to_add, 5);
    let stored = data.plans.clone();
    let again = import(&mut data, &first);
    assert!(again.calendar_exists);
    assert_eq!((again.to_add, again.to_update, again.matching), (0, 0, 5));
    assert_eq!(data.plans, stored);

    // A later occurrence was moved upstream: the same Plan follows it.
    let moved = event(
        "series",
        "Rust",
        "RECURRENCE-ID:20260316T130000Z\nDTSTART:20260318T130000Z\nDURATION:PT1H",
    );
    let result = import(
        &mut data,
        &request(calendar("FrilDay", &[weekly(""), moved])),
    );
    assert_eq!((result.to_add, result.to_update), (0, 1));
    assert_eq!(data.plans.len(), 5);
    assert!(plans(&data).contains(&"03-18 22:00+60 Rust".to_owned()));

    // Only the newest revision of an event counts.
    let revision = |sequence: u8, title: &str| {
        event(
            "one",
            title,
            &format!("SEQUENCE:{sequence}\nDTSTART:20260105T090000\nDURATION:PT1H"),
        )
    };
    let (kept, _) = imported(calendar(
        "FrilDay",
        &[revision(2, "New"), revision(1, "Old")],
    ));
    assert_eq!(kept, ["01-05 09:00+60 New"]);
}

#[test]
fn tracked_plans_keep_their_snapshot_when_the_file_changes() {
    let single =
        |title: &str, start: &str| event(title, title, &format!("DTSTART:{start}\nDURATION:PT1H"));
    let mut data = empty();
    import(
        &mut data,
        &request(calendar(
            "FrilDay",
            &[
                single("a", "20260105T090000"),
                single("b", "20260105T110000"),
                single("c", "20260106T090000"),
            ],
        )),
    );
    let id = |data: &AppData, title: &str| {
        let plan = data
            .plans
            .iter()
            .find(|plan| plan.title.as_deref() == Some(title));
        plan.unwrap().id.clone()
    };
    let (tracked, completed) = (id(&data, "a"), id(&data, "c"));
    data.time_entries.push(TimeEntryRecord {
        id: "session-1".to_owned(),
        task_id: tracked.clone(),
        plan_id: Some(tracked),
        date: "2026-01-05".to_owned(),
        started_at: "2026-01-05T00:00:00.000Z".to_owned(),
        ended_at: Some("2026-01-05T00:20:00.000Z".to_owned()),
        paused_at: None,
        active_started_at: None,
        accumulated_millis: 1_200_000,
        minutes: 20,
    });
    data.completions.push(CompletionRecord {
        task_id: completed.clone(),
        plan_id: Some(completed),
        date: "2026-01-06".to_owned(),
    });

    let edited = |uid: &str| event(uid, "Changed", "DTSTART:20260108T140000\nDURATION:PT2H");
    let result = import(
        &mut data,
        &request(calendar("FrilDay", &[edited("a"), edited("b")])),
    );
    assert_eq!(
        plans(&data),
        [
            "01-05 09:00+60 a",
            "01-06 09:00+60 c (gone)",
            "01-08 14:00+120 Changed"
        ]
    );
    assert_eq!(
        (
            result.preserved_with_history,
            result.to_update,
            result.to_mark_unavailable
        ),
        (1, 1, 1)
    );
    assert_eq!((data.time_entries.len(), data.completions.len()), (1, 1));
}

#[test]
fn files_and_periods_do_not_affect_each_other() {
    let one = |title: &str| event("same-uid", title, "DTSTART:20260105T090000\nDURATION:PT1H");
    let mut data = empty();
    import(&mut data, &request(calendar("FrilDay", &[one("First")])));
    let mut other = request(calendar("FrilDay", &[one("Second")]));
    other.calendar_id = Some("  Side Project ".to_owned());
    assert_eq!(import(&mut data, &other).calendar_id, "side-project");
    assert_eq!(
        plans(&data),
        ["01-05 09:00+60 First", "01-05 09:00+60 Second"]
    );

    // An empty export clears its own calendar only, and only in its period.
    let mut nothing = request(calendar("FrilDay", &[]));
    nothing.start_ymd = "2026-02-01".to_owned();
    assert_eq!(import(&mut data, &nothing).to_mark_unavailable, 0);
    nothing.start_ymd = "2026-01-01".to_owned();
    assert_eq!(import(&mut data, &nothing).to_mark_unavailable, 1);
    assert_eq!(
        plans(&data),
        ["01-05 09:00+60 First (gone)", "01-05 09:00+60 Second"]
    );
    // It comes back under the same identity.
    let back = import(&mut data, &request(calendar("FrilDay", &[one("First")])));
    assert_eq!((back.to_add, back.to_update), (0, 1));
}

#[test]
fn the_source_name_falls_back_to_the_file() {
    let unnamed = calendar("", &[]).replace("X-WR-CALNAME:\n", "");
    let id = |file_name: Option<&str>| {
        let mut request = request(unnamed.clone());
        request.file_name = file_name.map(str::to_owned);
        preview_import(&empty(), &request).unwrap().calendar_id
    };
    assert_eq!(id(Some("업무 Calendar (1).ics")), "업무-calendar-1");
    assert_eq!(id(Some("...")), "calendar");
    assert_eq!(id(None), "calendar");
}

#[test]
fn unreadable_or_excessive_files_change_nothing() {
    let error = |request: &IcsImportRequest| commit_import(&empty(), request).unwrap_err();
    let mut truncated = calendar("FrilDay", &[weekly("")]);
    truncated.truncate(truncated.len() - 20);
    assert!(error(&request(truncated)).contains("damaged"));
    assert!(error(&request("not a calendar".to_owned())).contains("not an iCalendar"));

    let many = (0..20)
        .map(|index| {
            event(
                &format!("event-{index}"),
                "Daily",
                "DTSTART:20250101T090000\nDURATION:PT1H\nRRULE:FREQ=DAILY",
            )
        })
        .collect::<Vec<_>>();
    const { assert!(20 * 365 > MAX_OCCURRENCES) };
    assert!(error(&request(calendar("FrilDay", &many))).contains("shorter period"));

    let hostile = (0..100)
        .map(|index| {
            event(
                &format!("event-{index}"),
                "Daily",
                "DTSTART:00010101T090000\nDURATION:PT1H\nRRULE:FREQ=DAILY;COUNT=4000000000",
            )
        })
        .collect::<Vec<_>>();
    assert!(error(&request(calendar("FrilDay", &hostile))).contains("too many repeating"));

    let mut backwards = request(calendar("FrilDay", &[]));
    backwards.end_ymd = "2025-01-01".to_owned();
    error(&backwards);
}

#[test]
fn imported_plans_of_every_provider_survive_a_readable_backup() {
    let mut data = empty();
    import(&mut data, &request(calendar("FrilDay", &[weekly("")])));
    for provider in [
        "appleCalendar",
        "microsoftCalendar",
        "caldav",
        "googleCalendar",
    ] {
        let mut plan = data.plans[0].clone();
        let occurrence = plan.source.occurrence_id.clone().unwrap();
        plan.source.provider_id = Some(provider.to_owned());
        plan.source.calendar_id = Some("https://dav.example/캘린더/".to_owned());
        plan.source.availability = "unavailable".to_owned();
        plan.id = format!(
            "external-plan:external-calendar:{}:{provider}:{}:https://dav.example/캘린더/:6:series:1:{}:{occurrence}",
            provider.len(),
            "https://dav.example/캘린더/".len(),
            occurrence.len(),
        );
        data.plans.push(plan);
    }
    let contents = backup::export(data.clone(), Default::default(), 0).unwrap();
    assert_eq!(backup::parse(&contents).unwrap().data, data);
}
