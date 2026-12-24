//! Secrets in the operating system's credential store, and nowhere else.

use keyring::Entry;

const UNAVAILABLE: &str = "The operating system secure credential store is unavailable.";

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
        Entry::new(self.service, self.account).map_err(|_| UNAVAILABLE.to_owned())
    }
}

impl SecretStore for SystemStore {
    fn load(&self) -> Result<Option<String>, String> {
        match self.entry()?.get_secret() {
            Ok(secret) => String::from_utf8(secret)
                .map(Some)
                .map_err(|_| UNAVAILABLE.to_owned()),
            Err(keyring::Error::NoEntry) => Ok(None),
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
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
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
