//! Shared application contract between FrilDay clients and the domain core.
//!
//! This crate owns serialized shapes and the logic that maps them to
//! `frilday-core`. It does not know about SQLite, Tauri or a browser.

pub mod backup;
pub mod commands;
pub mod external_calendar;
pub mod ics;
pub mod records;
pub mod sessions;
pub mod zone;
