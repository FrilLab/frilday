//! Secrets in the operating system's credential store, and nowhere else.

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub use keyring::{Entry, Error};
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub use keyring_core::{Entry, Error};

const UNAVAILABLE: &str = "The operating system secure credential store is unavailable.";

/// The entry of one account. The secret is not read yet.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn entry(service: &str, account: &str) -> Result<Entry, Error> {
    Entry::new(service, account)
}

/// Linux keeps secrets in the Secret Service only. There is no fallback, so a
/// missing or locked service is an error instead of a secret that is lost at
/// the next restart. Items saved through `keyring` 3 are found by the same
/// service and account.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn entry(service: &str, account: &str) -> Result<Entry, Error> {
    use keyring_core::api::CredentialStoreApi;

    dbus_secret_service_keyring_store::Store::new()?.build(service, account, None)
}

/// Where one provider keeps its secret. Tests replace it.
pub trait SecretStore: Send + Sync {
    fn load(&self) -> Result<Option<String>, String>;
    fn save(&self, secret: &str) -> Result<(), String>;
    fn delete(&self) -> Result<(), String>;
}

pub struct SystemStore {
    pub service: &'static str,
    pub account: &'static str,
}

impl SystemStore {
    fn entry(&self) -> Result<Entry, String> {
        entry(self.service, self.account).map_err(|_| UNAVAILABLE.to_owned())
    }
}

impl SecretStore for SystemStore {
    fn load(&self) -> Result<Option<String>, String> {
        match self.entry()?.get_secret() {
            Ok(secret) => String::from_utf8(secret)
                .map(Some)
                .map_err(|_| UNAVAILABLE.to_owned()),
            Err(Error::NoEntry) => Ok(None),
            Err(_) => Err(UNAVAILABLE.to_owned()),
        }
    }

    /// Stored as bytes: Windows allows 2,560 of them, and a password would
    /// take two per character.
    fn save(&self, secret: &str) -> Result<(), String> {
        self.entry()?
            .set_secret(secret.as_bytes())
            .map_err(|_| UNAVAILABLE.to_owned())
    }

    fn delete(&self) -> Result<(), String> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(_) => Err(UNAVAILABLE.to_owned()),
        }
    }
}

#[cfg(test)]
#[derive(Default)]
pub struct MemoryStore(std::sync::Mutex<Option<String>>);

#[cfg(test)]
impl MemoryStore {
    pub fn with(secret: &str) -> Self {
        Self(std::sync::Mutex::new(Some(secret.to_owned())))
    }
}

#[cfg(test)]
impl SecretStore for MemoryStore {
    fn load(&self) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().clone())
    }

    fn save(&self, secret: &str) -> Result<(), String> {
        *self.0.lock().unwrap() = Some(secret.to_owned());
        Ok(())
    }

    fn delete(&self) -> Result<(), String> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

/// Needs a session bus with an unlocked Secret Service, so CI runs it by name.
#[cfg(all(test, target_os = "linux"))]
mod linux_tests {
    use super::*;

    const STORE: SystemStore = SystemStore {
        service: "com.frillab.frilday.test",
        account: "round-trip",
    };

    #[test]
    #[ignore = "needs a Secret Service"]
    fn secret_service_keeps_replaces_and_deletes_one_secret() {
        STORE.delete().unwrap();
        assert_eq!(STORE.load().unwrap(), None);
        STORE.save("first").unwrap();
        STORE.save("sécond").unwrap();
        assert_eq!(STORE.load().unwrap().as_deref(), Some("sécond"));
        STORE.delete().unwrap();
        assert_eq!(STORE.load().unwrap(), None);
    }

    #[test]
    #[ignore = "needs a session bus without a Secret Service"]
    fn a_missing_secret_service_is_an_error() {
        assert_eq!(STORE.load(), Err(UNAVAILABLE.to_owned()));
        assert_eq!(STORE.save("secret"), Err(UNAVAILABLE.to_owned()));
    }
}
