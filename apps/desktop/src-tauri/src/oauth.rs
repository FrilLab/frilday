//! OAuth 2.0 for a public desktop client: PKCE and a loopback redirect.

use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::Rng;
use sha2::{Digest, Sha256};
use url::Url;

const CALLBACK_PATH: &str = "/oauth2/callback";
const CALLBACK_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallbackError {
    /// The provider reported an error, usually because the person cancelled.
    Cancelled,
    /// The provider returned neither a code nor an error.
    MissingCode,
    /// Nothing usable arrived in time.
    Failed,
}

/// One sign-in attempt, listening before the browser opens.
#[derive(Debug)]
pub struct Loopback {
    listener: TcpListener,
    state: String,
    pub code_verifier: String,
    pub redirect_uri: String,
}

impl Loopback {
    pub fn bind() -> std::io::Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let port = listener.local_addr()?.port();
        Ok(Self {
            listener,
            state: random_urlsafe_value(32),
            code_verifier: random_urlsafe_value(64),
            redirect_uri: format!("http://127.0.0.1:{port}{CALLBACK_PATH}"),
        })
    }

    /// The page to open, with `parameters` added to the PKCE request.
    pub fn authorization_url(
        &self,
        endpoint: &str,
        client_id: &str,
        parameters: &[(&str, &str)],
    ) -> Result<Url, url::ParseError> {
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(self.code_verifier.as_bytes()));
        let mut url = Url::parse(endpoint)?;
        url.query_pairs_mut()
            .extend_pairs([
                ("client_id", client_id),
                ("redirect_uri", self.redirect_uri.as_str()),
                ("response_type", "code"),
                ("code_challenge", challenge.as_str()),
                ("code_challenge_method", "S256"),
                ("state", self.state.as_str()),
            ])
            .extend_pairs(parameters);
        Ok(url)
    }

    /// Wait for the redirect. Blocks, so call it off the async runtime.
    pub fn wait(&self, provider_name: &str) -> Result<String, CallbackError> {
        self.wait_for(provider_name, CALLBACK_TIMEOUT)
    }

    fn wait_for(&self, provider_name: &str, timeout: Duration) -> Result<String, CallbackError> {
        self.listener
            .set_nonblocking(true)
            .map_err(|_| CallbackError::Failed)?;
        let deadline = Instant::now() + timeout;
        loop {
            match self.listener.accept() {
                Ok((mut stream, _)) => {
                    if let Some(result) = read_callback(&mut stream, &self.state, provider_name) {
                        return result;
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
                        return Err(CallbackError::Failed);
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(_) => return Err(CallbackError::Failed),
            }
        }
    }
}

fn random_urlsafe_value(byte_length: usize) -> String {
    let mut bytes = vec![0_u8; byte_length];
    rand::rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn respond(stream: &mut TcpStream, status: &str, message: &str) {
    let body = format!("<html><body>{message} You can close this tab.</body></html>");
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
}

/// None for anything that is not the expected redirect, such as a favicon
/// request or another local program.
fn read_callback(
    stream: &mut TcpStream,
    expected_state: &str,
    provider_name: &str,
) -> Option<Result<String, CallbackError>> {
    // macOS lets accepted sockets inherit the listener's non-blocking mode,
    // which would drop a redirect that arrives a moment after connecting.
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut buffer = [0_u8; 8192];
    let length = stream.read(&mut buffer).ok()?;
    let request = String::from_utf8_lossy(&buffer[..length]);
    let target = request
        .lines()
        .next()?
        .strip_prefix("GET ")?
        .split_whitespace()
        .next()?;
    let url = Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    if url.path() != CALLBACK_PATH {
        return None;
    }
    let parameter = |name: &str| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    if parameter("state").as_deref() != Some(expected_state) {
        respond(
            stream,
            "400 Bad Request",
            "Authorization could not be verified.",
        );
        return None;
    }
    if parameter("error").is_some() {
        respond(stream, "400 Bad Request", "Authorization was cancelled.");
        return Some(Err(CallbackError::Cancelled));
    }
    match parameter("code") {
        Some(code) if !code.is_empty() => {
            respond(
                stream,
                "200 OK",
                &format!("FrilDay connected to {provider_name}."),
            );
            Some(Ok(code))
        }
        _ => {
            respond(
                stream,
                "400 Bad Request",
                "No authorization code was returned.",
            );
            Some(Err(CallbackError::MissingCode))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Send a redirect in two parts, the way a slow browser might.
    fn visit(port: u16, target: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        std::thread::sleep(Duration::from_millis(120));
        stream
            .write_all(format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes())
            .unwrap();
        let mut response = String::new();
        let _ = stream.read_to_string(&mut response);
        response
    }

    fn callback(query: impl FnOnce(&str) -> Vec<String>) -> Result<String, CallbackError> {
        let loopback = Loopback::bind().unwrap();
        let port = loopback.listener.local_addr().unwrap().port();
        let targets = query(&loopback.state);
        let browser = std::thread::spawn(move || {
            targets
                .iter()
                .map(|target| visit(port, target))
                .collect::<Vec<_>>()
        });
        let result = loopback.wait_for("Test", Duration::from_secs(5));
        browser.join().unwrap();
        result
    }

    #[test]
    fn only_a_redirect_with_the_expected_state_is_accepted() {
        let code = callback(|state| {
            vec![
                "/favicon.ico".to_owned(),
                "/oauth2/callback?code=forged&state=wrong".to_owned(),
                format!("/oauth2/callback?code=real&state={state}"),
            ]
        });
        assert_eq!(code.as_deref(), Ok("real"));
    }

    #[test]
    fn cancelled_and_incomplete_redirects_are_reported() {
        let cancelled = callback(|state| {
            vec![format!(
                "/oauth2/callback?error=access_denied&state={state}"
            )]
        });
        assert_eq!(cancelled, Err(CallbackError::Cancelled));
        let empty = callback(|state| vec![format!("/oauth2/callback?state={state}")]);
        assert_eq!(empty, Err(CallbackError::MissingCode));
        let silent = Loopback::bind()
            .unwrap()
            .wait_for("Test", Duration::from_millis(10));
        assert_eq!(silent, Err(CallbackError::Failed));
    }
}
