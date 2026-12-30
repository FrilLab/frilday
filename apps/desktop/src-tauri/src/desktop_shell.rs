use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::SqlitePool;
#[cfg(not(target_os = "macos"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    App, AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder,
    WindowEvent, Wry,
};

use crate::{
    persistence::{get_setting_value, load_app_data_from_pool, set_setting_value},
    session_authority::{
        apply_session_mutation, build_session_snapshot, now_utc_millis_and_iso, parse_iso_millis,
        DesktopSessionControlRequest, DesktopSessionMutationOutput, DesktopSessionSnapshot,
        Mutation, SessionAction, SessionAuthorityState,
    },
};

pub const MAIN_WINDOW_LABEL: &str = "main";
pub const MINI_TIMER_WINDOW_LABEL: &str = "mini-timer";
pub const TRAY_ID: &str = "frilday-tray";

pub const EVENT_SESSION_STATE_CHANGED: &str = "frilday://session-state-changed";
pub const EVENT_PREFERENCES_CHANGED: &str = "frilday://preferences-changed";
pub const EVENT_NAVIGATE_TAB: &str = "frilday://navigate-tab";

pub const SETTING_MINI_TIMER_ALWAYS_ON_TOP: &str = "settings.desktop.miniTimerAlwaysOnTop";
pub const SETTING_CLOSE_TO_TRAY: &str = "settings.desktop.closeToTray";
pub const SETTING_TRAY_SHOW_ACTIVITY_TITLE: &str = "settings.desktop.trayShowActivityTitle";
pub const SETTING_LOCALE: &str = "locale";
pub const SETTING_THEME: &str = "settings.appearance.theme";

const MENU_ID_STATUS: &str = "tray-status";
const MENU_ID_PAUSE: &str = "tray-pause";
const MENU_ID_RESUME: &str = "tray-resume";
const MENU_ID_FINISH: &str = "tray-finish";
const MENU_ID_MINI_TIMER: &str = "tray-mini-timer";
const MENU_ID_OPEN_MAIN: &str = "tray-open-main";
const MENU_ID_QUICK_ACTIONS: &str = "tray-quick-actions";
const MENU_ID_QUIT: &str = "tray-quit";

