# FrilDay design principles

FrilDay applies [FrilLab functional minimalism](https://github.com/FrilLab/frillab/blob/main/DESIGN.md)
to a daily-use application, not to a copy of the organization website.
Function first: keep necessary capabilities and remove redundant controls.

## Visual system

- Neutral semantic surfaces, borders, spacing, alignment and typography.
  Avoid nested cards, gradients, ornamental shadows and decorative motion.
- Fril blue `#1186CE` and Fril yellow `#FFCD49` are identity colors; keep
  buttons and selected rows neutral. Use contrast-safe variants for text.
  Timer progress may use a restrained functional accent; never communicate
  running/paused/target reached by color alone.
- System fonts, tabular digits for time, readable Korean and English and
  existing supported locales. Equivalent hierarchy in light and dark mode.
- Contextual controls, visible keyboard focus, meaningful accessible names,
  reduced motion, responsive layouts and no unnecessary animation runtime.
  Reuse existing components; source-owned shadcn/ui patterns may be adopted
  where useful, not as a wholesale migration requirement.

## Desktop experience

Today is the entry point: the Visual Timer is the dominant visual element,
paired with compact daily task rows. A neutral tab bar directly below the date
switches between Today, Daily Reading, Journal, and Reminders, each using the
full workspace at a readable width. Sections stay mounted so unsaved drafts
survive tab changes. Use desktop layout and keyboard affordances, not an
enlarged mobile screen.

The timer can be minimized to a compact bar, and minimizes itself once a
finished Session is saved. The bar also appears on the other Today tabs while a
Session is open or just finished. It controls the same Session, and offers
marking the activity complete as a separate, explicit action.

The Visual Timer centers an enlarged 60-minute analog dial (approximately
260–344 logical pixels on comfortable desktop viewports, shrinking with window
height so its controls stay visible) with 60 minute ticks,
cardinal numerals, large tabular elapsed or remaining digits inside the dial,
the active activity name above, and pause/resume/finish controls below. The
60-minute dial remains visually and semantically distinct from the actual
activity goal (15m, 30m, 60m, 120m, custom, or open-ended with no target).
When an activity has no target duration, the same authoritative Session and
Visual Timer operate in stopwatch mode—displaying elapsed time without a
countdown, target percentage, target-reached notification, or fictitious
overtime. For targeted activities, overtime remains explicit and tracking
continues until the user finishes. Avoid redundant progress bars, explanatory
badges, and duplicated timer readouts. Use a stable screen reader announcement
policy.

Activity creation and editing dialogs include an explicit **No target duration**
checkbox beside the duration input (disabling duration input when checked) and
local-only smart activity title autocomplete sourced strictly from existing
Routines and local activity history. Suggestions support Unicode-aware
case-insensitive partial matching, recency/frequency ranking, keyboard
navigation, free-form titles, explicit linkage to an existing Routine by stable
Routine ID, or unlinked title-only reuse with editable prefilled duration/no-target
preferences—never silently creating or linking routines by display name alone.

Today's daily task list uses compact rows showing activity name, planned time,
actual time, and current status—without duplicated pause, resume, or finish
buttons on rows. Selecting a row exposes its valid execution actions through
the main Visual Timer while preserving the single authoritative Session.
Completion, memo, and date-specific plan adjustment remain independent
contextual controls; finishing a Session never marks a task complete.

Schedule uses a compact, persistent weekly date selector (Mon–Sun) defaulting
to the current local date, with direct weekday access, previous/current/next
week navigation, and month/date navigation. Only the selected day's detailed
schedule is rendered, eliminating repeated empty-day sections while preserving
all recurrence, imported calendar, one-off plan, and adjustment workflows.

Mini Timer, tray/menu bar and Quick Actions are optional convenience surfaces,
not new timers. Display actionable controls near the activity. Avoid exposing
private titles by default in native surfaces and notifications. Keep always-on-top
and global shortcuts opt-in; explain unsupported platform capabilities. The
global Quick Actions shortcut restores the main window and opens the existing
keyboard-accessible Command Palette.

## Daily life and review

Reading displays user-owned passages with a clear read acknowledgement.
Journal supports quick dated entries and linked session notes. Reminders
make due actions visible, with explicit snooze/reschedule/skip and no automatic
infinite backlog. Do not force all activities into timed Plans.

Review is a primary navigation destination organized into three sub-views—
**Overview**, **Routines**, and **History**—without duplicating analytics
navigation:

- **Overview** compares planned versus actual time across Day, Week, and Month
  periods using paired daily bar charts (Fril blue `#1186CE` for actual tracked
  time, Fril yellow `#FFCD49` for planned time), activity breakdowns, and
  associated Journal and Daily Reading records. Open-ended activities contribute
  to total actual time and breakdowns while keeping targeted actual time
  distinct from no-target actual time so target fulfillment is never inflated
  and open-ended time is presented neutrally. Unrecorded time remains distinct
  from zero-duration completion.
- **Routines** analyzes individual routines by stable Routine ID (preserving
  history across renames, archives, schedule adjustments, and goal changes).
  Line charts compare actual tracked duration (`#1186CE`) against historical
  occurrence-level planned targets (`#FFCD49`), with optional previous-period
  comparison as a neutral dashed line (disabled by default). Average duration
  and 24-hour daily time-investment ratio (`average minutes / 1440 × 100`,
  visualized in a compact circular ring) expose three explicit calculation
  bases—**Execution day**, **Scheduled day**, and **Calendar day**—alongside
  clear denominators, unavailable states for zero denominators, partial-period
  markers, and horizontal cross-routine comparison bars.
- **History** lists chronological date-based Session records alongside
  associated Journal, memo, and Daily Reading entries. A finished Session can
  be corrected there to a shorter time. The dialog shows the recorded and the
  corrected range side by side before saving, because the change cannot be
  undone.

All authoritative Review and Routine analytics calculations remain in
`frilday-core`. Completion remains secondary. No opaque productivity score,
gamification, social ranking or shame-based messaging.

## Forms in dialogs

A dialog that holds a form asks before it discards what was entered, whether it
is closed by a tap outside, Escape or its close button. The form's own **Cancel**
does not ask. Its buttons stay in view while the fields scroll.

## Mobile experience

Desktop ships first. React Native mobile prioritizes touch, safe areas,
native navigation and OS lifecycle. Share semantic tokens, terminology and
contracts, not identical layouts or speculative UI packages. Test accessibility
and privacy per platform. Desktop and Mobile are the only product clients.
Expose reminder permission, missed/delayed status and scheduling limitations
without requiring a network connection.

## Review checklist

- [ ] Every element supports a user task; no duplicated controls.
- [ ] Active timer and daily plans remain primary.
- [ ] Neutral surfaces and restrained brand accents; contrast checked.
- [ ] Light/dark, narrow/wide layouts, keyboard and reduced motion verified.
- [ ] No loss of existing controls, data or offline capability.
- [ ] Platform-specific behavior and limitations are documented.
