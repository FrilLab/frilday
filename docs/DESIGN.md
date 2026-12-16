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

Today is the entry point: active Session, executable Plans, planned/actual
time, then due reading, upcoming schedule and quick memo. Keep timer dominant
when active, and give other views space only when needed. Use desktop layout
and keyboard affordances, not an enlarged mobile screen. A sidebar and
contextual secondary area are options, not mandatory fixed geometry.

The Visual Timer has a clear 60-minute dial with minute ticks, large elapsed
digits, total hours and a distinct actual goal/remaining display. A 15-minute
goal is not a 60-minute goal. Overtime remains explicit and tracking continues
until the user finishes. Show ready/running/paused/target-reached/finished
states and accessible controls; use a stable screen reader announcement policy.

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

Review emphasizes planned time, actual time and variance in readable text,
with simple visual comparisons when helpful. Completion is secondary. No
opaque productivity score, social ranking or shame-based messaging.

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