const MAX_TRAY_TITLE_CHARS: usize = 36;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MainWindowCloseAction {
    HideToTray,
    QuitApp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MiniWindowCloseAction {
    CloseOnly,
    CloseAndRestoreMain,
}

/// Explicit close-window vs quit semantics for the main window.
///
/// - During an explicit app quit (`is_quitting == true`), closing proceeds to
///   exit cleanly without leaving orphan windows.
/// - When system tray is supported and `close_to_tray` is enabled, clicking the
///   main window close button hides the window so an active session continues
///   tracking and remains controllable via Mini Timer or System Tray.
/// - When system tray is unavailable or `close_to_tray` is disabled, closing
///   the main window quits the application cleanly (also closing Mini Timer so
///   no orphan window remains) while preserving any open persisted Session in
///   SQLite for restart recovery.
pub fn decide_main_window_close(
    is_quitting: bool,
    tray_supported: bool,
    close_to_tray: bool,
) -> MainWindowCloseAction {
    if !is_quitting && tray_supported && close_to_tray {
        MainWindowCloseAction::HideToTray
    } else {
        MainWindowCloseAction::QuitApp
    }
}

/// Closing the Mini Timer window never finishes or alters a Session. If the
/// main window was hidden and the tray is not available, restore the main
/// window so the application cannot become unreachable.
pub fn decide_mini_window_close(
    is_quitting: bool,
    tray_supported: bool,
    main_window_visible: bool,
) -> MiniWindowCloseAction {
    if !is_quitting && !tray_supported && !main_window_visible {
        MiniWindowCloseAction::CloseAndRestoreMain
    } else {
        MiniWindowCloseAction::CloseOnly
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopCapabilities {
    pub platform: String,
    pub tray_supported: bool,
    pub tray_unavailable_reason: Option<String>,
    pub always_on_top_supported: bool,
    pub always_on_top_unavailable_reason: Option<String>,
    pub mini_timer_open: bool,
    pub mini_timer_always_on_top: bool,
    pub close_to_tray: bool,
    pub tray_show_activity_title: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreferenceChangeEvent {
    pub key: String,
    pub value: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStateChangedEvent {
    pub changed: bool,
    pub snapshot: DesktopSessionSnapshot,
    pub last_finished_task_id: Option<String>,
}

#[derive(Debug, Clone)]
struct ActiveClockCache {
    snapshot: DesktopSessionSnapshot,
    active_started_millis: Option<i64>,
}

impl ActiveClockCache {
    fn from_snapshot(snapshot: DesktopSessionSnapshot) -> Self {
        let active_started_millis = snapshot
            .active_started_at
            .as_deref()
            .or_else(|| {
                (snapshot.phase == "running")
                    .then_some(snapshot.started_at.as_deref())
                    .flatten()
            })
            .and_then(|iso| parse_iso_millis(iso).ok());
        Self {
            snapshot,
            active_started_millis,
        }
    }

    fn project_at(&self, now_millis: i64) -> DesktopSessionSnapshot {
        let mut projected = self.snapshot.clone();
        projected.now_millis = now_millis;
        if !projected.has_open_session || projected.phase != "running" {
            return projected;
        }
        let Some(active_started_millis) = self.active_started_millis else {
            return projected;
        };

        let (active_delta_millis, clock_moved_backwards) = if now_millis < active_started_millis {
            (0_u64, true)
        } else {
            ((now_millis - active_started_millis) as u64, false)
        };

        let total_elapsed_millis = projected
            .prior_elapsed_millis
            .saturating_add(projected.accumulated_millis)
            .saturating_add(active_delta_millis);
        let elapsed_seconds = total_elapsed_millis / 1000;
        let planned_seconds = projected
            .planned_minutes
            .map(|minutes| u64::from(minutes).saturating_mul(60))
            .unwrap_or(0);
        let target_reached = planned_seconds > 0 && elapsed_seconds >= planned_seconds;
        let remaining_seconds = if planned_seconds > 0 {
            planned_seconds.saturating_sub(elapsed_seconds)
        } else {
            0
        };
        let overtime_seconds = if planned_seconds > 0 {
            elapsed_seconds.saturating_sub(planned_seconds)
        } else {
            0
        };

        projected.elapsed_seconds = elapsed_seconds;
        projected.remaining_seconds = remaining_seconds;
        projected.overtime_seconds = overtime_seconds;
        projected.target_reached = target_reached;
        projected.clock_moved_backwards = clock_moved_backwards;
        projected.status = if target_reached {
            "overtime".to_owned()
        } else {
            "running".to_owned()
        };
        projected
    }
}

#[derive(Clone)]
struct TrayMenuHandles {
    status_item: MenuItem<Wry>,
    pause_item: MenuItem<Wry>,
    resume_item: MenuItem<Wry>,
    finish_item: MenuItem<Wry>,
    mini_timer_item: MenuItem<Wry>,
    open_main_item: MenuItem<Wry>,
    quick_actions_item: MenuItem<Wry>,
    quit_item: MenuItem<Wry>,
}

struct DesktopRuntimeState {
    tray_supported: bool,
    tray_unavailable_reason: Option<String>,
    always_on_top_supported: bool,
    always_on_top_unavailable_reason: Option<String>,
    mini_timer_always_on_top: bool,
    close_to_tray: bool,
    tray_show_activity_title: bool,
    locale: String,
    clock_cache: ActiveClockCache,
    tray_menu: Option<TrayMenuHandles>,
}

pub struct DesktopShellState {
    is_quitting: AtomicBool,
    mini_open_lock: tauri::async_runtime::Mutex<()>,
    runtime: Mutex<DesktopRuntimeState>,
}

impl Default for DesktopShellState {
    fn default() -> Self {
        let (now_millis, _) = now_utc_millis_and_iso();
        Self {
            is_quitting: AtomicBool::new(false),
            mini_open_lock: tauri::async_runtime::Mutex::new(()),
            runtime: Mutex::new(DesktopRuntimeState {
                tray_supported: false,
                tray_unavailable_reason: None,
                always_on_top_supported: true,
                always_on_top_unavailable_reason: None,
                mini_timer_always_on_top: false,
                close_to_tray: true,
                tray_show_activity_title: false,
                locale: "en".to_owned(),
                clock_cache: ActiveClockCache::from_snapshot(DesktopSessionSnapshot::idle(
                    now_millis,
                )),
                tray_menu: None,
            }),
        }
    }
}

impl DesktopShellState {
    pub fn is_quitting(&self) -> bool {
        self.is_quitting.load(Ordering::SeqCst)
    }

    pub fn mark_quitting(&self) {
        self.is_quitting.store(true, Ordering::SeqCst);
    }

    pub fn capabilities(&self, mini_timer_open: bool) -> DesktopCapabilities {
        let guard = self.runtime.lock().expect("desktop runtime lock");
        DesktopCapabilities {
            platform: std::env::consts::OS.to_owned(),
            tray_supported: guard.tray_supported,
            tray_unavailable_reason: guard.tray_unavailable_reason.clone(),
            always_on_top_supported: guard.always_on_top_supported,
            always_on_top_unavailable_reason: guard.always_on_top_unavailable_reason.clone(),
            mini_timer_open,
            mini_timer_always_on_top: guard.mini_timer_always_on_top,
            close_to_tray: guard.close_to_tray,
            tray_show_activity_title: guard.tray_show_activity_title,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayPresentation {
    pub menubar_title: String,
    pub tooltip: String,
    pub status_menu_label: String,
    pub pause_label: String,
    pub resume_label: String,
    pub finish_label: String,
    pub mini_timer_label: String,
    pub open_main_label: String,
    pub quick_actions_label: String,
    pub quit_label: String,
    pub can_pause: bool,
    pub can_resume: bool,
    pub can_finish: bool,
}

#[derive(Debug, Clone, Copy)]
struct TrayStrings {
    idle: &'static str,
    active_session: &'static str,
    running: &'static str,
    paused: &'static str,
    overtime: &'static str,
    pause: &'static str,
    resume: &'static str,
    finish: &'static str,
    open_mini_timer: &'static str,
    focus_mini_timer: &'static str,
    open_main: &'static str,
    quick_actions: &'static str,
    quit: &'static str,
    mini_window_title: &'static str,
    left_suffix: &'static str,
    over_suffix: &'static str,
}

fn tray_strings(locale: &str) -> TrayStrings {
    match locale {
        "ko" => TrayStrings {
            idle: "실행 중인 세션 없음",
            active_session: "진행 중인 세션",
            running: "실행 중",
            paused: "일시정지",
            overtime: "초과 실행",
            pause: "일시정지",
            resume: "재개",
            finish: "마치기",
            open_mini_timer: "미니 타이머 열기",
            focus_mini_timer: "미니 타이머 보기",
            open_main: "FrilDay 열기",
            quick_actions: "빠른 작업",
            quit: "FrilDay 종료",
            mini_window_title: "FrilDay 미니 타이머",
            left_suffix: "남음",
            over_suffix: "초과",
        },
        "ja" => TrayStrings {
            idle: "アクティブなセッションなし",
            active_session: "アクティブセッション",
            running: "実行中",
            paused: "一時停止",
            overtime: "超過中",
            pause: "一時停止",
            resume: "再開",
            finish: "終了",
            open_mini_timer: "ミニタイマーを開く",
            focus_mini_timer: "ミニタイマーを表示",
            open_main: "FrilDay を開く",
            quick_actions: "クイックアクション",
            quit: "FrilDay を終了",
            mini_window_title: "FrilDay ミニタイマー",
            left_suffix: "残り",
            over_suffix: "超過",
        },
        _ => TrayStrings {
            idle: "No active session",
            active_session: "Active session",
            running: "Running",
            paused: "Paused",
            overtime: "Overtime",
            pause: "Pause",
            resume: "Resume",
            finish: "Finish",
            open_mini_timer: "Open Mini Timer",
            focus_mini_timer: "Show Mini Timer",
            open_main: "Open FrilDay",
            quick_actions: "Quick Actions",
            quit: "Quit FrilDay",
            mini_window_title: "FrilDay Mini Timer",
            left_suffix: "left",
            over_suffix: "over",
        },
    }
}

pub fn format_clock_hms(total_seconds: u64) -> String {
    let hours = total_seconds / 3600;
    let minutes = (total_seconds % 3600) / 60;
    let seconds = total_seconds % 60;
    if hours > 0 {
        format!("{hours}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes:02}:{seconds:02}")
    }
}

/// Sanitize and truncate an activity title before rendering in native OS tray
/// surfaces (only when the user explicitly opts in).
pub fn sanitize_tray_title(raw: &str) -> Option<String> {
    let collapsed = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>();
    let trimmed = collapsed.split_whitespace().collect::<Vec<_>>().join(" ");
    if trimmed.is_empty() {
        return None;
    }
    let count = trimmed.chars().count();
    if count <= MAX_TRAY_TITLE_CHARS {
        Some(trimmed)
    } else {
        let prefix: String = trimmed.chars().take(MAX_TRAY_TITLE_CHARS - 1).collect();
        Some(format!("{prefix}…"))
    }
}

/// Compute privacy-safe system tray text and control availability.
///
/// Activity titles are hidden from tray surfaces by default
/// (`show_activity_title == false`) and are never placed in the always-visible
/// menu bar title string.
pub fn format_tray_presentation(
    snapshot: &DesktopSessionSnapshot,
    locale: &str,
    show_activity_title: bool,
    mini_timer_open: bool,
) -> TrayPresentation {
    let strings = tray_strings(locale);
    let mini_timer_label = if mini_timer_open {
        strings.focus_mini_timer.to_owned()
    } else {
        strings.open_mini_timer.to_owned()
    };

    if !snapshot.has_open_session {
        return TrayPresentation {
            menubar_title: String::new(),
            tooltip: format!("FrilDay · {}", strings.idle),
            status_menu_label: strings.idle.to_owned(),
            pause_label: strings.pause.to_owned(),
            resume_label: strings.resume.to_owned(),
            finish_label: strings.finish.to_owned(),
            mini_timer_label,
            open_main_label: strings.open_main.to_owned(),
            quick_actions_label: strings.quick_actions.to_owned(),
            quit_label: strings.quit.to_owned(),
            can_pause: false,
            can_resume: false,
            can_finish: false,
        };
    }

    let elapsed = format_clock_hms(snapshot.elapsed_seconds);
    let is_paused = snapshot.phase == "paused";
    let is_overtime = snapshot.status == "overtime";
    let status_text = if is_paused {
        strings.paused
    } else if is_overtime {
        strings.overtime
    } else {
        strings.running
    };

    // Menu bar title stays strictly timing-only (never includes activity title).
    let menubar_title = if is_paused {
        format!("⏸ {elapsed}")
    } else if is_overtime {
        format!("+{}", format_clock_hms(snapshot.overtime_seconds))
    } else {
        elapsed.clone()
    };

    let goal_detail = if snapshot.planned_minutes.is_some_and(|minutes| minutes > 0) {
        if snapshot.target_reached {
            format!(
                "+{} {}",
                format_clock_hms(snapshot.overtime_seconds),
                strings.over_suffix
            )
        } else {
            format!(
                "{} {}",
                format_clock_hms(snapshot.remaining_seconds),
                strings.left_suffix
            )
        }
    } else {
        String::new()
    };

    let time_summary = if goal_detail.is_empty() {
        elapsed
    } else {
        format!("{elapsed} ({goal_detail})")
    };

    let subject = if show_activity_title {
        snapshot
            .title
            .as_deref()
            .and_then(sanitize_tray_title)
            .unwrap_or_else(|| strings.active_session.to_owned())
    } else {
        strings.active_session.to_owned()
    };

    let status_menu_label = format!("{subject} · {status_text} · {time_summary}");
    let tooltip = if show_activity_title {
        format!("FrilDay · {subject} · {status_text} · {time_summary}")
    } else {
        format!("FrilDay · {status_text} · {time_summary}")
    };

    TrayPresentation {
        menubar_title,
        tooltip,
        status_menu_label,
        pause_label: strings.pause.to_owned(),
        resume_label: strings.resume.to_owned(),
        finish_label: strings.finish.to_owned(),
        mini_timer_label,
        open_main_label: strings.open_main.to_owned(),
        quick_actions_label: strings.quick_actions.to_owned(),
        quit_label: strings.quit.to_owned(),
        can_pause: !is_paused,
        can_resume: is_paused,
        can_finish: true,
    }
}

fn parse_locale_setting(value: Option<Value>) -> String {
    match value.as_ref().and_then(Value::as_str) {
        Some("ko") => "ko".to_owned(),
        Some("ja") => "ja".to_owned(),
        _ => "en".to_owned(),
    }
}

fn parse_bool_setting(value: Option<Value>, default: bool) -> bool {
    value.as_ref().and_then(Value::as_bool).unwrap_or(default)
}

pub fn setup_desktop_shell(app: &mut App) {
    let pool = app.state::<SqlitePool>().inner().clone();
    let shell = app.state::<DesktopShellState>();

    let (locale, always_on_top, close_to_tray, tray_show_title, initial_snapshot) =
        tauri::async_runtime::block_on(async {
            let _ = crate::persistence::initialize_schema(&pool).await;
            let locale = parse_locale_setting(
                get_setting_value(&pool, SETTING_LOCALE)
                    .await
                    .ok()
                    .flatten(),
            );
            let always_on_top = parse_bool_setting(
                get_setting_value(&pool, SETTING_MINI_TIMER_ALWAYS_ON_TOP)
                    .await
                    .ok()
                    .flatten(),
                false,
            );
            let close_to_tray = parse_bool_setting(
                get_setting_value(&pool, SETTING_CLOSE_TO_TRAY)
                    .await
                    .ok()
                    .flatten(),
                true,
            );
            let tray_show_title = parse_bool_setting(
                get_setting_value(&pool, SETTING_TRAY_SHOW_ACTIVITY_TITLE)
                    .await
                    .ok()
                    .flatten(),
                false,
            );
            let (now_millis, _) = now_utc_millis_and_iso();
            let snapshot = load_app_data_from_pool(&pool)
                .await
                .and_then(|data| build_session_snapshot(&data, now_millis))
                .unwrap_or_else(|_| DesktopSessionSnapshot::idle(now_millis));
            (
                locale,
                always_on_top,
                close_to_tray,
                tray_show_title,
                snapshot,
            )
        });

    {
        let mut runtime = shell.runtime.lock().expect("desktop runtime lock");
        runtime.locale = locale.clone();
        runtime.mini_timer_always_on_top = always_on_top;
        runtime.close_to_tray = close_to_tray;
        runtime.tray_show_activity_title = tray_show_title;
        runtime.clock_cache = ActiveClockCache::from_snapshot(initial_snapshot.clone());
    }

    match init_system_tray(app, &initial_snapshot, &locale, tray_show_title) {
        Ok(handles) => {
            let mut runtime = shell.runtime.lock().expect("desktop runtime lock");
            runtime.tray_supported = true;
            runtime.tray_unavailable_reason = None;
            runtime.tray_menu = Some(handles);
        }
        Err(error) => {
            log::warn!("System tray unavailable on this desktop environment: {error}");
            let mut runtime = shell.runtime.lock().expect("desktop runtime lock");
            runtime.tray_supported = false;
            runtime.tray_unavailable_reason = Some(error);
            runtime.tray_menu = None;
        }
    }
    // A second launch must also bring the window forward without a tray.
    spawn_desktop_ticker(app.handle().clone());
}

fn init_system_tray(
    app: &App,
    snapshot: &DesktopSessionSnapshot,
    locale: &str,
    show_activity_title: bool,
) -> Result<TrayMenuHandles, String> {
    let presentation = format_tray_presentation(snapshot, locale, show_activity_title, false);

    let status_item = MenuItem::with_id(
        app,
        MENU_ID_STATUS,
        &presentation.status_menu_label,
        false,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let sep1 = PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?;
    let pause_item = MenuItem::with_id(
        app,
        MENU_ID_PAUSE,
        &presentation.pause_label,
        presentation.can_pause,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let resume_item = MenuItem::with_id(
        app,
        MENU_ID_RESUME,
        &presentation.resume_label,
        presentation.can_resume,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let finish_item = MenuItem::with_id(
        app,
        MENU_ID_FINISH,
        &presentation.finish_label,
        presentation.can_finish,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let sep2 = PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?;
    let mini_timer_item = MenuItem::with_id(
        app,
        MENU_ID_MINI_TIMER,
        &presentation.mini_timer_label,
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let open_main_item = MenuItem::with_id(
        app,
        MENU_ID_OPEN_MAIN,
        &presentation.open_main_label,
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let quick_actions_item = MenuItem::with_id(
        app,
        MENU_ID_QUICK_ACTIONS,
        &presentation.quick_actions_label,
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let sep3 = PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?;
    let quit_item = MenuItem::with_id(
        app,
        MENU_ID_QUIT,
        &presentation.quit_label,
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;

    let menu = Menu::with_items(
        app,
        &[
            &status_item,
            &sep1,
            &pause_item,
            &resume_item,
            &finish_item,
            &sep2,
            &mini_timer_item,
            &open_main_item,
            &quick_actions_item,
            &sep3,
            &quit_item,
        ],
    )
    .map_err(|error| error.to_string())?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip(&presentation.tooltip)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app_handle, event| {
            handle_tray_menu_event(app_handle, event.id().as_ref());
        })
        .on_tray_icon_event(|tray, event| {
            #[cfg(not(target_os = "macos"))]
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = focus_main_window(tray.app_handle(), Some("today"));
            }
            #[cfg(target_os = "macos")]
            {
                let _ = (tray, event);
            }
        });

    if !presentation.menubar_title.is_empty() {
        builder = builder.title(&presentation.menubar_title);
    }

    #[cfg(target_os = "macos")]
    {
        // Rendered from tray-icon.svg and decoded at compile time.
        builder = builder.icon_templated(tauri::include_image!("./icons/tray-icon.png"));
    }

    // Only macOS recolours template images. The black glyph would disappear on
    // dark Windows and Linux panels, so those use the full-colour app icon.
    #[cfg(not(target_os = "macos"))]
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app).map_err(|error| error.to_string())?;

    Ok(TrayMenuHandles {
        status_item,
        pause_item,
        resume_item,
        finish_item,
        mini_timer_item,
        open_main_item,
        quick_actions_item,
        quit_item,
    })
}

fn spawn_desktop_ticker(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        let shell = app.state::<DesktopShellState>();
        if shell.is_quitting() {
            break;
        }
        if app.state::<crate::profile::Profile>().take_focus_request() {
            let _ = focus_main_window(&app, None);
        }
        let should_tick = {
            let guard = shell.runtime.lock().expect("desktop runtime lock");
            guard.tray_supported
                && guard.clock_cache.snapshot.has_open_session
                && guard.clock_cache.snapshot.phase == "running"
        };
        if should_tick {
            refresh_tray_display(&app);
        }
    });
}

fn handle_tray_menu_event(app: &AppHandle, menu_id: &str) {
    match menu_id {
        MENU_ID_PAUSE | MENU_ID_RESUME | MENU_ID_FINISH => {
            // Capture what the menu represents before queuing the action.
            let session_id = app
                .state::<DesktopShellState>()
                .runtime
                .lock()
                .expect("desktop runtime lock")
                .clock_cache
                .snapshot
                .session_id
                .clone();
            let Some(session_id) = session_id else {
                return;
            };
            let action = match menu_id {
                MENU_ID_PAUSE => SessionAction::Pause,
                MENU_ID_RESUME => SessionAction::Resume,
                _ => SessionAction::Finish,
            };
            let request = DesktopSessionControlRequest {
                session_id: Some(session_id),
                ..Default::default()
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let pool = app.state::<SqlitePool>();
                let authority = app.state::<SessionAuthorityState>();
                if let Err(error) = apply_session_mutation(
                    &pool,
                    &authority,
                    Mutation::Control(action, request),
                    Some(&app),
                )
                .await
                {
                    log::warn!("Tray {action:?} failed: {error}");
                }
            });
        }
        MENU_ID_MINI_TIMER => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = desktop_open_mini_timer(app).await {
                    log::warn!("Failed to open Mini Timer from tray: {error}");
                }
            });
        }
        MENU_ID_OPEN_MAIN => {
            let _ = focus_main_window(app, Some("today"));
        }
        MENU_ID_QUICK_ACTIONS => {
            crate::quick_actions::request_open(app);
        }
        MENU_ID_QUIT => {
            quit_application(app);
        }
        _ => {}
    }
}

pub fn refresh_tray_display(app: &AppHandle) {
    let mini_timer_open = app.get_webview_window(MINI_TIMER_WINDOW_LABEL).is_some();
    let shell = app.state::<DesktopShellState>();
    let (now_millis, _) = now_utc_millis_and_iso();

    let (presentation, handles) = {
        let guard = shell.runtime.lock().expect("desktop runtime lock");
        if !guard.tray_supported {
            return;
        }
        let projected = guard.clock_cache.project_at(now_millis);
        let presentation = format_tray_presentation(
            &projected,
            &guard.locale,
            guard.tray_show_activity_title,
            mini_timer_open,
        );
        (presentation, guard.tray_menu.clone())
    };
    // Menu updates can synchronously dispatch to the event loop. A window
    // callback on that thread may need the same lock to read shell state.
    if let Some(handles) = handles {
        let _ = handles
            .status_item
            .set_text(&presentation.status_menu_label);
        let _ = handles.pause_item.set_text(&presentation.pause_label);
        let _ = handles.pause_item.set_enabled(presentation.can_pause);
        let _ = handles.resume_item.set_text(&presentation.resume_label);
        let _ = handles.resume_item.set_enabled(presentation.can_resume);
        let _ = handles.finish_item.set_text(&presentation.finish_label);
        let _ = handles.finish_item.set_enabled(presentation.can_finish);
        let _ = handles
            .mini_timer_item
            .set_text(&presentation.mini_timer_label);
        let _ = handles
            .open_main_item
            .set_text(&presentation.open_main_label);
        let _ = handles
            .quick_actions_item
            .set_text(&presentation.quick_actions_label);
        let _ = handles.quit_item.set_text(&presentation.quit_label);
    }

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(presentation.tooltip.as_str()));
        let title = if presentation.menubar_title.is_empty() {
            None
        } else {
            Some(presentation.menubar_title.as_str())
        };
        let _ = tray.set_title(title);
    }
}

pub fn publish_session_change(app: &AppHandle, output: &DesktopSessionMutationOutput) {
    {
        let shell = app.state::<DesktopShellState>();
        let mut guard = shell.runtime.lock().expect("desktop runtime lock");
        guard.clock_cache = ActiveClockCache::from_snapshot(output.snapshot.clone());
    }
    refresh_tray_display(app);

    let payload = SessionStateChangedEvent {
        changed: output.changed,
        snapshot: output.snapshot.clone(),
        last_finished_task_id: output.last_finished_task_id.clone(),
    };
    let _ = app.emit(EVENT_SESSION_STATE_CHANGED, payload);
}

pub async fn sync_session_snapshot_from_db(app: &AppHandle, pool: &SqlitePool) {
    let authority = app.state::<SessionAuthorityState>();
    let _guard = authority.lock().await;
    let (now_millis, _) = now_utc_millis_and_iso();
    let Ok(data) = load_app_data_from_pool(pool).await else {
        return;
    };
    let Ok(snapshot) = build_session_snapshot(&data, now_millis) else {
        return;
    };

    {
        let shell = app.state::<DesktopShellState>();
        let mut guard = shell.runtime.lock().expect("desktop runtime lock");
        guard.clock_cache = ActiveClockCache::from_snapshot(snapshot.clone());
    }
    refresh_tray_display(app);

    let payload = SessionStateChangedEvent {
        changed: true,
        snapshot,
        last_finished_task_id: None,
    };
    let _ = app.emit(EVENT_SESSION_STATE_CHANGED, payload);
}

pub fn notify_setting_changed(app: &AppHandle, key: &str, value: &Value) {
    let mut needs_tray_refresh = false;
    let mut updated_locale: Option<String> = None;

    {
        let shell = app.state::<DesktopShellState>();
        let mut guard = shell.runtime.lock().expect("desktop runtime lock");
        match key {
            SETTING_LOCALE => {
                let locale = parse_locale_setting(Some(value.clone()));
                guard.locale = locale.clone();
                updated_locale = Some(locale);
                needs_tray_refresh = true;
            }
            SETTING_MINI_TIMER_ALWAYS_ON_TOP => {
                guard.mini_timer_always_on_top = parse_bool_setting(Some(value.clone()), false);
            }
            SETTING_CLOSE_TO_TRAY => {
                guard.close_to_tray = parse_bool_setting(Some(value.clone()), true);
            }
            SETTING_TRAY_SHOW_ACTIVITY_TITLE => {
                guard.tray_show_activity_title = parse_bool_setting(Some(value.clone()), false);
                needs_tray_refresh = true;
            }
            _ => {}
        }
    }

    if let Some(locale) = updated_locale {
        if let Some(window) = app.get_webview_window(MINI_TIMER_WINDOW_LABEL) {
            let _ = window.set_title(tray_strings(&locale).mini_window_title);
        }
    }

    if needs_tray_refresh {
        refresh_tray_display(app);
    }

    if matches!(
        key,
        SETTING_LOCALE
            | SETTING_THEME
            | SETTING_MINI_TIMER_ALWAYS_ON_TOP
            | SETTING_CLOSE_TO_TRAY
            | SETTING_TRAY_SHOW_ACTIVITY_TITLE
    ) {
        let _ = app.emit(
            EVENT_PREFERENCES_CHANGED,
            PreferenceChangeEvent {
                key: key.to_owned(),
                value: value.clone(),
            },
        );
    }
}

pub fn focus_main_window(app: &AppHandle, navigate_tab: Option<&str>) -> Result<(), String> {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return Err("Main window is unavailable.".to_owned());
    };
    window.show().map_err(|error| error.to_string())?;
    let _ = window.unminimize();
    window.set_focus().map_err(|error| error.to_string())?;
    if let Some(tab) = navigate_tab {
        let _ = window.emit(EVENT_NAVIGATE_TAB, tab);
    }
    Ok(())
}

fn open_or_focus_mini_timer(app: &AppHandle) -> Result<DesktopCapabilities, String> {
    let shell = app.state::<DesktopShellState>();

    if let Some(existing) = app.get_webview_window(MINI_TIMER_WINDOW_LABEL) {
        existing.show().map_err(|error| error.to_string())?;
        let _ = existing.unminimize();
        existing.set_focus().map_err(|error| error.to_string())?;
        refresh_tray_display(app);
        return Ok(shell.capabilities(true));
    }

    let (locale, always_on_top) = {
        let guard = shell.runtime.lock().expect("desktop runtime lock");
        (guard.locale.clone(), guard.mini_timer_always_on_top)
    };

    let window = WebviewWindowBuilder::new(
        app,
        MINI_TIMER_WINDOW_LABEL,
        WebviewUrl::App("index.html?surface=mini-timer".into()),
    )
    .title(tray_strings(&locale).mini_window_title)
    .inner_size(340.0, 212.0)
    .min_inner_size(260.0, 148.0)
    .resizable(true)
    .maximizable(false)
    .visible(true)
    .build()
    .map_err(|error| format!("Failed to open Mini Timer window: {error}"))?;

    if always_on_top {
        if let Err(error) = window.set_always_on_top(true) {
            log::warn!("Always-on-top unavailable on this platform: {error}");
            let mut guard = shell.runtime.lock().expect("desktop runtime lock");
            guard.always_on_top_supported = false;
            guard.always_on_top_unavailable_reason = Some(error.to_string());
            guard.mini_timer_always_on_top = false;
        }
    }

    refresh_tray_display(app);
    Ok(shell.capabilities(true))
}

pub fn quit_application(app: &AppHandle) {
    let shell = app.state::<DesktopShellState>();
    shell.mark_quitting();
    if let Some(mini) = app.get_webview_window(MINI_TIMER_WINDOW_LABEL) {
        let _ = mini.destroy();
    }
    if let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = main.destroy();
    }
    app.exit(0);
}

pub fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    let app = window.app_handle();
    let shell = app.state::<DesktopShellState>();

    match event {
        WindowEvent::CloseRequested { api, .. } => {
            let label = window.label();
            let is_quitting = shell.is_quitting();

            if label == MAIN_WINDOW_LABEL {
                let (tray_supported, close_to_tray) = {
                    let guard = shell.runtime.lock().expect("desktop runtime lock");
                    (guard.tray_supported, guard.close_to_tray)
                };
                match decide_main_window_close(is_quitting, tray_supported, close_to_tray) {
                    MainWindowCloseAction::HideToTray => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    MainWindowCloseAction::QuitApp => {
                        api.prevent_close();
                        quit_application(app);
                    }
                }
            } else if label == MINI_TIMER_WINDOW_LABEL {
                let tray_supported = {
                    let guard = shell.runtime.lock().expect("desktop runtime lock");
                    guard.tray_supported
                };
                let main_visible = app
                    .get_webview_window(MAIN_WINDOW_LABEL)
                    .and_then(|main| main.is_visible().ok())
                    .unwrap_or(false);

                if matches!(
                    decide_mini_window_close(is_quitting, tray_supported, main_visible),
                    MiniWindowCloseAction::CloseAndRestoreMain
                ) {
                    let _ = focus_main_window(app, None);
                }
            }
        }
        WindowEvent::Destroyed if window.label() == MINI_TIMER_WINDOW_LABEL => {
            refresh_tray_display(app);
        }
        _ => {}
    }
}

pub fn handle_run_event(app: &AppHandle, event: RunEvent) {
    match event {
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                let _ = focus_main_window(app, None);
            }
        }
        RunEvent::ExitRequested { .. } => {
            let shell = app.state::<DesktopShellState>();
            shell.mark_quitting();
            if let Some(mini) = app.get_webview_window(MINI_TIMER_WINDOW_LABEL) {
                let _ = mini.destroy();
            }
        }
        _ => {}
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusMainWindowRequest {
    #[serde(default)]
    pub navigate_tab: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleSettingRequest {
    pub enabled: bool,
}

#[tauri::command]
pub fn desktop_get_capabilities(
    app: AppHandle,
    shell: State<'_, DesktopShellState>,
) -> DesktopCapabilities {
    let mini_open = app.get_webview_window(MINI_TIMER_WINDOW_LABEL).is_some();
    shell.capabilities(mini_open)
}

#[tauri::command]
pub async fn desktop_open_mini_timer(app: AppHandle) -> Result<DesktopCapabilities, String> {
    // WebView2 creation deadlocks in a synchronous command or menu callback
    // on Windows. Only one worker may check and build the window at a time.
    let shell = app.state::<DesktopShellState>();
    let _opening = shell.mini_open_lock.lock().await;
    open_or_focus_mini_timer(&app)
}

#[tauri::command]
pub fn desktop_close_mini_timer(app: AppHandle) -> Result<DesktopCapabilities, String> {
    if let Some(mini) = app.get_webview_window(MINI_TIMER_WINDOW_LABEL) {
        mini.close().map_err(|error| error.to_string())?;
    }
    refresh_tray_display(&app);
    let shell = app.state::<DesktopShellState>();
    Ok(shell.capabilities(false))
}

#[tauri::command]
pub fn desktop_focus_main_window(
    app: AppHandle,
    request: Option<FocusMainWindowRequest>,
) -> Result<(), String> {
    let tab = request.and_then(|req| req.navigate_tab);
    focus_main_window(&app, tab.as_deref())
}

#[tauri::command]
pub async fn desktop_set_mini_timer_always_on_top(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    shell: State<'_, DesktopShellState>,
    request: ToggleSettingRequest,
) -> Result<DesktopCapabilities, String> {
    if let Some(mini) = app.get_webview_window(MINI_TIMER_WINDOW_LABEL) {
        if let Err(error) = mini.set_always_on_top(request.enabled) {
            let reason = error.to_string();
            let mut guard = shell.runtime.lock().expect("desktop runtime lock");
            guard.always_on_top_supported = false;
            guard.always_on_top_unavailable_reason = Some(reason.clone());
            guard.mini_timer_always_on_top = false;
            return Err(format!(
                "Always-on-top is not supported by this desktop environment: {reason}"
            ));
        }
    }

    let value = Value::Bool(request.enabled);
    set_setting_value(database.inner(), SETTING_MINI_TIMER_ALWAYS_ON_TOP, &value).await?;
    notify_setting_changed(&app, SETTING_MINI_TIMER_ALWAYS_ON_TOP, &value);
    let mini_open = app.get_webview_window(MINI_TIMER_WINDOW_LABEL).is_some();
    Ok(shell.capabilities(mini_open))
}

#[tauri::command]
pub async fn desktop_set_close_to_tray(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    shell: State<'_, DesktopShellState>,
    request: ToggleSettingRequest,
) -> Result<DesktopCapabilities, String> {
    let value = Value::Bool(request.enabled);
    set_setting_value(database.inner(), SETTING_CLOSE_TO_TRAY, &value).await?;
    notify_setting_changed(&app, SETTING_CLOSE_TO_TRAY, &value);
    let mini_open = app.get_webview_window(MINI_TIMER_WINDOW_LABEL).is_some();
    Ok(shell.capabilities(mini_open))
}

#[tauri::command]
pub async fn desktop_set_tray_show_activity_title(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    shell: State<'_, DesktopShellState>,
    request: ToggleSettingRequest,
) -> Result<DesktopCapabilities, String> {
    let value = Value::Bool(request.enabled);
    set_setting_value(database.inner(), SETTING_TRAY_SHOW_ACTIVITY_TITLE, &value).await?;
    notify_setting_changed(&app, SETTING_TRAY_SHOW_ACTIVITY_TITLE, &value);
    let mini_open = app.get_webview_window(MINI_TIMER_WINDOW_LABEL).is_some();
    Ok(shell.capabilities(mini_open))
}

#[tauri::command]
pub fn desktop_quit_app(app: AppHandle) {
    quit_application(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_running_snapshot() -> DesktopSessionSnapshot {
        DesktopSessionSnapshot {
            has_open_session: true,
            session_id: Some("sess-1".to_owned()),
            task_id: Some("task-1".to_owned()),
            plan_id: Some("plan-1".to_owned()),
            title: Some("Confidential Medical Review".to_owned()),
            date: Some("2026-01-05".to_owned()),
            status: "running".to_owned(),
            phase: "running".to_owned(),
            planned_minutes: Some(30),
            elapsed_seconds: 12 * 60 + 34,
            remaining_seconds: 17 * 60 + 26,
            overtime_seconds: 0,
            target_reached: false,
            started_at: Some("2026-01-05T09:00:00.000Z".to_owned()),
            paused_at: None,
            active_started_at: Some("2026-01-05T09:00:00.000Z".to_owned()),
            accumulated_millis: 0,
            prior_elapsed_millis: 0,
            now_millis: 1_767_604_354_000,
            clock_moved_backwards: false,
        }
    }

    #[test]
    fn tray_hides_sensitive_activity_titles_by_default_across_locales() {
        let snapshot = sample_running_snapshot();

        for locale in ["en", "ko", "ja"] {
            let presentation = format_tray_presentation(&snapshot, locale, false, false);
            assert!(
                !presentation.menubar_title.contains("Confidential"),
                "menubar title must never leak title in {locale}"
            );
            assert!(
                !presentation.tooltip.contains("Confidential"),
                "tooltip must hide activity title by default in {locale}"
            );
            assert!(
                !presentation.status_menu_label.contains("Confidential"),
                "status menu item must hide activity title by default in {locale}"
            );
            assert_eq!(presentation.menubar_title, "12:34");
            assert!(presentation.can_pause);
            assert!(!presentation.can_resume);
            assert!(presentation.can_finish);
        }
    }

    #[test]
    fn tray_quick_actions_entry_is_localized() {
        let snapshot = DesktopSessionSnapshot::idle(0);
        assert_eq!(
            format_tray_presentation(&snapshot, "en", false, false).quick_actions_label,
            "Quick Actions"
        );
        assert_eq!(
            format_tray_presentation(&snapshot, "ko", false, false).quick_actions_label,
            "빠른 작업"
        );
        assert_eq!(
            format_tray_presentation(&snapshot, "ja", false, false).quick_actions_label,
            "クイックアクション"
        );
    }

    #[test]
    fn tray_exposes_sanitized_title_only_when_explicitly_opted_in() {
        let mut snapshot = sample_running_snapshot();
        snapshot.title = Some("Deep\nWork\tSession".to_owned());

        let presentation = format_tray_presentation(&snapshot, "en", true, true);
        assert_eq!(presentation.menubar_title, "12:34");
        assert!(presentation.tooltip.contains("Deep Work Session"));
        assert!(presentation.status_menu_label.contains("Deep Work Session"));
        assert_eq!(presentation.mini_timer_label, "Show Mini Timer");
    }

    #[test]
    fn tray_formats_paused_overtime_and_idle_states_accurately() {
        let idle = DesktopSessionSnapshot::idle(0);
        let idle_pres = format_tray_presentation(&idle, "en", false, false);
        assert!(idle_pres.menubar_title.is_empty());
        assert!(!idle_pres.can_pause);
        assert!(!idle_pres.can_resume);
        assert!(!idle_pres.can_finish);

        let mut paused = sample_running_snapshot();
        paused.phase = "paused".to_owned();
        paused.status = "paused".to_owned();
        let paused_pres = format_tray_presentation(&paused, "ko", false, false);
        assert_eq!(paused_pres.menubar_title, "⏸ 12:34");
        assert!(!paused_pres.can_pause);
        assert!(paused_pres.can_resume);
        assert!(paused_pres.can_finish);

        let mut overtime = sample_running_snapshot();
        overtime.status = "overtime".to_owned();
        overtime.elapsed_seconds = 35 * 60 + 5;
        overtime.remaining_seconds = 0;
        overtime.overtime_seconds = 5 * 60 + 5;
        overtime.target_reached = true;
        let overtime_pres = format_tray_presentation(&overtime, "ja", false, false);
        assert_eq!(overtime_pres.menubar_title, "+05:05");
        assert!(overtime_pres.status_menu_label.contains("35:05"));
        assert!(overtime_pres.status_menu_label.contains("+05:05"));
    }

    #[test]
    fn close_window_and_quit_semantics_prevent_orphan_or_unreachable_windows() {
        // Tray supported + close_to_tray enabled -> hide main window
        assert_eq!(
            decide_main_window_close(false, true, true),
            MainWindowCloseAction::HideToTray
        );
        // Tray unsupported -> closing main window must quit cleanly (never hide to void)
        assert_eq!(
            decide_main_window_close(false, false, true),
            MainWindowCloseAction::QuitApp
        );
        // User opted out of close-to-tray -> quit cleanly
        assert_eq!(
            decide_main_window_close(false, true, false),
            MainWindowCloseAction::QuitApp
        );
        // Explicit quit always quits
        assert_eq!(
            decide_main_window_close(true, true, true),
            MainWindowCloseAction::QuitApp
        );

        // Mini timer close restores main only if tray is unsupported and main is hidden
        assert_eq!(
            decide_mini_window_close(false, true, false),
            MiniWindowCloseAction::CloseOnly
        );
        assert_eq!(
            decide_mini_window_close(false, false, false),
            MiniWindowCloseAction::CloseAndRestoreMain
        );
        assert_eq!(
            decide_mini_window_close(true, false, false),
            MiniWindowCloseAction::CloseOnly
        );
    }

    #[test]
    fn legacy_running_session_without_active_started_at_advances_tray_clock_into_overtime() {
        let mut legacy = sample_running_snapshot();
        legacy.active_started_at = None;
        legacy.started_at = Some("2026-01-05T09:00:00.000Z".to_owned());
        legacy.accumulated_millis = 0;
        legacy.elapsed_seconds = 0;
        legacy.remaining_seconds = 30 * 60;
        legacy.overtime_seconds = 0;
        legacy.target_reached = false;

        let cache = ActiveClockCache::from_snapshot(legacy);
        let mid_run = cache.project_at(parse_iso_millis("2026-01-05T09:12:34.000Z").unwrap());
        assert_eq!(mid_run.status, "running");
        assert_eq!(mid_run.elapsed_seconds, 12 * 60 + 34);
        assert_eq!(mid_run.remaining_seconds, 17 * 60 + 26);

        let overtime = cache.project_at(parse_iso_millis("2026-01-05T09:35:05.000Z").unwrap());
        assert_eq!(overtime.status, "overtime");
        assert!(overtime.target_reached);
        assert_eq!(overtime.elapsed_seconds, 35 * 60 + 5);
        assert_eq!(overtime.overtime_seconds, 5 * 60 + 5);
    }
}
