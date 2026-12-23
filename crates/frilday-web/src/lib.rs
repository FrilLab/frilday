//! WebAssembly bridge for the installable iPhone client.
//!
//! JavaScript owns only durable bytes and scheduling. Every rule runs here, on
//! the same contract the desktop adapter uses.

mod vault;

use wasm_bindgen::prelude::*;

pub use vault::Vault;

#[wasm_bindgen]
pub struct WebVault(Vault);

#[wasm_bindgen]
impl WebVault {
    /// Open the stored state, or an empty vault when nothing was stored yet.
    #[wasm_bindgen(constructor)]
    pub fn new(state: Option<String>) -> Result<WebVault, String> {
        Vault::open(state.as_deref()).map(WebVault)
    }

    /// Run one command. A failed command leaves the vault unchanged.
    pub fn dispatch(&mut self, command: &str, payload: &str) -> Result<String, String> {
        self.0.dispatch(command, payload)
    }

    /// Whether the last command changed state that must be stored.
    #[wasm_bindgen(js_name = isDirty)]
    pub fn is_dirty(&self) -> bool {
        self.0.is_dirty()
    }

    /// The complete state to store.
    pub fn snapshot(&mut self) -> Result<String, String> {
        self.0.snapshot()
    }
}
