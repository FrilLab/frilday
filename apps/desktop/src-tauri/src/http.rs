//! HTTP shared by calendar providers. All requests are made here in Rust; the
//! web view has no network access.

use std::time::Duration;

use reqwest::{redirect::Policy, Client, Response};

const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;

pub fn is_secure(url: &url::Url) -> bool {
    // Tests run their server on this machine without a certificate.
    url.scheme() == "https"
        || (cfg!(test) && url.scheme() == "http" && url.host_str() == Some("127.0.0.1"))
}

/// Redirects are never followed automatically, so a credential only goes
/// where the caller decided to send it.
pub fn client() -> Result<Client, reqwest::Error> {
    builder().https_only(true).build()
}

fn builder() -> reqwest::ClientBuilder {
    Client::builder()
        .user_agent("FrilDay/0.1")
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(60))
}

/// The whole body, or None when it is cut off or unreasonably large.
pub async fn read_body(mut response: Response) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > MAX_BODY_BYTES {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    Some(body)
}

#[cfg(test)]
pub mod mock {
    //! A tiny HTTP server for provider tests.

    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        sync::{Arc, Mutex},
    };

    // Only the loopback test servers speak plain HTTP.
    pub fn client() -> reqwest::Client {
        super::builder().no_proxy().build().unwrap()
    }

    #[derive(Debug, Clone)]
    pub struct Request {
        pub method: String,
        /// Path and query.
        pub target: String,
        pub headers: Vec<(String, String)>,
        pub body: String,
    }

    impl Request {
        pub fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.as_str())
        }
    }

    pub struct Reply {
        pub status: u16,
        pub headers: Vec<(&'static str, String)>,
        pub body: String,
    }

    impl Reply {
        pub fn new(status: u16, body: impl Into<String>) -> Self {
            Self {
                status,
                headers: Vec::new(),
                body: body.into(),
            }
        }
    }

    pub struct Server {
        /// `http://127.0.0.1:port`
        pub origin: String,
        requests: Arc<Mutex<Vec<Request>>>,
    }

    impl Server {
        /// The handler also receives the server's own origin, for links.
        pub fn start(handler: impl Fn(&str, &Request) -> Reply + Send + 'static) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let requests = Arc::new(Mutex::new(Vec::new()));
            let (seen, own_origin) = (Arc::clone(&requests), origin.clone());
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    let mut reader = BufReader::new(stream.unwrap());
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 {
                        continue;
                    }
                    let mut start = line.split_whitespace();
                    let mut request = Request {
                        method: start.next().unwrap().to_owned(),
                        target: start.next().unwrap().to_owned(),
                        headers: Vec::new(),
                        body: String::new(),
                    };
                    loop {
                        line.clear();
                        reader.read_line(&mut line).unwrap();
                        let Some((name, value)) = line.trim().split_once(':') else {
                            break;
                        };
                        request
                            .headers
                            .push((name.to_ascii_lowercase(), value.trim().to_owned()));
                    }
                    let length = request
                        .header("content-length")
                        .map_or(0, |value| value.parse().unwrap());
                    let mut body = vec![0; length];
                    reader.read_exact(&mut body).unwrap();
                    request.body = String::from_utf8(body).unwrap();
                    let reply = handler(&own_origin, &request);
                    seen.lock().unwrap().push(request);
                    let headers = reply
                        .headers
                        .iter()
                        .map(|(name, value)| format!("{name}: {value}\r\n"))
                        .collect::<String>();
                    let _ = reader.get_mut().write_all(
                        format!(
                            "HTTP/1.1 {} Test\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{}",
                            reply.status,
                            reply.body.len(),
                            reply.body
                        )
                        .as_bytes(),
                    );
                }
            });
            Self { origin, requests }
        }

        /// Requests since the last call.
        pub fn take_requests(&self) -> Vec<Request> {
            std::mem::take(&mut self.requests.lock().unwrap())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_client_rejects_plain_http_before_sending() {
        tauri::async_runtime::block_on(async {
            let server = mock::Server::start(|_, _| mock::Reply::new(200, ""));
            let error = client()
                .unwrap()
                .post(&server.origin)
                .send()
                .await
                .unwrap_err();
            assert!(error.is_builder());
            assert!(server.take_requests().is_empty());
        });
    }
}
