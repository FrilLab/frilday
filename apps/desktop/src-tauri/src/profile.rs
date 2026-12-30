//! A single SQLite writer across application launches, scoped to the profile.
//! The OS releases the lock after a crash. Never delete a lock file while
//! another process can have it open.
use std::{
    fs::{self, File, TryLockError},
    io,
    path::{Path, PathBuf},
    thread,
    time::Duration,
};

pub(crate) struct Profile {
    _lock: File,
    focus_request: PathBuf,
}

impl Profile {
    pub(crate) fn acquire(directory: &Path) -> io::Result<Option<Self>> {
        fs::create_dir_all(directory)?;
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(directory.join(".frilday.lock"))?;
        let focus_request = directory.join(".frilday.reopen");
        // An updater can start the new process just before the old one exits.
        for attempt in 0..=10 {
            match lock.try_lock() {
                Ok(()) => {
                    return Ok(Some(Self {
                        _lock: lock,
                        focus_request,
                    }))
                }
                Err(TryLockError::Error(error)) => return Err(error),
                Err(TryLockError::WouldBlock) if attempt < 10 => {
                    thread::sleep(Duration::from_millis(100));
                }
                Err(TryLockError::WouldBlock) => break,
            }
        }

        // No arguments, paths or commands pass between processes. The owner
        // only needs to know that its existing window should come forward.
        match File::create_new(focus_request) {
            Ok(_) => Ok(None),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub(crate) fn take_focus_request(&self) -> bool {
        self.focus_request.exists() && fs::remove_file(&self.focus_request).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_writer_per_profile_and_reopen_after_exit() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let owner = Profile::acquire(first.path()).unwrap().unwrap();
        let other = Profile::acquire(second.path()).unwrap().unwrap();
        assert!(Profile::acquire(first.path()).unwrap().is_none());
        assert!(!other.take_focus_request());
        assert!(owner.take_focus_request());
        assert!(!owner.take_focus_request());
        drop(owner);
        assert!(Profile::acquire(first.path()).unwrap().is_some());
    }
}
