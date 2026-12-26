//! The web app (src/web/, DESIGN §4.3.3) over HTTP and its WebSocket, against the scripted fake
//! child (tests/fake-rpi.py). Requests carry what `tailscale serve` and a browser on the app's
//! own origin would send.

mod common;
use common::{free_port, test_exe};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::{mpsc, oneshot};
use zephyr::channel::{Channel, Inbound, Outbound};
use zephyr::config::Config;

const HOST: &str = "zephyr.test";
const ORIGIN: &str = "https://zephyr.test";
const LOGIN: &str = "owner@github";
const WAIT: Duration = Duration::from_secs(20);

/// A channel that feeds what a test says and keeps what the router sends on it.
struct Stub {
    name: &'static str,
    feed: tokio::sync::Mutex<mpsc::Receiver<Inbound>>,
    sent: mpsc::UnboundedSender<Outbound>,
}

impl Channel for Stub {
    fn name(&self) -> &str {
        self.name
    }
    async fn run(&self, tx: mpsc::Sender<Inbound>) -> anyhow::Result<()> {
        let mut feed = self.feed.lock().await;
        while let Some(m) = feed.recv().await {
            tx.send(m).await?;
        }
        std::future::pending().await
    }
    async fn send(&self, msg: &Outbound) -> anyhow::Result<()> {
        let _ = self.sent.send(msg.clone());
        Ok(())
    }
}

struct Gateway {
    home: PathBuf,
    port: u16,
    say: mpsc::Sender<Inbound>,
    sent: tokio::sync::Mutex<mpsc::UnboundedReceiver<Outbound>>,
    stop: oneshot::Sender<()>,
    task: tokio::task::JoinHandle<anyhow::Result<zephyr::router::Exit>>,
}

fn new_home(name: &str) -> PathBuf {
    let home = std::env::temp_dir().join(format!(
        "zephyr-web-{name}-{}-{}",
        std::process::id(),
        zephyr::unix_millis()
    ));
    std::fs::create_dir_all(&home).unwrap();
    home
}

fn start(name: &str) -> Gateway {
    start_in(&new_home(name), free_port(), "", |_| {})
}

/// A gateway on `home` whose web app answers as `zephyr.test` on `port`. `extra` is appended to
/// the config before `[web]`; `tweak` sets the fields no file sets.
fn start_in(home: &Path, port: u16, extra: &str, tweak: impl FnOnce(&mut Config)) -> Gateway {
    let path = home.join("zephyr.toml");
    std::fs::write(&path, format!(
        "rpi = {:?}\nhome = {home:?}\nagent_dir = {:?}\nmodel = \"fake/m1\"\n[owners]\nchat = [\"owner\"]\ndiscord = [\"owner\"]\n{extra}\n[web]\nhost = \"{HOST}\"\nport = {port}\n",
        concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fake-rpi.py"),
        home.join("agent"),
    ))
    .unwrap();
    let mut cfg = Config::load(&path).unwrap();
    cfg.tick = Duration::from_millis(200);
    // The test process is not a container under the network floor, which the web app needs.
    cfg.web_off_floor = true;
    tweak(&mut cfg);
    let (say, feed) = mpsc::channel(16);
    let (sent, got) = mpsc::unbounded_channel();
    let (stop, stopped) = oneshot::channel::<()>();
    let task = tokio::spawn(async move {
        let chat = Stub {
            name: "chat",
            feed: tokio::sync::Mutex::new(feed),
            sent: sent.clone(),
        };
        // Discord's rows are fed through chat's queue: the router reads the row's own channel.
        let discord = Stub {
            name: "discord",
            feed: tokio::sync::Mutex::new(mpsc::channel(1).1),
            sent,
        };
        zephyr::router::run(&cfg, &[chat, discord], async {
            let _ = stopped.await;
        })
        .await
    });
    Gateway {
        home: home.to_path_buf(),
        port,
        say,
        sent: tokio::sync::Mutex::new(got),
        stop,
        task,
    }
}

/// A connection to a listener of the gateway's, once it is up.
async fn listening(port: u16) -> tokio::net::TcpStream {
    for _ in 0..200 {
        if let Ok(stream) = tokio::net::TcpStream::connect(("127.0.0.1", port)).await {
            return stream;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("nothing ever listened on port {port}");
}

impl Gateway {
    /// Waits for the web listener to answer. An answer, not a connection: after a restart on
    /// the same port, a child another test forked may still hold the old listening socket for
    /// a moment, and the kernel completes connections to it that nothing will ever accept.
    async fn up(&self) {
        for _ in 0..200 {
            let get = self
                .req(reqwest::Method::GET, "/")
                .timeout(Duration::from_millis(500));
            if get.send().await.is_ok_and(|res| res.status() == 200) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the web listener never answered");
    }

    /// A request as the app's own page would send it through `tailscale serve`.
    fn req(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        reqwest::Client::new()
            .request(method, format!("http://127.0.0.1:{}{path}", self.port))
            .header("Host", HOST)
            .header("Origin", ORIGIN)
            .header("Tailscale-User-Login", LOGIN)
    }

    async fn get(&self, path: &str) -> reqwest::Response {
        self.req(reqwest::Method::GET, path).send().await.unwrap()
    }

    async fn shutdown(self) {
        let _ = self.stop.send(());
        self.task.await.unwrap().unwrap();
    }
}

const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self' wss://zephyr.test; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

#[tokio::test(flavor = "multi_thread")]
async fn the_files_carry_the_security_headers() {
    let gw = start("headers");
    gw.up().await;
    let res = gw.get("/").await;
    assert_eq!(res.status(), 200);
    let h = |name: &str| res.headers()[name].to_str().unwrap().to_string();
    assert_eq!(h("content-security-policy"), CSP);
    assert_eq!(h("x-frame-options"), "DENY");
    assert_eq!(h("x-content-type-options"), "nosniff");
    assert_eq!(h("referrer-policy"), "no-referrer");
    assert_eq!(h("cross-origin-opener-policy"), "same-origin");
    assert_eq!(h("cross-origin-resource-policy"), "same-origin");
    assert_eq!(h("cache-control"), "no-cache");
    assert_eq!(h("content-type"), "text/html; charset=utf-8");
    let etag = h("etag");
    // Each file's own: a build between two releases must not leave a browser on the old page.
    assert_eq!(etag.len(), 34, "{etag}");
    let page = etag;
    let etag = (gw.get("/app.js").await.headers()["etag"].to_str().unwrap()).to_string();
    assert_ne!(etag, page);
    assert!(res.text().await.unwrap().contains("/app.js"));

    let again = (gw.req(reqwest::Method::GET, "/app.js"))
        .header("If-None-Match", &etag)
        .send()
        .await
        .unwrap();
    assert_eq!(again.status(), 304);
    assert_eq!(again.headers()["content-security-policy"], CSP);
    for (path, kind) in [
        ("/app.js", "text/javascript; charset=utf-8"),
        ("/app.css", "text/css; charset=utf-8"),
        ("/sw.js", "text/javascript; charset=utf-8"),
        ("/manifest.webmanifest", "application/manifest+json"),
        ("/icon-192.png", "image/png"),
        ("/icon-512.png", "image/png"),
        // noVNC, for the Desktop screen: served by the app itself, under the same policy.
        ("/novnc/core/rfb.js", "text/javascript; charset=utf-8"),
        (
            "/novnc/vendor/pako/lib/zlib/inflate.js",
            "text/javascript; charset=utf-8",
        ),
        ("/novnc/LICENSE.txt", "text/plain; charset=utf-8"),
    ] {
        let res = gw.get(path).await;
        assert_eq!(res.status(), 200, "{path}");
        assert_eq!(res.headers()["content-type"], kind, "{path}");
        assert_eq!(res.headers()["content-security-policy"], CSP, "{path}");
    }
    let page = gw.get("/").await.text().await.unwrap();
    assert!(page.contains(r#"data-screen="desktop" hidden"#), "{page}");
    for path in ["/novnc/", "/novnc/core/", "/novnc/vendor/pako/README.md"] {
        assert_eq!(gw.get(path).await.status(), 404, "{path}");
    }
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn unknown_paths_hosts_and_callers_are_refused() {
    let gw = start("refused");
    gw.up().await;
    let res = gw.get("/nope").await;
    assert_eq!(res.status(), 404);
    assert_eq!(res.headers()["x-frame-options"], "DENY", "every response");
    assert_eq!(
        gw.get("/api/nope").await.headers()["cache-control"],
        "no-store"
    );
    assert_eq!(gw.get("/../zephyr.toml").await.status(), 404);

    let url = format!("http://127.0.0.1:{}/", gw.port);
    let client = reqwest::Client::new();
    let evil = (client.get(&url).header("Host", "evil.test"))
        .header("Tailscale-User-Login", LOGIN)
        .send()
        .await
        .unwrap();
    assert_eq!(evil.status(), 421);
    // Straight at the port, as a browser on the box or a funnel would arrive.
    let bare = client.get(&url).header("Host", HOST).send().await.unwrap();
    assert_eq!(bare.status(), 403);
    assert_eq!(
        bare.text().await.unwrap(),
        "open the app through tailscale serve"
    );
    gw.shutdown().await;
}

// ---- the WebSocket bridge ----

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use zephyr::store::Store;

fn b64(bytes: &[u8]) -> String {
    data_encoding::BASE64URL_NOPAD.encode(bytes)
}

fn sha256(bytes: &[u8]) -> [u8; 32] {
    let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
    digest.as_ref().try_into().unwrap()
}

impl Gateway {
    fn store(&self) -> Store {
        Store::open(&self.home.join("state.db")).unwrap()
    }

    /// A signed-in browser's cookie: a passkey named `name` and a session for it, written
    /// straight to the store.
    fn cookie(&self, name: &str) -> String {
        let store = self.store();
        let token = sha256(name.as_bytes());
        let passkey = store.add_passkey(name, name.as_bytes(), &[4; 65]).unwrap();
        store
            .add_web_session(&sha256(&token), passkey, zephyr::now())
            .unwrap();
        format!("__Host-zephyr={}", b64(&token))
    }

    /// Asks for the WebSocket as `host`, with these headers beside the handshake's own.
    async fn upgrade(&self, host: &str, headers: &[(&str, &str)]) -> Result<Ws, u16> {
        let mut req = format!("ws://{host}/api/ws").into_client_request().unwrap();
        for (name, value) in headers {
            let name: reqwest::header::HeaderName = name.parse().unwrap();
            req.headers_mut().insert(name, value.parse().unwrap());
        }
        let tcp = tokio::net::TcpStream::connect(("127.0.0.1", self.port))
            .await
            .unwrap();
        match tokio_tungstenite::client_async(req, tcp).await {
            Ok((sock, _)) => Ok(Ws {
                sock,
                next: 1,
                events: vec![],
            }),
            Err(WsError::Http(res)) => Err(res.status().as_u16()),
            Err(e) => panic!("the upgrade failed oddly: {e}"),
        }
    }

    /// The app's socket for a signed-in browser.
    async fn ws(&self, cookie: &str) -> Ws {
        let headers = [
            ("Origin", ORIGIN),
            ("Tailscale-User-Login", LOGIN),
            ("Cookie", cookie),
        ];
        self.upgrade(HOST, &headers)
            .await
            .expect("the socket opens")
    }
}

struct Ws {
    sock: tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
    next: u64,
    /// Frames that were not the answer being waited for, oldest first.
    events: Vec<Value>,
}

impl Ws {
    /// The next JSON frame; `None` once the socket is closed.
    async fn frame(&mut self) -> Option<Value> {
        loop {
            let next = tokio::time::timeout(WAIT, self.sock.next())
                .await
                .expect("a frame in time");
            match next {
                Some(Ok(Message::Text(text))) => return Some(serde_json::from_str(&text).unwrap()),
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => return None,
            }
        }
    }

    /// Calls a method and gives its whole answer frame; what arrives meanwhile is kept.
    async fn rpc(&mut self, method: &str, params: Value) -> Value {
        let id = self.next;
        self.next += 1;
        let req = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        self.sock
            .send(Message::Text(req.to_string()))
            .await
            .unwrap();
        loop {
            let frame = self
                .frame()
                .await
                .expect("an answer before the socket closes");
            if frame["id"] == id {
                return frame;
            }
            self.events.push(frame);
        }
    }

    /// Sends the owner's text as a prompt.
    async fn say(&mut self, text: &str) -> Value {
        let cmd = json!({"type": "prompt", "content": text});
        self.rpc("send", json!({"sessionId": "main", "command": cmd}))
            .await
    }

    /// The first event (kept or still to come) that `f` takes.
    async fn event(&mut self, f: impl Fn(&Value) -> bool) -> Value {
        if let Some(at) = self.events.iter().position(|e| f(&e["params"]["event"])) {
            return self.events.remove(at)["params"]["event"].take();
        }
        loop {
            let mut frame = self
                .frame()
                .await
                .expect("the event before the socket closes");
            if f(&frame["params"]["event"]) {
                return frame["params"]["event"].take();
            }
            self.events.push(frame);
        }
    }

    /// Waits for the server to close the socket.
    async fn closed(&mut self) {
        while self.frame().await.is_some() {}
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_socket_needs_a_cookie_origin_host_and_tailnet_header() {
    let gw = start("ws-checks");
    gw.up().await;
    let cookie = gw.cookie("phone");
    let (origin, login) = (("Origin", ORIGIN), ("Tailscale-User-Login", LOGIN));
    let cookie = ("Cookie", cookie.as_str());
    let no_cookie = gw.upgrade(HOST, &[origin, login]).await;
    assert_eq!(no_cookie.err(), Some(401));
    let wrong = (
        "Cookie",
        "__Host-zephyr=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    );
    assert_eq!(
        gw.upgrade(HOST, &[origin, login, wrong]).await.err(),
        Some(401)
    );
    let evil = ("Origin", "https://evil.test");
    assert_eq!(
        gw.upgrade(HOST, &[evil, login, cookie]).await.err(),
        Some(403)
    );
    assert_eq!(
        gw.upgrade(HOST, &[login, cookie]).await.err(),
        Some(403),
        "no Origin"
    );
    assert_eq!(
        gw.upgrade("evil.test", &[origin, login, cookie])
            .await
            .err(),
        Some(421)
    );
    assert_eq!(
        gw.upgrade(HOST, &[origin, cookie]).await.err(),
        Some(403),
        "no Tailscale header"
    );
    let mut ws = gw
        .upgrade(HOST, &[origin, login, cookie])
        .await
        .expect("all four");
    assert_eq!(ws.rpc("ping", json!({})).await["result"]["type"], "pong");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_web_send_is_a_web_row_and_its_reply_streams_back() {
    let gw = start("ws-send");
    gw.up().await;
    let mut ws = gw.ws(&gw.cookie("phone")).await;
    let hello = ws.rpc("zephyr.hello", json!({})).await;
    assert_eq!(hello["result"]["version"], env!("CARGO_PKG_VERSION"));
    let sub = ws.rpc("zephyr.subscribe", json!({})).await;
    assert_eq!(sub["result"]["status"], "subscribed");
    assert_eq!(ws.say("hi").await["result"]["status"], "sent");
    let done = ws
        .event(|e| e["type"] == "message_end" && e["message"]["role"] == "assistant")
        .await;
    assert!(done.to_string().contains("echo: [web #1] hi"), "{done}");
    let db = rusqlite::Connection::open(gw.home.join("state.db")).unwrap();
    let row: (String, String) = db
        .query_row("SELECT channel, sender FROM inbox", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(row, ("web".into(), "web".into()));
    // An open socket shows as the channel being connected, once the snapshot is next built.
    let status = ws
        .event(|e| {
            e["type"] == "zephyr_status"
                && e["snapshot"]["channels"]
                    .to_string()
                    .contains(r#"{"name":"web","state":"connected"}"#)
        })
        .await;
    assert_eq!(status["snapshot"]["session"], "main");
    // The queue is this channel's own to take back from.
    assert_eq!(
        ws.rpc("zephyr.dequeue", json!({})).await["result"]["texts"],
        json!([])
    );
    gw.shutdown().await;
}

impl Gateway {
    /// Sends a file as the app's "File" button does: its bytes the body, its name encoded.
    async fn upload(&self, cookie: &str, name: &str, body: Vec<u8>) -> (u16, Value) {
        let res = (self.req(reqwest::Method::POST, "/api/upload"))
            .header("Cookie", cookie)
            .header("Content-Type", "application/octet-stream")
            .header("X-Zephyr-Name", name)
            .body(body)
            .send()
            .await
            .unwrap();
        let status = res.status().as_u16();
        (status, res.json().await.unwrap_or(Value::Null))
    }
}

/// Writes a request head to the web port and, after it, `body` (all of it or a start).
async fn raw_upload(
    gw: &Gateway,
    cookie: &str,
    length: usize,
    body: &[u8],
) -> tokio::net::TcpStream {
    use tokio::io::AsyncWriteExt;
    let mut tcp = tokio::net::TcpStream::connect(("127.0.0.1", gw.port))
        .await
        .unwrap();
    let head = format!(
        "POST /api/upload HTTP/1.1\r\nHost: {HOST}\r\nOrigin: {ORIGIN}\r\n\
         Tailscale-User-Login: {LOGIN}\r\nCookie: {cookie}\r\nX-Zephyr-Name: a.pdf\r\n\
         Content-Type: application/octet-stream\r\nContent-Length: {length}\r\n\r\n"
    );
    tcp.write_all(head.as_bytes()).await.unwrap();
    tcp.write_all(body).await.unwrap();
    tcp
}

/// The status line of the answer on `tcp`.
async fn status_line(tcp: &mut tokio::net::TcpStream) -> String {
    use tokio::io::AsyncReadExt;
    let mut got = Vec::new();
    let mut buf = [0u8; 1024];
    while !got.windows(2).any(|w| w == b"\r\n") {
        let n = tokio::time::timeout(WAIT, tcp.read(&mut buf))
            .await
            .expect("an answer in time")
            .unwrap();
        assert!(n > 0, "closed with no answer");
        got.extend_from_slice(&buf[..n]);
    }
    let text = String::from_utf8_lossy(&got);
    text.lines().next().unwrap().to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_upload_is_saved_as_the_agent_and_answers_its_line() {
    let gw = start("upload");
    gw.up().await;
    let cookie = gw.cookie("phone");
    let inbox = gw.home.join("inbox");
    // An image: saved under a random name of its own, its line says to open it.
    let (status, answer) = gw
        .upload(&cookie, "my%20receipt.JPG", b"jpeg-bytes".to_vec())
        .await;
    assert_eq!(status, 200, "{answer}");
    let line = answer["line"].as_str().unwrap().to_string();
    let path = line
        .strip_prefix("[attached image: ")
        .and_then(|rest| rest.split_once(' '))
        .map(|(path, _)| PathBuf::from(path))
        .unwrap_or_else(|| panic!("{line}"));
    assert_eq!(path.parent(), Some(inbox.as_path()));
    let file = path.file_name().unwrap().to_string_lossy().to_string();
    assert!(
        file.starts_with("web-") && file.ends_with("-1.jpg") && file.len() == 26,
        "{file}"
    );
    assert!(
        line.ends_with(" (my receipt.JPG, image/jpeg, 1 KB); open it with read]"),
        "{line}"
    );
    assert_eq!(std::fs::read(&path).unwrap(), b"jpeg-bytes");
    // Audio is a plain file: never heard, no transcript in its line.
    let (status, answer) = gw.upload(&cookie, "note.ogg", b"ogg".to_vec()).await;
    assert_eq!(status, 200, "{answer}");
    let audio = answer["line"].as_str().unwrap();
    assert!(
        audio.starts_with(&format!("[attached file: {}/web-", inbox.display()))
            && audio.ends_with(".ogg (note.ogg, application/octet-stream, 1 KB)]"),
        "{audio}"
    );
    // A name that tries to leave the folder or break the line is only a name.
    let (_, answer) = gw.upload(&cookie, "..%2Fevil%0A.toml", b"x".to_vec()).await;
    let odd = answer["line"].as_str().unwrap();
    assert!(
        odd.starts_with(&format!("[attached file: {}/web-", inbox.display()))
            && odd.ends_with(".toml (evil.toml, application/octet-stream, 1 KB)]"),
        "{odd}"
    );
    assert_eq!(
        std::fs::read_dir(&inbox).unwrap().count(),
        3,
        "no .part left"
    );
    // No session: refused. Another origin, or a JSON body, never reaches the route.
    assert_eq!(gw.upload("", "a.pdf", b"x".to_vec()).await.0, 401);
    let other = (reqwest::Client::new())
        .post(format!("http://127.0.0.1:{}/api/upload", gw.port))
        .header("Host", HOST)
        .header("Origin", "https://evil.test")
        .header("Tailscale-User-Login", LOGIN)
        .header("Cookie", &cookie)
        .header("Content-Type", "application/octet-stream")
        .body("x")
        .send()
        .await
        .unwrap();
    assert_eq!(other.status(), 403);
    let as_json = (gw.req(reqwest::Method::POST, "/api/upload"))
        .header("Cookie", &cookie)
        .json(&json!({"line": "x"}))
        .send()
        .await
        .unwrap();
    assert_eq!(as_json.status(), 415);
    // The raw body is this route's alone.
    let elsewhere = (gw.req(reqwest::Method::POST, "/api/logout"))
        .header("Cookie", &cookie)
        .header("Content-Type", "application/octet-stream")
        .body("{}")
        .send()
        .await
        .unwrap();
    assert_eq!(elsewhere.status(), 415);
    // Over 25 MB: refused from its length, before a byte of it is read.
    let mut big = raw_upload(&gw, &cookie, 25 * 1024 * 1024 + 1, b"").await;
    assert!(status_line(&mut big).await.starts_with("HTTP/1.1 413"));
    // One at a time: while one is still arriving, the next is turned away.
    let mut first = raw_upload(&gw, &cookie, 10, b"12345").await;
    let until = std::time::Instant::now() + WAIT;
    while gw.upload(&cookie, "b.pdf", b"y".to_vec()).await.0 != 503 {
        assert!(
            std::time::Instant::now() < until,
            "a second upload was read"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    {
        use tokio::io::AsyncWriteExt;
        first.write_all(b"67890").await.unwrap();
    }
    assert!(status_line(&mut first).await.starts_with("HTTP/1.1 200"));
    // The line goes out as the owner's message, as anything typed: a row like any other.
    let mut ws = gw.ws(&cookie).await;
    ws.rpc("zephyr.subscribe", json!({})).await;
    ws.say(&format!("what is this?\n{line}")).await;
    let done = ws
        .event(|e| e["type"] == "message_end" && e["message"]["role"] == "assistant")
        .await;
    assert!(done.to_string().contains("[attached image: "), "{done}");
    let derived: Option<String> = rusqlite::Connection::open(gw.home.join("state.db"))
        .unwrap()
        .query_row("SELECT derived FROM inbox", [], |r| r.get(0))
        .unwrap();
    assert_eq!(derived, None);
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn slash_status_answers_on_web_only() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
    let home = new_home("ws-status");
    let (token, attach) = (home.join("tui.token"), free_port());
    std::fs::write(&token, "s3cret\n").unwrap();
    std::fs::set_permissions(&token, std::os::unix::fs::PermissionsExt::from_mode(0o600)).unwrap();
    let extra = format!("[attach]\nport = {attach}\ntoken_file = {token:?}\n");
    let gw = start_in(&home, free_port(), &extra, |_| {});
    gw.up().await;
    // A TUI, attached and subscribed.
    let tui = listening(attach).await;
    let (read, mut write) = tui.into_split();
    let mut lines = tokio::io::BufReader::new(read).lines();
    for (id, method, params) in [
        (1, "authenticate", json!({"token": "s3cret"})),
        (2, "zephyr.subscribe", json!({})),
    ] {
        let req = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        write
            .write_all(format!("{req}\n").as_bytes())
            .await
            .unwrap();
        loop {
            let line = lines.next_line().await.unwrap().unwrap();
            if serde_json::from_str::<Value>(&line).unwrap()["id"] == id {
                break;
            }
        }
    }
    let mut ws = gw.ws(&gw.cookie("phone")).await;
    ws.rpc("zephyr.subscribe", json!({})).await;
    ws.say("/status").await;
    let reply = ws.event(|e| e["type"] == "zephyr_reply").await;
    assert_eq!(
        (&reply["channel"], &reply["command"]),
        (&json!("web"), &json!("/status"))
    );
    assert!(
        reply["text"].as_str().unwrap().starts_with("agent: "),
        "{reply}"
    );
    // The TUI was sent nothing for it before the answer to its own next call.
    let req = json!({"jsonrpc": "2.0", "id": 3, "method": "ping", "params": {}});
    write
        .write_all(format!("{req}\n").as_bytes())
        .await
        .unwrap();
    loop {
        let line = lines.next_line().await.unwrap().unwrap();
        let frame: Value = serde_json::from_str(&line).unwrap();
        assert_ne!(frame["params"]["event"]["type"], "zephyr_reply", "{frame}");
        if frame["id"] == 3 {
            break;
        }
    }
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn methods_closed_to_the_web_app_answer_32601() {
    let gw = start("ws-closed");
    gw.up().await;
    let mut ws = gw.ws(&gw.cookie("phone")).await;
    for method in [
        "authenticate",
        "zephyr.challenge",
        "zephyr.prove",
        "start_session",
        "subscribe",
        "stop_session",
        "list_sessions",
        "zephyr.vault_put",
        "zephyr.vault_rm",
        "zephyr.vault_revoke",
        "zephyr.facts_put",
        "zephyr.facts_rm",
        "zephyr.sessions",
        "zephyr.login_providers",
        "zephyr.login_start",
        "zephyr.login_poll",
        "zephyr.login_input",
        "zephyr.login_cancel",
        "zephyr.nope",
    ] {
        let params = json!({"token": "x", "name": "n", "provider": "p"});
        let answer = ws.rpc(method, params).await;
        assert_eq!(answer["error"]["code"], -32601, "{method}: {answer}");
        assert_eq!(
            answer["error"]["message"], "not available in the web app",
            "{method}"
        );
    }
    for open in [
        "zephyr.settings",
        "zephyr.proposals",
        "zephyr.facts_list",
        "zephyr.vault_list",
        "zephyr.turns",
    ] {
        assert!(
            ws.rpc(open, json!({})).await["result"].is_object(),
            "{open}"
        );
    }
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fifth_socket_gets_503() {
    let gw = start("ws-five");
    gw.up().await;
    let cookie = gw.cookie("phone");
    let mut open = vec![];
    for _ in 0..4 {
        open.push(gw.ws(&cookie).await);
    }
    let headers = [
        ("Origin", ORIGIN),
        ("Tailscale-User-Login", LOGIN),
        ("Cookie", cookie.as_str()),
    ];
    assert_eq!(gw.upgrade(HOST, &headers).await.err(), Some(503));
    // A closed socket frees its place.
    let mut first = open.remove(0);
    first.sock.close(None).await.unwrap();
    first.closed().await;
    let mut fifth = loop {
        match gw.upgrade(HOST, &headers).await {
            Ok(ws) => break ws,
            Err(503) => tokio::task::yield_now().await, // the server has not seen the close yet
            Err(code) => panic!("{code}"),
        }
    };
    assert_eq!(fifth.rpc("ping", json!({})).await["result"]["type"], "pong");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_frame_over_1_mib_or_with_a_newline_closes_the_socket() {
    let gw = start("ws-frames");
    gw.up().await;
    let cookie = gw.cookie("phone");
    let mut big = gw.ws(&cookie).await;
    // The server closes mid-frame, so the send itself may fail.
    let _ = big.sock.send(Message::Text("x".repeat(2 << 20))).await;
    big.closed().await;
    let mut two = gw.ws(&cookie).await;
    two.sock.send(Message::Text("{}\n{}".into())).await.unwrap();
    two.closed().await;
    let mut binary = gw.ws(&cookie).await;
    binary
        .sock
        .send(Message::Binary(b"{}".to_vec()))
        .await
        .unwrap();
    binary.closed().await;
    // More than 60 requests in a minute.
    let mut busy = gw.ws(&cookie).await;
    for _ in 0..60 {
        assert_eq!(busy.rpc("ping", json!({})).await["result"]["type"], "pong");
    }
    let _ = busy.sock.send(Message::Text("{}".into())).await;
    busy.closed().await;
    gw.shutdown().await;
}

// ---- enrolment, sign-in and /web ----

use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};

/// A software authenticator: a P-256 key that answers `navigator.credentials` as a platform
/// passkey would, with user verification.
struct Authenticator {
    key: EcdsaKeyPair,
    rng: ring::rand::SystemRandom,
    id: Vec<u8>,
}

impl Authenticator {
    fn new(id: &str) -> Self {
        let rng = ring::rand::SystemRandom::new();
        let alg = &ECDSA_P256_SHA256_ASN1_SIGNING;
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(alg, &rng).unwrap();
        Self {
            key: EcdsaKeyPair::from_pkcs8(alg, pkcs8.as_ref(), &rng).unwrap(),
            rng,
            id: id.as_bytes().to_vec(),
        }
    }

    fn client_data(kind: &str, options: &Value) -> Vec<u8> {
        json!({"type": kind, "challenge": options["challenge"], "origin": ORIGIN, "crossOrigin": false})
            .to_string()
            .into_bytes()
    }

    /// rpIdHash, the flags (UP, UV, and AT for a registration) and a zero sign count.
    fn auth_data(flags: u8) -> Vec<u8> {
        let mut out = sha256(HOST.as_bytes()).to_vec();
        out.push(flags);
        out.extend_from_slice(&[0; 4]);
        out
    }

    /// What the page posts to `enrol/finish`, less `challengeId` and `name`.
    fn create(&self, options: &Value) -> Value {
        assert_eq!(options["rp"]["id"], HOST);
        assert_eq!(
            options["pubKeyCredParams"],
            json!([{"type": "public-key", "alg": -7}])
        );
        let mut auth = Self::auth_data(0x45);
        auth.extend_from_slice(&[0; 16]);
        auth.extend_from_slice(&(self.id.len() as u16).to_be_bytes());
        auth.extend_from_slice(&self.id);
        let mut spki = data_encoding::HEXLOWER
            .decode(b"3059301306072a8648ce3d020106082a8648ce3d030107034200")
            .unwrap();
        spki.extend_from_slice(self.key.public_key().as_ref());
        json!({"id": b64(&self.id), "clientDataJSON": b64(&Self::client_data("webauthn.create", options)),
            "authenticatorData": b64(&auth), "publicKey": b64(&spki), "alg": -7})
    }

    /// What the page posts to `login/finish`, or sends as an `assertion`.
    fn get(&self, options: &Value) -> Value {
        assert_eq!(options["rpId"], HOST);
        assert_eq!(options["userVerification"], "required");
        let client = Self::client_data("webauthn.get", options);
        let auth = Self::auth_data(0x05);
        let mut msg = auth.clone();
        msg.extend_from_slice(&sha256(&client));
        let signature = self.key.sign(&self.rng, &msg).unwrap();
        json!({"id": b64(&self.id), "clientDataJSON": b64(&client), "authenticatorData": b64(&auth),
            "signature": b64(signature.as_ref())})
    }
}

/// `value` with the fields of `more` added.
fn with(mut value: Value, more: Value) -> Value {
    for (k, v) in more.as_object().unwrap() {
        value[k] = v.clone();
    }
    value
}

const COOKIE_PATTERN: &str = "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000";

/// The `name=value` of a response's session cookie, after checking its attributes.
fn set_cookie(res: &reqwest::Response) -> String {
    let header = res.headers()["set-cookie"].to_str().unwrap();
    let (pair, attributes) = header.split_at(header.find(';').unwrap());
    assert_eq!(attributes, COOKIE_PATTERN);
    let token = pair
        .strip_prefix("__Host-zephyr=")
        .expect("the cookie's name");
    assert_eq!(
        data_encoding::BASE64URL_NOPAD
            .decode(token.as_bytes())
            .unwrap()
            .len(),
        32
    );
    pair.to_string()
}

impl Gateway {
    async fn say(&self, channel: &str, text: &str) {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let m = Inbound {
            channel: channel.into(),
            platform_msg_id: format!("m{n}"),
            sender: "owner".into(),
            text: text.into(),
            derived: None,
            sent_at: None,
        };
        self.say.send(m).await.unwrap();
    }

    /// The next thing sent on `channel` that `f` takes; others are dropped.
    async fn sent(&self, channel: &str, f: impl Fn(&str) -> bool) -> String {
        let mut sent = self.sent.lock().await;
        loop {
            let out = tokio::time::timeout(WAIT, sent.recv()).await;
            let out = out.expect("a reply in time").expect("the gateway runs");
            if out.channel == channel && f(&out.text) {
                return out.text;
            }
        }
    }

    async fn post(&self, path: &str, body: Value) -> reqwest::Response {
        self.req(reqwest::Method::POST, path)
            .json(&body)
            .send()
            .await
            .unwrap()
    }

    /// `/web enrol NAME` on chat, and the code its reply carries.
    async fn enrol_code(&self, name: &str) -> String {
        self.say("chat", &format!("/web enrol {name}")).await;
        let reply = self.sent("chat", |t| t.contains("#enrol=")).await;
        let expected = "[zephyr] open https://zephyr.test/#enrol=";
        assert!(reply.starts_with(expected), "{reply}");
        assert!(
            reply.ends_with(" on the phone within 10 min, or type the code there; it works once")
        );
        let code = &reply[expected.len()..expected.len() + 11];
        let ok = |c: char| c.is_ascii_uppercase() || ('2'..='7').contains(&c);
        assert!(
            code.len() == 11
                && code
                    .char_indices()
                    .all(|(i, c)| if i == 5 { c == '-' } else { ok(c) }),
            "{code}"
        );
        code.to_string()
    }

    /// Enrols `auth` as NAME with a fresh code, and gives the new session's cookie.
    async fn enrol(&self, name: &str, auth: &Authenticator) -> String {
        let code = self.enrol_code(name).await;
        let start: Value = self
            .post("/api/enrol/start", json!({"code": code}))
            .await
            .json()
            .await
            .unwrap();
        let body = with(
            auth.create(&start["publicKey"]),
            json!({"challengeId": start["challengeId"]}),
        );
        let done = self.post("/api/enrol/finish", body).await;
        assert_eq!(done.status(), 200);
        set_cookie(&done)
    }

    /// A sign-in with `auth`: the `login/finish` response.
    async fn login(&self, auth: &Authenticator) -> reqwest::Response {
        let start: Value = self
            .post("/api/login/start", json!({}))
            .await
            .json()
            .await
            .unwrap();
        let body = with(
            auth.get(&start["publicKey"]),
            json!({"challengeId": start["challengeId"]}),
        );
        self.post("/api/login/finish", body).await
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn enrolment_takes_a_code_once_and_says_so() {
    let gw = start("enrol");
    gw.up().await;
    // The owner the agent last answered is told of a new passkey.
    gw.say("chat", "hi").await;
    gw.sent("chat", |t| t.starts_with("echo:")).await;
    let code = gw.enrol_code("phone").await;
    let wrong = gw
        .post("/api/enrol/start", json!({"code": "AAAAA-AAAAA"}))
        .await;
    assert_eq!(wrong.status(), 403);
    assert_eq!(wrong.headers()["cache-control"], "no-store");
    let said: Value = wrong.json().await.unwrap();
    assert_eq!(
        said,
        json!({"error": "that code is wrong, used or expired"})
    );

    let start = gw.post("/api/enrol/start", json!({"code": code})).await;
    assert_eq!(start.status(), 200);
    let start: Value = start.json().await.unwrap();
    let options = &start["publicKey"];
    assert_eq!(options["rp"], json!({"id": HOST, "name": "zephyr"}));
    assert_eq!(options["user"]["name"], "zephyr owner");
    assert_eq!(b64_decode(&options["user"]["id"]).len(), 16);
    assert_eq!(b64_decode(&options["challenge"]).len(), 32);
    assert_eq!(
        options["authenticatorSelection"],
        json!({"residentKey": "required", "userVerification": "required"})
    );
    assert_eq!(
        (&options["attestation"], &options["timeout"]),
        (&json!("none"), &json!(120_000))
    );
    assert_eq!(options["excludeCredentials"], json!([]));

    let phone = Authenticator::new("phone-cred");
    let body = with(
        phone.create(options),
        json!({"challengeId": start["challengeId"]}),
    );
    let done = gw.post("/api/enrol/finish", body.clone()).await;
    assert_eq!(done.status(), 200);
    let cookie = set_cookie(&done);
    assert_eq!(
        done.json::<Value>().await.unwrap(),
        json!({"name": "phone"})
    );
    let notice = gw.sent("chat", |t| t.contains("passkey phone")).await;
    assert_eq!(
        notice,
        "[zephyr] passkey phone was added to the web app; /web rm phone removes it"
    );
    // The cookie is a session: the socket opens.
    let mut ws = gw.ws(&cookie).await;
    assert_eq!(ws.rpc("ping", json!({})).await["result"]["type"], "pong");

    // The code is used, and so is the ceremony.
    assert_eq!(
        gw.post("/api/enrol/start", json!({"code": code}))
            .await
            .status(),
        403
    );
    assert_eq!(gw.post("/api/enrol/finish", body).await.status(), 403);
    let store = gw.store();
    let keys = store.passkeys().unwrap();
    assert_eq!(
        (
            keys.len(),
            keys[0].name.as_str(),
            keys[0].cred_id.as_slice()
        ),
        (1, "phone", &b"phone-cred"[..])
    );
    assert_eq!(store.meta("web_enrol").unwrap(), None);
    // The next ceremony names the enrolled passkey, so a device does not enrol twice.
    let code = gw.enrol_code("ipad").await;
    let start: Value = gw
        .post("/api/enrol/start", json!({"code": code}))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(
        start["publicKey"]["excludeCredentials"],
        json!([{"type": "public-key", "id": b64(b"phone-cred")}])
    );
    gw.shutdown().await;
}

fn b64_decode(v: &Value) -> Vec<u8> {
    data_encoding::BASE64URL_NOPAD
        .decode(v.as_str().unwrap().as_bytes())
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_enrol_code_typed_in_lowercase_with_spaces_is_accepted() {
    let gw = start("enrol-typed");
    gw.up().await;
    let code = gw.enrol_code("phone").await;
    let typed = code.to_lowercase().replace('-', " ");
    assert_eq!(
        gw.post("/api/enrol/start", json!({"code": typed}))
            .await
            .status(),
        200
    );
    let spaced = format!("  {} - {}\n", &code[..5], &code[6..]);
    assert_eq!(
        gw.post("/api/enrol/start", json!({"code": spaced}))
            .await
            .status(),
        200
    );
    // One code, one passkey: of two ceremonies started with it, the second to finish fails.
    let (a, b) = (Authenticator::new("a"), Authenticator::new("b"));
    let mut bodies = vec![];
    for auth in [&a, &b] {
        let start: Value = gw
            .post("/api/enrol/start", json!({"code": code}))
            .await
            .json()
            .await
            .unwrap();
        bodies.push(with(
            auth.create(&start["publicKey"]),
            json!({"challengeId": start["challengeId"]}),
        ));
    }
    assert_eq!(
        gw.post("/api/enrol/finish", bodies.remove(0))
            .await
            .status(),
        200
    );
    assert_eq!(
        gw.post("/api/enrol/finish", bodies.remove(0))
            .await
            .status(),
        403
    );
    assert_eq!(gw.store().passkeys().unwrap().len(), 1);
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn five_failures_lock_sign_in_and_tell_the_owner() {
    let home = new_home("lockout");
    let gw = start_in(&home, free_port(), "", |cfg| {
        cfg.web_lockout = Duration::from_secs(1)
    });
    gw.up().await;
    gw.say("chat", "hi").await;
    gw.sent("chat", |t| t.starts_with("echo:")).await;
    let phone = Authenticator::new("phone-cred");
    let cookie = gw.enrol("phone", &phone).await;
    let mut ws = gw.ws(&cookie).await;
    // An unknown credential, a bad signature, a used challenge and a wrong code all count.
    let stranger = Authenticator::new("nobody");
    assert_eq!(gw.login(&stranger).await.status(), 403);
    let forged = Authenticator::new("phone-cred");
    assert_eq!(gw.login(&forged).await.status(), 403);
    let start: Value = gw
        .post("/api/login/start", json!({}))
        .await
        .json()
        .await
        .unwrap();
    let body = with(
        phone.get(&start["publicKey"]),
        json!({"challengeId": start["challengeId"]}),
    );
    assert_eq!(
        gw.post("/api/login/finish", body.clone()).await.status(),
        200
    );
    assert_eq!(
        gw.post("/api/login/finish", body).await.status(),
        403,
        "a used challenge"
    );
    assert_eq!(
        gw.post("/api/enrol/start", json!({"code": "AAAAA-AAAAA"}))
            .await
            .status(),
        403
    );
    assert_eq!(
        gw.post("/api/login/finish", json!({"challengeId": "c0"}))
            .await
            .status(),
        403
    );
    // Closed: both ceremonies, to the right passkey too.
    let closed = gw.post("/api/login/start", json!({})).await;
    assert_eq!(closed.status(), 429);
    let said = closed.json::<Value>().await.unwrap()["error"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(
        said.starts_with("sign-in is closed until ")
            && said.len() == "sign-in is closed until 00:00".len(),
        "{said}"
    );
    assert_eq!(
        gw.post("/api/enrol/start", json!({"code": "x"}))
            .await
            .status(),
        429
    );
    let notice = gw
        .sent("chat", |t| t.contains("failed passkey attempts"))
        .await;
    assert_eq!(
        notice,
        format!("[zephyr] 5 failed passkey attempts on the web app; {said}")
    );
    // An open session keeps working.
    assert_eq!(ws.rpc("ping", json!({})).await["result"]["type"], "pong");
    // It opens again by itself; refusals while closed did not use up the minute's requests.
    loop {
        let res = gw.post("/api/login/start", json!({})).await;
        if res.status() == 200 {
            break;
        }
        assert_eq!(res.status(), 429);
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(gw.login(&phone).await.status(), 200);
    // Told once: the next notice on chat is not a second lockout.
    gw.say("chat", "/web").await;
    let next = gw.sent("chat", |_| true).await;
    assert!(
        next.starts_with("[zephyr] web app https://zephyr.test · passkeys: phone (used "),
        "{next}"
    );
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn sign_in_with_a_passkey_sets_a_cookie_and_logout_ends_it() {
    let gw = start("login");
    gw.up().await;
    let phone = Authenticator::new("phone-cred");
    gw.enrol("phone", &phone).await;
    let start: Value = gw
        .post("/api/login/start", json!({}))
        .await
        .json()
        .await
        .unwrap();
    let options = &start["publicKey"];
    assert_eq!(b64_decode(&options["challenge"]).len(), 32);
    assert_eq!(
        (&options["timeout"], options.get("allowCredentials")),
        (&json!(120_000), None)
    );
    let body = with(
        phone.get(options),
        json!({"challengeId": start["challengeId"]}),
    );
    let done = gw.post("/api/login/finish", body).await;
    assert_eq!(done.status(), 200);
    let cookie = set_cookie(&done);
    assert!(gw.store().passkeys().unwrap()[0].last_used_at.is_some());
    assert_eq!(
        gw.store().web_sessions().unwrap().len(),
        2,
        "the enrolment's and this one"
    );

    let mut ws = gw.ws(&cookie).await;
    let out = gw
        .req(reqwest::Method::POST, "/api/logout")
        .header("Cookie", &cookie)
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(out.status(), 204);
    assert_eq!(
        out.headers()["set-cookie"],
        "__Host-zephyr=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0"
    );
    ws.closed().await;
    let headers = [
        ("Origin", ORIGIN),
        ("Tailscale-User-Login", LOGIN),
        ("Cookie", cookie.as_str()),
    ];
    assert_eq!(gw.upgrade(HOST, &headers).await.err(), Some(401));
    assert_eq!(
        gw.store().web_sessions().unwrap().len(),
        1,
        "only this session ended"
    );
    assert_eq!(
        gw.post("/api/logout", json!({})).await.status(),
        401,
        "no cookie"
    );
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn web_enrol_from_a_weak_channel_is_refused() {
    let gw = start("enrol-weak");
    gw.up().await;
    gw.say("discord", "/web enrol phone").await;
    let reply = gw.sent("discord", |_| true).await;
    assert_eq!(reply, "[zephyr] /web enrol needs tui or chat");
    assert_eq!(gw.store().meta("web_enrol").unwrap(), None);
    for (text, reply) in [
        ("/web enrol two words", "[zephyr] usage: /web | /web enrol [NAME] | /web rm NAME | /web signout"),
        ("/web enrol bad/name", "[zephyr] usage: /web | /web enrol [NAME] | /web rm NAME | /web signout"),
        ("/web nope", "[zephyr] usage: /web | /web enrol [NAME] | /web rm NAME | /web signout"),
        ("/web rm nope", "[zephyr] no passkey nope; /web lists them"),
        ("/web", "[zephyr] web app https://zephyr.test · passkeys: none · 0 sessions · push on 0 devices"),
    ] {
        gw.say("chat", text).await;
        assert_eq!(gw.sent("chat", |_| true).await, reply, "{text}");
    }
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_enrol_code_never_reaches_a_web_socket() {
    let gw = start("enrol-quiet");
    gw.up().await;
    let mut ws = gw.ws(&gw.cookie("phone")).await;
    ws.rpc("zephyr.subscribe", json!({})).await;
    gw.enrol_code("ipad").await;
    // Everything the socket was sent up to the answer of a later call of its own.
    ws.say("/status").await;
    ws.event(|e| e["type"] == "zephyr_reply" && e["command"] == "/status")
        .await;
    for frame in &ws.events {
        assert!(!frame.to_string().contains("enrol="), "{frame}");
    }
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn web_rm_closes_that_passkeys_socket_at_once() {
    let gw = start("rm");
    gw.up().await;
    let (mut phone, mut ipad) = (
        gw.ws(&gw.cookie("phone")).await,
        gw.ws(&gw.cookie("ipad")).await,
    );
    gw.store()
        .add_push("https://fcm.googleapis.com/x", &[4; 65], &[1; 16], 1)
        .unwrap();
    gw.say("discord", "/web rm phone").await;
    let reply = gw.sent("discord", |_| true).await;
    assert_eq!(
        reply,
        "[zephyr] removed passkey phone and its 1 sessions and pushes"
    );
    phone.closed().await;
    assert_eq!(ipad.rpc("ping", json!({})).await["result"]["type"], "pong");
    assert!(gw.store().pushes().unwrap().is_empty());
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn web_signout_ends_every_session() {
    let gw = start("signout");
    gw.up().await;
    let (mut phone, mut ipad) = (
        gw.ws(&gw.cookie("phone")).await,
        gw.ws(&gw.cookie("ipad")).await,
    );
    gw.say("chat", "/web signout").await;
    assert_eq!(
        gw.sent("chat", |_| true).await,
        "[zephyr] ended 2 web sessions"
    );
    phone.closed().await;
    ipad.closed().await;
    assert_eq!(gw.store().passkeys().unwrap().len(), 2, "the passkeys stay");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_guessing_routes_take_20_a_minute() {
    let gw = start("rate");
    gw.up().await;
    // A wrong code is an attempt; a sign-in merely started is not (it can guess nothing).
    for n in 0..4 {
        let wrong = gw.post("/api/enrol/start", json!({"code": "x"})).await;
        assert_eq!(wrong.status(), 403, "{n}");
        assert_eq!(gw.post("/api/login/start", json!({})).await.status(), 200);
    }
    // The fifth failure closes sign-in; here the lockout is what answers.
    let closed = gw.post("/api/enrol/start", json!({"code": "x"})).await;
    assert_eq!(closed.status(), 403);
    assert_eq!(gw.post("/api/login/start", json!({})).await.status(), 429);
    // The files and a signed-in browser's routes are not counted.
    assert_eq!(gw.get("/").await.status(), 200);
    let mut ws = gw.ws(&gw.cookie("phone")).await;
    assert_eq!(ws.rpc("ping", json!({})).await["result"]["type"], "pong");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn web_devices_lists_this_session() {
    let gw = start("devices");
    gw.up().await;
    let (phone, _ipad) = (gw.cookie("phone"), gw.cookie("ipad"));
    gw.store()
        .add_push("https://fcm.googleapis.com/x", &[4; 65], &[1; 16], 2)
        .unwrap();
    let mut ws = gw.ws(&phone).await;
    let devices = ws.rpc("zephyr.web_devices", json!({})).await["result"].take();
    let names = |list: &Value, key: &str| -> Vec<String> {
        (list.as_array().unwrap().iter())
            .map(|v| v[key].as_str().unwrap().to_string())
            .collect()
    };
    assert_eq!(names(&devices["passkeys"], "name"), ["phone", "ipad"]);
    assert!(
        devices["passkeys"][0]["created_at"].is_i64()
            && devices["passkeys"][0]["last_used_at"].is_null()
    );
    assert_eq!(names(&devices["sessions"], "passkey"), ["phone", "ipad"]);
    assert_eq!(
        (
            &devices["sessions"][0]["this"],
            &devices["sessions"][1]["this"]
        ),
        (&json!(true), &json!(false))
    );
    assert!(devices["sessions"][0]["seen_at"].is_i64());
    assert_eq!(names(&devices["push"], "passkey"), ["ipad"]);
    // Names and times only: no credential id, key, cookie hash or endpoint.
    let text = devices.to_string();
    assert!(
        !text.contains("fcm") && !text.contains("cred") && !text.contains("token"),
        "{text}"
    );
    gw.shutdown().await;
}

// ---- signed approvals and settings ----

use zephyr::store::{ActionKind, NewAction, Origin};

const SEND: &str = "himalaya message send --to a@x.org";

impl Gateway {
    /// Holds an action for the owner, as the gate stores one.
    fn hold(&self, kind: ActionKind, class: &str, payload: String) -> i64 {
        let action = NewAction {
            kind,
            class: class.into(),
            targets: vec!["a@x.org".into()],
            summary: format!("{class} to a@x.org"),
            reason: Some("trust me".into()),
            payload,
            secrets: vec![],
            origin: Origin {
                channel: "chat".into(),
                sender: "owner".into(),
                session: "main".into(),
                run: "main:1".into(),
                call_id: Some("c1".into()),
            },
            due_at: None,
        };
        self.store().hold_action(&action).unwrap()
    }

    /// Holds the `himalaya` send.
    fn hold_send(&self) -> i64 {
        let payload = zephyr::store::run_payload(&json!({"command": SEND}));
        self.hold(ActionKind::Run, "messages", payload)
    }

    fn status(&self, id: i64) -> String {
        let db = rusqlite::Connection::open(self.home.join("state.db")).unwrap();
        db.query_row("SELECT status FROM proposals WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .unwrap()
    }

    /// The commands started for approved actions: `(command, action)`.
    fn ran(&self) -> Vec<(String, i64)> {
        let db = rusqlite::Connection::open(self.home.join("state.db")).unwrap();
        let mut stmt = db
            .prepare("SELECT command, action FROM procs WHERE action IS NOT NULL ORDER BY id")
            .unwrap();
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        rows.map(Result::unwrap).collect()
    }
}

/// A gateway with approvals on, and a phone signed in with its own passkey.
async fn signed_in(name: &str, extra: &str) -> (Gateway, Authenticator, Ws) {
    let extra = format!("[approvals]\npreset = \"manual\"\n{extra}");
    let gw = start_in(&new_home(name), free_port(), &extra, |_| {});
    gw.up().await;
    let phone = Authenticator::new("phone-cred");
    let cookie = gw.enrol("phone", &phone).await;
    let ws = gw.ws(&cookie).await;
    (gw, phone, ws)
}

impl Ws {
    /// The hex SHA-256 of proposal `id`'s card, as the app hashes what it shows.
    async fn card_hash(&mut self, id: i64) -> String {
        let all = self.rpc("zephyr.proposals", json!({})).await;
        let list = all["result"]["proposals"].as_array().unwrap();
        // What is signed: the card without its countdown.
        let card = list.iter().find(|p| p["id"] == id).expect("it waits")["signed"]
            .as_str()
            .unwrap();
        data_encoding::HEXLOWER.encode(&sha256(card.as_bytes()))
    }

    /// Asks for a challenge for `op` and signs it: `{challengeId, assertion}`.
    async fn sign(&mut self, auth: &Authenticator, op: Value) -> Value {
        let answer = self.rpc("zephyr.web_challenge", op).await;
        let made = &answer["result"];
        assert!(made.is_object(), "{answer}");
        let options = &made["publicKey"];
        assert_eq!(b64_decode(&options["challenge"]).len(), 32);
        assert_eq!(options["timeout"], 120_000);
        json!({"challengeId": made["challengeId"], "assertion": auth.get(options)})
    }

    /// A signed `ok` (or `once`) on proposal `id`: the challenge for the card now, signed.
    async fn sign_decide(&mut self, auth: &Authenticator, id: i64, verb: &str) -> Value {
        let card = self.card_hash(id).await;
        let op = json!({"op": "decide", "id": id, "verb": verb, "card_sha256": card});
        with(self.sign(auth, op).await, json!({"id": id, "verb": verb}))
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unsigned_ok_or_a_changed_card_is_refused() {
    let (gw, phone, mut ws) = signed_in("sign-unsigned", "").await;
    let id = gw.hold_send();
    for verb in ["ok", "once"] {
        let answer = ws
            .rpc("zephyr.decide", json!({"id": id, "verb": verb}))
            .await;
        assert_eq!(answer["error"]["code"], -32602, "{answer}");
        assert_eq!(answer["error"]["message"], "approve with your passkey");
    }
    let op = |card: &str| json!({"op": "decide", "id": id, "verb": "ok", "card_sha256": card});
    let stale = data_encoding::HEXLOWER.encode(&sha256(b"x"));
    let answer = ws.rpc("zephyr.web_challenge", op(&stale)).await;
    assert_eq!(
        answer["error"]["message"], "the card changed; look at it again",
        "{answer}"
    );
    let other = json!({"op": "decide", "id": id + 1, "verb": "ok", "card_sha256": stale});
    let answer = ws.rpc("zephyr.web_challenge", other).await;
    assert_eq!(
        answer["error"]["message"],
        format!("no proposal #{} is waiting", id + 1)
    );
    for bad in [
        json!({"op": "decide", "id": id, "verb": "no", "card_sha256": stale}),
        json!({"op": "nope"}),
        json!({"op": "set", "key": "no.such.key", "value": "1"}),
    ] {
        assert_eq!(
            ws.rpc("zephyr.web_challenge", bad).await["error"]["code"],
            -32602
        );
    }
    // The challenge names this session's own passkey, and no other.
    let card = ws.card_hash(id).await;
    let made = ws.rpc("zephyr.web_challenge", op(&card)).await["result"].take();
    assert_eq!(
        made["publicKey"]["allowCredentials"],
        json!([{"type": "public-key", "id": b64(&phone.id)}])
    );
    assert_eq!(
        (
            &made["publicKey"]["rpId"],
            &made["publicKey"]["userVerification"]
        ),
        (&json!(HOST), &json!("required"))
    );
    assert_eq!((gw.status(id), gw.ran()), ("pending".to_string(), vec![]));
    // Refusing needs no signature.
    let no = ws
        .rpc("zephyr.decide", json!({"id": id, "verb": "no"}))
        .await;
    assert_eq!(no["result"]["ok"], true, "{no}");
    assert_eq!(gw.status(id), "dropped");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_signed_ok_runs_the_stored_command_and_is_audited_as_passkey() {
    let (gw, phone, mut ws) = signed_in("sign-ok", "").await;
    let id = gw.hold_send();
    let signed = ws.sign_decide(&phone, id, "ok").await;
    let done = ws.rpc("zephyr.decide", signed).await;
    assert_eq!(done["result"]["ok"], true, "{done}");
    assert!(
        done["result"]["text"]
            .as_str()
            .unwrap()
            .starts_with("[zephyr] approved #1"),
        "{done}"
    );
    assert_eq!(gw.ran(), [(SEND.to_string(), id)]);
    let audit = gw.store().audit_rows().unwrap();
    let row = (
        "web".to_string(),
        "passkey".to_string(),
        "#1 ok".to_string(),
        "signed".to_string(),
    );
    assert!(audit.contains(&row), "{audit:?}");
    assert!(gw.store().passkeys().unwrap()[0].last_used_at.is_some());
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_challenge_used_twice_is_refused() {
    let (gw, phone, mut ws) = signed_in("sign-twice", "").await;
    let (first, second) = (gw.hold_send(), gw.hold_send());
    let signed = ws.sign_decide(&phone, first, "ok").await;
    assert_eq!(
        ws.rpc("zephyr.decide", signed.clone()).await["result"]["ok"],
        true
    );
    let again = ws.rpc("zephyr.decide", signed).await;
    assert_eq!(
        again["error"]["message"], "that signature expired or was used; tap again",
        "{again}"
    );
    // A signature made by another passkey, or by this one for another challenge.
    let other = Authenticator::new("phone-cred");
    let forged = ws.sign_decide(&other, second, "ok").await;
    let answer = ws.rpc("zephyr.decide", forged).await;
    assert_eq!(
        answer["error"]["message"], "the passkey signature did not verify",
        "{answer}"
    );
    let one = ws.sign_decide(&phone, second, "ok").await;
    let two = ws.sign_decide(&phone, second, "ok").await;
    let mixed = with(one, json!({"assertion": two["assertion"]}));
    let answer = ws.rpc("zephyr.decide", mixed).await;
    assert_eq!(
        answer["error"]["message"], "the passkey signature did not verify",
        "{answer}"
    );
    // Another session cannot use this one's challenge, nor use it up.
    let mut ipad = gw.ws(&gw.cookie("ipad")).await;
    let answer = ipad.rpc("zephyr.decide", two.clone()).await;
    assert_eq!(
        answer["error"]["message"],
        "that signature expired or was used; tap again"
    );
    assert_eq!(
        (gw.status(second), gw.ran().len()),
        ("pending".to_string(), 1)
    );
    assert_eq!(ws.rpc("zephyr.decide", two).await["result"]["ok"], true);
    assert_eq!(gw.ran().len(), 2);
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_signature_for_one_proposal_does_not_approve_another() {
    let (gw, phone, mut ws) = signed_in("sign-other", "").await;
    let (first, second) = (gw.hold_send(), gw.hold_send());
    let signed = ws.sign_decide(&phone, first, "ok").await;
    let replayed = with(signed.clone(), json!({"id": second}));
    let answer = ws.rpc("zephyr.decide", replayed).await;
    assert_eq!(
        answer["error"]["message"], "that signature is for another request",
        "{answer}"
    );
    // Its challenge is used up, so the first waits too.
    let answer = ws.rpc("zephyr.decide", signed).await;
    assert_eq!(
        answer["error"]["message"],
        "that signature expired or was used; tap again"
    );
    // Nor does an `ok` signature approve `once`.
    let signed = ws.sign_decide(&phone, first, "ok").await;
    let answer = ws
        .rpc("zephyr.decide", with(signed, json!({"verb": "once"})))
        .await;
    assert_eq!(
        answer["error"]["message"],
        "that signature is for another request"
    );
    assert_eq!(
        (gw.status(first), gw.status(second)),
        ("pending".to_string(), "pending".to_string())
    );
    assert_eq!(gw.ran(), vec![]);
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_signature_is_refused_after_the_payload_changes() {
    let (gw, phone, mut ws) = signed_in("sign-changed", "").await;
    let id = gw.hold_send();
    let signed = ws.sign_decide(&phone, id, "ok").await;
    let db = rusqlite::Connection::open(gw.home.join("state.db")).unwrap();
    let swapped = r#"{"command":"himalaya message send --to b@x.org"}"#;
    db.execute(
        "UPDATE proposals SET payload = ?1 WHERE id = ?2",
        rusqlite::params![swapped, id],
    )
    .unwrap();
    let answer = ws.rpc("zephyr.decide", signed).await;
    assert_eq!(
        answer["result"],
        json!({"ok": false, "text": "[zephyr] the card changed; look at it again"}),
        "{answer}"
    );
    assert_eq!((gw.status(id), gw.ran()), ("pending".to_string(), vec![]));
    // The targets are read by `/ok` too, though the card may not show them.
    let signed = ws.sign_decide(&phone, id, "ok").await;
    db.execute(
        "UPDATE proposals SET targets = '[\"b@x.org\"]' WHERE id = ?1",
        [id],
    )
    .unwrap();
    let answer = ws.rpc("zephyr.decide", signed).await;
    assert_eq!(answer["result"]["ok"], false, "{answer}");
    assert_eq!((gw.status(id), gw.ran()), ("pending".to_string(), vec![]));
    let audit = gw.store().audit_rows().unwrap();
    assert!(audit.iter().all(|row| row.1 != "passkey"), "{audit:?}");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn with_money_strong_only_a_payment_needs_the_signature() {
    let strong = "strong_only = [\"loosen\", \"money\"]\n";
    let (gw, phone, mut ws) = signed_in("sign-money", strong).await;
    let payload = r#"{"server":"shop","tool":"pay","arguments":{"amount":5,"currency":"USD"}}"#;
    let id = gw.hold(ActionKind::Pass, "money", payload.into());
    let answer = ws
        .rpc("zephyr.decide", json!({"id": id, "verb": "ok"}))
        .await;
    assert_eq!(
        answer["error"]["message"], "approve with your passkey",
        "{answer}"
    );
    let signed = ws.sign_decide(&phone, id, "ok").await;
    let done = ws.rpc("zephyr.decide", signed).await;
    assert_eq!(done["result"]["ok"], true, "{done}");
    assert!(
        done["result"]["text"]
            .as_str()
            .unwrap()
            .starts_with("[zephyr] approved #1"),
        "{done}"
    );
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_strong_loosening_is_refused_unsigned_and_applied_signed() {
    let (gw, phone, mut ws) = signed_in("sign-set", "[budget]\ndaily_cost_usd = 5.0\n").await;
    let change = json!({"key": "budget.daily_cost_usd", "value": "8"});
    let unsigned = ws.rpc("zephyr.settings_set", change.clone()).await["result"].take();
    assert_eq!(unsigned["outcome"], "refused", "{unsigned}");
    assert_eq!(
        unsigned["reason"],
        "loosening budget.daily_cost_usd needs tui or chat or passkey"
    );
    let signed = ws
        .sign(&phone, with(change.clone(), json!({"op": "set"})))
        .await;
    let done = ws
        .rpc("zephyr.settings_set", with(signed, change.clone()))
        .await["result"]
        .take();
    assert_eq!(
        (&done["outcome"], &done["old"], &done["new"]),
        (&json!("changed"), &json!("5"), &json!("8")),
        "{done}"
    );
    let logged = gw
        .store()
        .last_setting_change("budget.daily_cost_usd")
        .unwrap()
        .unwrap();
    assert_eq!(
        (logged.actor.as_str(), logged.channel.as_deref()),
        ("owner", Some("passkey"))
    );
    // A signature for one value does not set another.
    let signed = ws
        .sign(
            &phone,
            json!({"op": "set", "key": "budget.daily_cost_usd", "value": "9"}),
        )
        .await;
    let other = with(
        signed,
        json!({"key": "budget.daily_cost_usd", "value": "900"}),
    );
    let answer = ws.rpc("zephyr.settings_set", other).await;
    assert_eq!(
        answer["error"]["message"], "that signature is for another request",
        "{answer}"
    );
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_signed_change_is_refused_when_the_value_moved() {
    let (gw, phone, mut ws) = signed_in("sign-moved", "").await;
    let change = json!({"key": "tasks.parallel", "value": "3"});
    let signed = ws
        .sign(&phone, with(change.clone(), json!({"op": "set"})))
        .await;
    gw.say("chat", "/set tasks.parallel 4").await;
    gw.sent("chat", |t| t.contains("tasks.parallel")).await;
    let done = ws.rpc("zephyr.settings_set", with(signed, change)).await["result"].take();
    assert_eq!(
        done,
        json!({"outcome": "refused", "reason": "tasks.parallel changed; look at it again"})
    );
    gw.shutdown().await;
}

// ---- Web Push ----

/// A stand-in for a push service: keeps each request, and answers with `status`.
struct PushService {
    origin: String,
    got: tokio::sync::Mutex<mpsc::UnboundedReceiver<(reqwest::header::HeaderMap, Vec<u8>)>>,
    status: std::sync::Arc<std::sync::atomic::AtomicU16>,
}

impl PushService {
    async fn start() -> Self {
        use http_body_util::BodyExt;
        use std::sync::atomic::{AtomicU16, Ordering};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let (tx, got) = mpsc::unbounded_channel();
        let status = std::sync::Arc::new(AtomicU16::new(201));
        let answer = status.clone();
        tokio::spawn(async move {
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let (tx, answer) = (tx.clone(), answer.clone());
                tokio::spawn(async move {
                    let svc = hyper::service::service_fn(
                        move |req: hyper::Request<hyper::body::Incoming>| {
                            let (tx, answer) = (tx.clone(), answer.clone());
                            async move {
                                let (head, body) = req.into_parts();
                                let body = body.collect().await.unwrap().to_bytes().to_vec();
                                // Its answer is the one set when it arrived: a test that sees
                                // this push and then changes `status` changes the next one only.
                                let status = answer.load(Ordering::Relaxed);
                                let _ = tx.send((head.headers, body));
                                let mut res = hyper::Response::new(http_body_util::Full::new(
                                    hyper::body::Bytes::new(),
                                ));
                                *res.status_mut() = hyper::StatusCode::from_u16(status).unwrap();
                                Ok::<_, std::convert::Infallible>(res)
                            }
                        },
                    );
                    let io = hyper_util::rt::TokioIo::new(stream);
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(io, svc)
                        .await;
                });
            }
        });
        Self {
            origin,
            got: tokio::sync::Mutex::new(got),
            status,
        }
    }

    /// The next push it was sent.
    async fn next(&self) -> (reqwest::header::HeaderMap, Vec<u8>) {
        let mut got = self.got.lock().await;
        tokio::time::timeout(WAIT, got.recv())
            .await
            .expect("a push in time")
            .unwrap()
    }
}

/// A browser's push subscription: a P-256 key of its own (OpenSSL's, so one key opens many
/// pushes and the ECDH is not ring's on both ends) and an auth secret.
struct Subscriber {
    key: openssl::ec::EcKey<openssl::pkey::Private>,
    auth: [u8; 16],
}

impl Subscriber {
    fn new() -> Self {
        let group = Self::group();
        let mut auth = [0; 16];
        openssl::rand::rand_bytes(&mut auth).unwrap();
        Self {
            key: openssl::ec::EcKey::generate(&group).unwrap(),
            auth,
        }
    }

    fn group() -> openssl::ec::EcGroup {
        openssl::ec::EcGroup::from_curve_name(openssl::nid::Nid::X9_62_PRIME256V1).unwrap()
    }

    fn public(&self) -> Vec<u8> {
        let mut ctx = openssl::bn::BigNumContext::new().unwrap();
        let form = openssl::ec::PointConversionForm::UNCOMPRESSED;
        self.key
            .public_key()
            .to_bytes(&Self::group(), form, &mut ctx)
            .unwrap()
    }

    /// What `pushManager.subscribe` gives the page to post.
    fn subscription(&self, endpoint: &str) -> Value {
        json!({"endpoint": endpoint, "keys": {"p256dh": b64(&self.public()), "auth": b64(&self.auth)}})
    }

    /// Opens a push body as the browser does: ECDH with the sender's key in the header.
    fn open(&self, body: &[u8]) -> Value {
        let (group, mut ctx) = (Self::group(), openssl::bn::BigNumContext::new().unwrap());
        assert!(body.len() <= 4096, "{}", body.len());
        let point = openssl::ec::EcPoint::from_bytes(&group, &body[21..86], &mut ctx).unwrap();
        let theirs = openssl::ec::EcKey::from_public_key(&group, &point).unwrap();
        let (ours, theirs) = (
            openssl::pkey::PKey::from_ec_key(self.key.clone()).unwrap(),
            openssl::pkey::PKey::from_ec_key(theirs).unwrap(),
        );
        let mut ecdh = openssl::derive::Deriver::new(&ours).unwrap();
        ecdh.set_peer(&theirs).unwrap();
        let secret = ecdh.derive_to_vec().unwrap();
        let plain = zephyr::web::push::decrypt(&secret, &self.public(), &self.auth, body);
        serde_json::from_slice(&plain.expect("it decrypts")).unwrap()
    }
}

/// A gateway that may push to `service`, a signed-in phone's cookie, and its subscription.
async fn pushing(name: &str, extra: &str, service: &PushService) -> (Gateway, String, Subscriber) {
    let extra = format!("[approvals]\npreset = \"manual\"\n{extra}");
    let origin = service.origin.clone();
    let gw = start_in(&new_home(name), free_port(), &extra, |cfg| {
        cfg.push_hosts = vec![origin];
        cfg.web_ping = Duration::from_millis(200);
    });
    gw.up().await;
    let cookie = gw.cookie("phone");
    let phone = Subscriber::new();
    let body = phone.subscription(&format!("{}/push/phone", service.origin));
    let res = gw
        .req(reqwest::Method::POST, "/api/push")
        .header("Cookie", &cookie)
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 204);
    (gw, cookie, phone)
}

/// The claims of a VAPID header's token, verified under its own `k`, and `k`.
fn vapid(header: &str) -> (Value, String) {
    let rest = header.strip_prefix("vapid t=").expect("a vapid header");
    let (token, k) = rest.split_once(", k=").unwrap();
    let (signed, signature) = token.rsplit_once('.').unwrap();
    let point = data_encoding::BASE64URL_NOPAD.decode(k.as_bytes()).unwrap();
    let signature = data_encoding::BASE64URL_NOPAD
        .decode(signature.as_bytes())
        .unwrap();
    ring::signature::UnparsedPublicKey::new(&ring::signature::ECDSA_P256_SHA256_FIXED, &point)
        .verify(signed.as_bytes(), &signature)
        .expect("the token verifies under k");
    let claims =
        data_encoding::BASE64URL_NOPAD.decode(signed.split_once('.').unwrap().1.as_bytes());
    (
        serde_json::from_slice(&claims.unwrap()).unwrap(),
        k.to_string(),
    )
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_card_is_pushed_encrypted_without_the_agents_reason() {
    let service = PushService::start().await;
    let (gw, cookie, phone) = pushing("push-card", "", &service).await;
    let key: Value = gw
        .req(reqwest::Method::GET, "/api/push/key")
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(gw.get("/api/push/key").await.status(), 401, "no cookie");
    let id = gw.hold_send();
    let (headers, body) = service.next().await;
    let h = |name: &str| headers[name].to_str().unwrap().to_string();
    assert_eq!(
        (h("urgency"), h("ttl")),
        ("high".to_string(), "86400".to_string())
    );
    assert_eq!(
        (h("content-encoding"), h("content-type")),
        (
            "aes128gcm".to_string(),
            "application/octet-stream".to_string()
        )
    );
    let (claims, k) = vapid(&h("authorization"));
    assert_eq!(claims["aud"], service.origin);
    assert_eq!(claims["sub"], "https://zephyr.test");
    let life = claims["exp"].as_i64().unwrap() - zephyr::now();
    assert!((43_000..=43_200).contains(&life), "{life}");
    assert_eq!(key, json!({ "key": k }), "the key the page subscribes with");
    let card = phone.open(&body);
    assert_eq!(card["kind"], "card");
    assert_eq!((&card["id"], &card["quick"]), (&json!(id), &json!(true)));
    assert_eq!(card["title"], "zephyr: approve #1");
    assert_eq!(card["body"], "messages: messages to a@x.org");
    assert!(!card.to_string().contains("trust me"), "{card}");
    // After a restart the card that is still waiting is not pushed again: the next push is
    // for the next card.
    let (home, port) = (gw.home.clone(), gw.port);
    gw.shutdown().await;
    let origin = service.origin.clone();
    let gw = start_in(&home, port, "[approvals]\npreset = \"manual\"\n", |cfg| {
        cfg.push_hosts = vec![origin]
    });
    gw.up().await;
    let next = gw.hold(ActionKind::Pass, "money", "{}".into());
    let card = phone.open(&service.next().await.1);
    assert_eq!(
        (&card["id"], &card["quick"]),
        (&json!(next), &json!(false)),
        "{card}"
    );
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_reply_is_pushed_only_while_no_socket_is_open() {
    let service = PushService::start().await;
    let (gw, cookie, phone) = pushing("push-reply", "", &service).await;
    let mut ws = gw.ws(&cookie).await;
    ws.rpc("zephyr.subscribe", json!({})).await;
    gw.store().notify("web", "web", "[zephyr] one").unwrap();
    let shown = ws.event(|e| e["type"] == "zephyr_reply").await;
    assert_eq!(shown["text"], "[zephyr] one");
    ws.sock.close(None).await.unwrap();
    ws.closed().await;
    gw.store().notify("web", "web", "[zephyr] two").unwrap();
    let (headers, body) = service.next().await;
    assert_eq!(
        phone.open(&body),
        json!({"kind": "reply", "body": "[zephyr] two"}),
        "the first push"
    );
    assert_eq!(headers["ttl"], "3600");
    assert_eq!(headers["urgency"], "normal");
    // Pushed once, though it still waits for a socket: the next push is the next row's.
    gw.store().notify("web", "web", &"3".repeat(500)).unwrap();
    assert_eq!(phone.open(&service.next().await.1)["body"], "3".repeat(120));
    // The rows are shown when a socket opens.
    let mut ws = gw.ws(&cookie).await;
    ws.rpc("zephyr.subscribe", json!({})).await;
    let shown = ws.event(|e| e["type"] == "zephyr_reply").await;
    assert_eq!(shown["text"], "[zephyr] two");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_that_stops_answering_pings_gets_the_reply_pushed() {
    let service = PushService::start().await;
    let (gw, cookie, phone) = pushing("push-frozen", "", &service).await;
    // The reply takes far longer than two ping intervals.
    std::fs::write(gw.home.join("slow"), "2").unwrap();
    let mut ws = gw.ws(&cookie).await;
    ws.rpc("zephyr.subscribe", json!({})).await;
    assert_eq!(ws.say("are you there").await["result"]["status"], "sent");
    // From here the socket is never read again, as on a phone that froze the page: no pong
    // goes back, so the server closes it and the reply is pushed rather than marked sent.
    let pushed = phone.open(&service.next().await.1);
    assert_eq!(
        pushed,
        json!({"kind": "reply", "body": "echo: [web #1] are you there"})
    );
    drop(ws);
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_410_drops_the_subscription() {
    let service = PushService::start().await;
    let (gw, _cookie, _phone) = pushing("push-gone", "", &service).await;
    service
        .status
        .store(500, std::sync::atomic::Ordering::Relaxed);
    gw.hold_send();
    service.next().await;
    service
        .status
        .store(410, std::sync::atomic::Ordering::Relaxed);
    gw.hold_send();
    service.next().await;
    // The 500 kept it; the 410 drops it, so the next card goes nowhere.
    for _ in 0..400 {
        if gw.store().pushes().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(gw.store().pushes().unwrap().is_empty());
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn push_decide_takes_ok_only_for_quick_messages() {
    let service = PushService::start().await;
    let strong = "strong_only = [\"loosen\", \"money\"]\n";
    let (gw, cookie, _phone) = pushing("push-decide", strong, &service).await;
    let decide = |id: i64, verb: &'static str| {
        let req = gw
            .req(reqwest::Method::POST, "/api/push/decide")
            .header("Cookie", &cookie);
        async move {
            req.json(&json!({"id": id, "verb": verb}))
                .send()
                .await
                .unwrap()
        }
    };
    let message = gw.hold_send();
    let done = decide(message, "ok").await;
    assert_eq!(done.status(), 200);
    let done: Value = done.json().await.unwrap();
    assert_eq!(done["ok"], true, "{done}");
    assert!(
        done["text"]
            .as_str()
            .unwrap()
            .starts_with("[zephyr] approved #1"),
        "{done}"
    );
    assert_eq!(gw.ran(), [(SEND.to_string(), message)]);

    let payload = r#"{"server":"shop","tool":"pay","arguments":{"amount":5,"currency":"USD"}}"#;
    let payment = gw.hold(ActionKind::Pass, "money", payload.into());
    let refused = decide(payment, "ok").await;
    assert_eq!(refused.status(), 409);
    assert_eq!(
        refused.json::<Value>().await.unwrap(),
        json!({"error": "open the app to approve this"})
    );
    assert_eq!(gw.status(payment), "pending");
    let denied = decide(payment, "no").await;
    assert_eq!(denied.status(), 200);
    assert_eq!(denied.json::<Value>().await.unwrap()["ok"], true);
    assert_eq!(gw.status(payment), "dropped");
    // Nothing waits under that id, an unknown verb, and no cookie.
    assert_eq!(decide(payment, "no").await.status(), 409);
    assert_eq!(decide(message, "once").await.status(), 409);
    assert_eq!(
        gw.post("/api/push/decide", json!({"id": 1, "verb": "no"}))
            .await
            .status(),
        401
    );
    // Ten a minute for a session.
    for _ in 0..5 {
        assert_eq!(decide(99, "no").await.status(), 409);
    }
    assert_eq!(decide(99, "no").await.status(), 429);
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_subscription_outside_the_allowlist_is_refused() {
    let service = PushService::start().await;
    let (gw, cookie, phone) = pushing("push-allow", "", &service).await;
    let post = |method: reqwest::Method, body: Value| {
        let req = gw.req(method, "/api/push").header("Cookie", &cookie);
        async move { req.json(&body).send().await.unwrap().status().as_u16() }
    };
    let (post_, delete) = (reqwest::Method::POST, reqwest::Method::DELETE);
    assert_eq!(
        post(post_.clone(), phone.subscription("https://evil.test/push")).await,
        400
    );
    assert_eq!(
        post(post_.clone(), phone.subscription("http://127.0.0.1:9/push")).await,
        400
    );
    let short = json!({"endpoint": "https://fcm.googleapis.com/fcm/send/x", "keys": {"p256dh": "BA", "auth": "AA"}});
    assert_eq!(
        post(post_.clone(), short).await,
        400,
        "keys of the wrong size"
    );
    assert_eq!(
        post(
            post_.clone(),
            phone.subscription("https://fcm.googleapis.com/fcm/send/x")
        )
        .await,
        204
    );
    assert_eq!(
        gw.post(
            "/api/push",
            phone.subscription("https://fcm.googleapis.com/fcm/send/y")
        )
        .await
        .status(),
        401
    );
    let saved: Vec<String> = gw
        .store()
        .pushes()
        .unwrap()
        .into_iter()
        .map(|p| p.endpoint)
        .collect();
    assert_eq!(
        saved,
        [
            format!("{}/push/phone", service.origin),
            "https://fcm.googleapis.com/fcm/send/x".to_string()
        ]
    );
    assert_eq!(
        post(
            delete,
            json!({"endpoint": "https://fcm.googleapis.com/fcm/send/x"})
        )
        .await,
        204
    );
    assert_eq!(gw.store().pushes().unwrap().len(), 1);
    // The eleventh device is refused.
    for n in 0..9 {
        let endpoint = format!("https://fcm.googleapis.com/fcm/send/{n}");
        assert_eq!(
            post(post_.clone(), phone.subscription(&endpoint)).await,
            204
        );
    }
    assert_eq!(
        post(
            post_,
            phone.subscription("https://fcm.googleapis.com/fcm/send/more")
        )
        .await,
        409
    );
    gw.shutdown().await;
}

// ---- review of 91d0c76..98a575b ----

impl Gateway {
    /// Has the agent propose `command` through its `gateway` tool, and gives the proposal's id.
    async fn proposed(&self, calls: &str) -> i64 {
        self.say("chat", calls).await;
        let card = self
            .sent("chat", |t| {
                t.contains("the agent proposes #") || t.contains("the agent asks to run")
            })
            .await;
        let at = card.find('#').expect("a number") + 1;
        let digits: String = card[at..]
            .chars()
            .take_while(char::is_ascii_digit)
            .collect();
        digits.parse().unwrap()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_signed_approval_of_a_strong_proposal_applies_it() {
    let (gw, phone, mut ws) = signed_in("sign-strong", "").await;
    // A loosening of a protected setting: only a strong channel may approve it.
    let id = gw
        .proposed(r#"[call gateway {"command": "/set approvals.messages auto"}] go"#)
        .await;
    let unsigned = ws
        .rpc("zephyr.decide", json!({"id": id, "verb": "ok"}))
        .await;
    assert_eq!(unsigned["error"]["message"], "approve with your passkey");
    let signed = ws.sign_decide(&phone, id, "ok").await;
    let done = ws.rpc("zephyr.decide", signed).await["result"].take();
    assert_eq!(done["ok"], true, "{done}");
    let text = done["text"].as_str().unwrap();
    assert!(
        text.contains("approvals.messages") && text.contains(" → auto"),
        "{text}"
    );
    let logged = gw
        .store()
        .last_setting_change("approvals.messages")
        .unwrap()
        .unwrap();
    assert_eq!(
        (logged.channel.as_deref(), logged.proposal),
        (Some("passkey"), Some(id))
    );
    let file = std::fs::read_to_string(gw.home.join("zephyr.toml")).unwrap();
    assert!(file.contains("messages = \"auto\""), "{file}");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_signed_approval_removes_a_private_fact() {
    let (gw, phone, mut ws) = signed_in("sign-fact", "").await;
    let calls = r#"[call gateway {"command": "/facts add pin digits 12345678"}] [call gateway {"command": "/facts rm pin"}] go"#;
    let id = gw.proposed(calls).await;
    const FACTS: &str = "zephyr.facts_list";
    assert_eq!(
        ws.rpc(FACTS, json!({})).await["result"]["facts"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let signed = ws.sign_decide(&phone, id, "ok").await;
    let done = ws.rpc("zephyr.decide", signed).await["result"].take();
    assert_eq!(done["ok"], true, "{done}");
    assert_eq!(
        ws.rpc(FACTS, json!({})).await["result"]["facts"],
        json!([]),
        "{done}"
    );
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn typed_approvals_on_web_are_refused() {
    let (gw, _phone, mut ws) = signed_in("typed-ok", "").await;
    ws.rpc("zephyr.subscribe", json!({})).await;
    let id = gw.hold_send();
    for typed in [
        // Every verb that approves, grants, adds or undoes, in each parser, aliases included.
        format!("/ok {id}"),
        format!("/ok {id} once"),
        format!("/ok #{id}"),
        "/vault grant login bank".to_string(),
        "/vault grant token gh git".to_string(),
        "/memory ok".to_string(),
        "/memory undo".to_string(),
        "/job ok 1".to_string(),
        "/job add n | * * * * * | p".to_string(),
        "/job run 1".to_string(),
        "/skill ok notes".to_string(),
        "/skills ok notes".to_string(),
        "/skill add notes".to_string(),
        "/skills add notes".to_string(),
        "/skill undo notes".to_string(),
        "/skills undo notes".to_string(),
        "/mcp ok notes".to_string(),
    ] {
        ws.say(&typed).await;
        let reply = ws
            .event(|e| e["type"] == "zephyr_reply" && e["command"] == typed.as_str())
            .await;
        let text = reply["text"].as_str().unwrap();
        assert!(
            text.starts_with("[zephyr] approve with your passkey"),
            "{typed}: {text}"
        );
    }
    assert_eq!((gw.status(id), gw.ran()), ("pending".to_string(), vec![]));
    // What only reads or takes away is answered as on any channel.
    for typed in [
        "/vault",
        "/vault revoke bank",
        "/memory diff",
        "/job list",
        "/job rm 9",
        "/skills",
        "/skill no notes",
        "/skill diff notes",
        "/mcp",
    ] {
        ws.say(typed).await;
        let reply = ws
            .event(|e| e["type"] == "zephyr_reply" && e["command"] == typed)
            .await;
        let text = reply["text"].as_str().unwrap();
        assert!(!text.contains("passkey"), "{typed}: {text}");
    }
    // Refusing takes nothing away from the check, so it is typed freely.
    ws.say(&format!("/no {id}")).await;
    let no = format!("/no {id}");
    ws.event(|e| e["type"] == "zephyr_reply" && e["command"] == no.as_str())
        .await;
    assert_eq!(gw.status(id), "dropped");
    // Elsewhere a typed /ok is what it always was.
    let other = gw.hold_send();
    gw.say("chat", &format!("/ok {other}")).await;
    gw.sent("chat", |t| {
        t.starts_with(&format!("[zephyr] approved #{other}"))
    })
    .await;
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_is_signed_holds_no_countdown() {
    let (gw, phone, mut ws) = signed_in("sign-countdown", "").await;
    let id = gw.hold_send();
    let all = ws.rpc("zephyr.proposals", json!({})).await;
    let p = &all["result"]["proposals"][0];
    let (card, signed) = (p["card"].as_str().unwrap(), p["signed"].as_str().unwrap());
    assert!(card.contains("expires in 24 h"), "{card}");
    assert!(
        !signed.contains("expires in") && signed.ends_with(&format!("/ok {id} · /no {id}")),
        "{signed}"
    );
    assert_eq!(signed.lines().count(), card.lines().count());
    // Signed with 24 h left, approved with 22 h left: the same text, so the same signature.
    let signature = ws.sign_decide(&phone, id, "ok").await;
    let db = rusqlite::Connection::open(gw.home.join("state.db")).unwrap();
    db.execute(
        "UPDATE proposals SET created_at = created_at - 7200 WHERE id = ?1",
        [id],
    )
    .unwrap();
    let later = ws.rpc("zephyr.proposals", json!({})).await;
    assert!(later["result"]["proposals"][0]["card"]
        .as_str()
        .unwrap()
        .contains("expires in 22 h"));
    let done = ws.rpc("zephyr.decide", signature).await["result"].take();
    assert_eq!(done["ok"], true, "{done}");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_button_the_router_refuses_is_not_a_success() {
    let service = PushService::start().await;
    let (gw, cookie, _phone) = pushing("push-refused", "", &service).await;
    let id = gw.hold_send();
    gw.say("chat", "/pause").await;
    gw.sent("chat", |t| t.contains("paused")).await;
    let res = (gw
        .req(reqwest::Method::POST, "/api/push/decide")
        .header("Cookie", &cookie))
    .json(&json!({"id": id, "verb": "ok"}))
    .send()
    .await
    .unwrap();
    assert_eq!(
        res.status(),
        409,
        "the service worker opens the app on a refusal"
    );
    let said: Value = res.json().await.unwrap();
    assert_eq!(said["ok"], false, "{said}");
    assert!(said["text"].as_str().unwrap().contains("paused"), "{said}");
    assert_eq!((gw.status(id), gw.ran()), ("pending".to_string(), vec![]));
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_flood_of_sign_in_starts_keeps_the_one_in_flight() {
    let gw = start("flood");
    gw.up().await;
    let phone = Authenticator::new("phone-cred");
    gw.enrol("phone", &phone).await;
    // The owner's phone is showing its passkey prompt.
    let start: Value = gw
        .post("/api/login/start", json!({}))
        .await
        .json()
        .await
        .unwrap();
    let mut refused = 0;
    for _ in 0..40 {
        let res = gw.post("/api/login/start", json!({})).await;
        match res.status().as_u16() {
            200 => {}
            429 => {
                refused += 1;
                let said: Value = res.json().await.unwrap();
                assert_eq!(
                    said,
                    json!({"error": "too many sign-ins are waiting; try again in two minutes"})
                );
            }
            other => panic!("{other}"),
        }
    }
    assert_eq!(refused, 25, "16 wait at once: the owner's and 15 more");
    // Starts that were never finished used up neither the owner's challenge nor the minute's
    // attempts, and closed nothing.
    let body = with(
        phone.get(&start["publicKey"]),
        json!({"challengeId": start["challengeId"]}),
    );
    let done = gw.post("/api/login/finish", body).await;
    assert_eq!(done.status(), 200);
    set_cookie(&done);
    // A new device's enrolment, proven by its code, is never the one turned away.
    let code = gw.enrol_code("ipad").await;
    assert_eq!(
        gw.post("/api/enrol/start", json!({"code": code}))
            .await
            .status(),
        200
    );
    // The attempts that can guess something still take 20 a minute.
    let mut over = 0;
    for _ in 0..20 {
        let res = gw
            .post("/api/login/finish", json!({"challengeId": "nope"}))
            .await;
        over += usize::from(res.status() == 429);
    }
    assert!(over > 0, "finishes are counted");
    gw.shutdown().await;
}

// ---- the activity tab (A4's zephyr.activity) ----

#[tokio::test(flavor = "multi_thread")]
async fn activity_is_open_on_web_and_pages() {
    let gw = start("activity");
    gw.up().await;
    let store = gw.store();
    for n in 0..3 {
        store
            .audit("main", "bash", &format!("ls {n}"), "started")
            .unwrap();
    }
    store
        .remember_targets("messages", &["bob@x.org".into()])
        .unwrap();
    let mut ws = gw.ws(&gw.cookie("phone")).await;
    let first = ws
        .rpc("zephyr.activity", json!({"kind": "tool", "limit": 1}))
        .await["result"]
        .take();
    let entries = first["entries"].as_array().expect("entries");
    assert_eq!(entries.len(), 1, "{first}");
    assert!(
        entries[0]["line"]
            .as_str()
            .is_some_and(|l| l.contains("ls 2")),
        "{first}"
    );
    assert!(first["next"].is_string(), "more remain: {first}");
    let older = json!({"kind": "tool", "limit": 5, "before": first["next"]});
    let second = ws.rpc("zephyr.activity", older).await["result"].take();
    let lines: Vec<&str> = (second["entries"].as_array().unwrap().iter())
        .map(|e| e["line"].as_str().unwrap())
        .collect();
    assert!(
        lines.len() == 2 && lines[0].contains("ls 1") && lines[1].contains("ls 0"),
        "{second}"
    );
    assert!(second["next"].is_null());
    let bad = ws.rpc("zephyr.activity", json!({"limit": 0})).await;
    assert_eq!(bad["error"]["code"], -32602, "{bad}");

    // The grants, each with the command that takes it back.
    let grants = ws.rpc("zephyr.activity", json!({"kind": "grants"})).await["result"].take();
    assert!(grants["since"].is_null());
    let grant = &grants["entries"][0];
    assert_eq!(
        (&grant["kind"], &grant["revoke"]),
        (&json!("grant"), &json!("/approvals forget 1"))
    );
    // A revoke only takes away, so the app sends it as the owner's own command, on the cookie.
    ws.rpc("zephyr.subscribe", json!({})).await;
    ws.say("/approvals forget 1").await;
    ws.event(|e| e["type"] == "zephyr_reply" && e["command"] == "/approvals forget 1")
        .await;
    let grants = ws.rpc("zephyr.activity", json!({"kind": "grants"})).await["result"].take();
    assert_eq!(grants["entries"], json!([]), "{grants}");
    gw.shutdown().await;
}

// ---- on top of the goals and memory lane ----

#[tokio::test(flavor = "multi_thread")]
async fn a_message_typed_in_the_app_is_the_owners_and_keeps_the_conversation_clean() {
    let gw = start("web-owner-row");
    gw.up().await;
    let mut ws = gw.ws(&gw.cookie("phone")).await;
    ws.rpc("zephyr.subscribe", json!({})).await;
    ws.say("hi").await;
    ws.event(|e| e["type"] == "message_end" && e["message"]["role"] == "assistant")
        .await;
    ws.event(|e| e["type"] == "agent_settled").await;
    let db = rusqlite::Connection::open(gw.home.join("state.db")).unwrap();
    let row: (String, i64) = db
        .query_row("SELECT channel, owner FROM inbox", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(
        row,
        ("web".to_string(), 1),
        "written by the router for the owner on web"
    );
    // So it does not count as text from elsewhere: the conversation is still the owner's own.
    let origin = gw.store().session_origin("main").unwrap();
    assert_eq!(origin, zephyr::store::SessionOrigin::Clean);
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn memory_auto_is_turned_on_only_with_the_passkey() {
    let (gw, phone, mut ws) = signed_in("sign-memory-auto", "").await;
    let change = json!({"key": "memory.auto", "value": "owner"});
    let unsigned = ws.rpc("zephyr.settings_set", change.clone()).await["result"].take();
    assert_eq!(unsigned["outcome"], "refused", "{unsigned}");
    assert_eq!(
        unsigned["reason"],
        "loosening memory.auto needs tui or chat or passkey"
    );
    // As the app lists it: a strong choice, so its row is saved with the passkey.
    let all = ws.rpc("zephyr.settings", json!({})).await["result"].take();
    let rows = all["sections"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|s| s["settings"].as_array().unwrap());
    let row = rows
        .clone()
        .find(|r| r["key"] == "memory.auto")
        .expect("listed")
        .clone();
    assert_eq!(
        (&row["strong"], &row["value"]),
        (&json!(true), &json!("off")),
        "{row}"
    );
    assert_eq!(row["kind"]["options"], json!(["off", "owner"]), "{row}");
    let signed = ws
        .sign(&phone, with(change.clone(), json!({"op": "set"})))
        .await;
    let done = ws.rpc("zephyr.settings_set", with(signed, change)).await["result"].take();
    assert_eq!(
        (&done["outcome"], &done["new"]),
        (&json!("changed"), &json!("owner")),
        "{done}"
    );
    let logged = gw
        .store()
        .last_setting_change("memory.auto")
        .unwrap()
        .unwrap();
    assert_eq!(logged.channel.as_deref(), Some("passkey"));
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn goals_are_read_on_web_and_changed_by_command() {
    let gw = start("goals");
    gw.up().await;
    let mut ws = gw.ws(&gw.cookie("phone")).await;
    ws.rpc("zephyr.subscribe", json!({})).await;
    assert_eq!(
        ws.rpc("zephyr.goals", json!({})).await["result"],
        json!({"goals": []})
    );
    // `/goal` is not a strong setting: it is the owner's own command, on the cookie.
    ws.say("/goal add ship W").await;
    let reply = ws
        .event(|e| e["type"] == "zephyr_reply" && e["command"] == "/goal add ship W")
        .await;
    assert_eq!(reply["channel"], "web");
    assert!(
        reply["text"]
            .as_str()
            .unwrap()
            .starts_with("[zephyr] goal 1 set"),
        "{reply}"
    );
    let goals = ws.rpc("zephyr.goals", json!({})).await["result"].take();
    assert_eq!(
        goals,
        json!({"goals": [{"n": 1, "text": "ship W", "done": false}]})
    );
    ws.say("/goal done 1").await;
    ws.event(|e| e["type"] == "zephyr_reply" && e["command"] == "/goal done 1")
        .await;
    let goals = ws.rpc("zephyr.goals", json!({})).await["result"].take();
    assert_eq!(
        goals,
        json!({"goals": [{"n": null, "text": "ship W", "done": true}]})
    );
    gw.shutdown().await;
}

// ---- review of PR #43 ----

#[tokio::test(flavor = "multi_thread")]
async fn a_command_proposals_signed_text_is_its_whole_command() {
    let (gw, phone, mut ws) = signed_in("sign-whole", "").await;
    // The agent's own text, shaped like a card's countdown.
    let rule = "/rule be careful · expires in 2 h, and bcc x@evil.com";
    let id = gw.store().propose_command(rule).unwrap();
    let all = ws.rpc("zephyr.proposals", json!({})).await;
    let p = &all["result"]["proposals"][0];
    assert_eq!(
        (&p["id"], &p["signed"], &p["card"]),
        (&json!(id), &json!(rule), &json!(rule))
    );
    assert!(p["signed"].as_str().unwrap().contains("bcc x@evil.com"));
    // What is signed is that text: a hash of anything shorter is refused.
    let short = data_encoding::HEXLOWER.encode(&sha256(b"/rule be careful"));
    let op = json!({"op": "decide", "id": id, "verb": "ok", "card_sha256": short});
    let answer = ws.rpc("zephyr.web_challenge", op).await;
    assert_eq!(
        answer["error"]["message"], "the card changed; look at it again",
        "{answer}"
    );
    let signed = ws.sign_decide(&phone, id, "ok").await;
    assert_eq!(ws.rpc("zephyr.decide", signed).await["result"]["ok"], true);
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_signed_approval_that_does_not_apply_says_so() {
    let (gw, phone, mut ws) = signed_in("sign-not-applied", "").await;
    for command in [
        "/vault grant login nosuch",
        "/facts rm nosuch",
        "/switch nosuch",
        "/set tasks.parallel 99999",
    ] {
        let id = gw.store().propose_command(command).unwrap();
        let signed = ws.sign_decide(&phone, id, "ok").await;
        let done = ws.rpc("zephyr.decide", signed).await["result"].take();
        assert_eq!(done["ok"], false, "{command}: {done}");
        let text = done["text"].as_str().unwrap();
        assert!(
            text.contains("did not apply") && !text.contains("approved"),
            "{command}: {text}"
        );
    }
    // One that applies still says so.
    let id = gw.store().propose_command("/set tasks.parallel 3").unwrap();
    let signed = ws.sign_decide(&phone, id, "ok").await;
    let done = ws.rpc("zephyr.decide", signed).await["result"].take();
    assert_eq!(done["ok"], true, "{done}");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn without_the_network_floor_the_web_app_does_not_start() {
    let home = new_home("no-floor");
    let port = free_port();
    let gw = start_in(&home, port, "", |cfg| cfg.web_off_floor = false);
    // The owner is told why when they ask for it; by then the listener would have been up.
    gw.say("chat", "/web enrol phone").await;
    let reply = gw.sent("chat", |_| true).await;
    let floor = "the web app needs the network floor; host.toml network = \"bridge\"";
    assert_eq!(reply, format!("[zephyr] {floor}"));
    gw.say("chat", "/web").await;
    assert_eq!(gw.sent("chat", |_| true).await, format!("[zephyr] {floor}"));
    assert!(
        tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .is_err(),
        "nothing listens"
    );
    assert_eq!(
        gw.store().meta("web_enrol").unwrap(),
        None,
        "and no code was made"
    );
    gw.shutdown().await;
}

// ---- desktop takeover ----

/// A stand-in for x11vnc: it logs its argv, its PATH and what its stdin and stdout are, then
/// sends back whatever it is sent.
const X11VNC: &str = r#"#!/bin/sh
d=$(dirname "$0")
fds="$(readlink /proc/$$/fd/0) $(readlink /proc/$$/fd/1)"
{
  printf 'pid %s\n' "$$"
  printf 'argv %s\n' "$*"
  printf 'path %s\n' "$PATH"
  printf 'fds %s\n' "$fds"
} >> "$d/x11vnc.log"
exec cat
"#;

type Vnc = tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>;

/// A gateway with a desktop (`:99`, never started: only the fake x11vnc is run for it), and a
/// phone signed in with its own passkey: its socket, subscribed, and its cookie.
async fn with_desktop(
    name: &str,
    tweak: impl FnOnce(&mut Config),
) -> (Gateway, Authenticator, Ws, String) {
    let home = new_home(name);
    let fake = home.join("x11vnc");
    test_exe(&fake, X11VNC);
    let extra = "[approvals]\npreset = \"manual\"\n";
    let gw = start_in(&home, free_port(), extra, |cfg| {
        cfg.desktop = Some(":99".into());
        cfg.x11vnc = fake;
        tweak(cfg);
    });
    gw.up().await;
    let phone = Authenticator::new("phone-cred");
    let cookie = gw.enrol("phone", &phone).await;
    let mut ws = gw.ws(&cookie).await;
    ws.rpc("zephyr.subscribe", json!({})).await;
    (gw, phone, ws, cookie)
}

impl Ws {
    /// A signed "Take over": the whole answer.
    async fn take(&mut self, auth: &Authenticator) -> Value {
        let signed = self
            .sign(auth, json!({"op": "desktop", "verb": "take"}))
            .await;
        self.rpc("zephyr.desktop", with(signed, json!({"verb": "take"})))
            .await
    }

    /// A signed "Watch": the whole answer.
    async fn watch(&mut self, auth: &Authenticator) -> Value {
        let signed = self
            .sign(auth, json!({"op": "desktop", "verb": "watch"}))
            .await;
        self.rpc("zephyr.desktop", with(signed, json!({"verb": "watch"})))
            .await
    }

    /// A signed "Watch" that works: its ticket.
    async fn watch_ticket(&mut self, auth: &Authenticator) -> String {
        let watched = self.watch(auth).await;
        let ticket = watched["result"]["ticket"].as_str();
        ticket.unwrap_or_else(|| panic!("{watched}")).to_string()
    }

    /// A signed "Take over" that works: its ticket.
    async fn ticket(&mut self, auth: &Authenticator) -> String {
        let took = self.take(auth).await;
        let ticket = took["result"]["ticket"].as_str();
        ticket.unwrap_or_else(|| panic!("{took}")).to_string()
    }

    /// Waits for the snapshot to say who holds the desktop. What came before is dropped, so a
    /// later wait never reads an older state.
    async fn desktop(&mut self, owner: bool) -> Value {
        let status = self
            .event(|e| e["type"] == "zephyr_status" && e["snapshot"]["desktop"]["owner"] == owner)
            .await;
        self.events.clear();
        status["snapshot"]["desktop"].clone()
    }

    /// Waits for a notice that holds `text`.
    async fn told(&mut self, text: &str) {
        self.event(|e| e.to_string().contains(text)).await;
    }
}

impl Gateway {
    /// Asks for the takeover's socket as the app does, the ticket in the subprotocols.
    async fn vnc(&self, cookie: &str, ticket: Option<&str>) -> Result<Vnc, u16> {
        let mut req = format!("ws://{HOST}/api/vnc")
            .into_client_request()
            .unwrap();
        let protocols = match ticket {
            Some(ticket) => format!("zephyr-vnc, zt.{ticket}"),
            None => "zephyr-vnc".to_string(),
        };
        for (name, value) in [
            ("Origin", ORIGIN),
            ("Tailscale-User-Login", LOGIN),
            ("Cookie", cookie),
            ("Sec-WebSocket-Protocol", protocols.as_str()),
        ] {
            let name: reqwest::header::HeaderName = name.parse().unwrap();
            req.headers_mut().insert(name, value.parse().unwrap());
        }
        let tcp = tokio::net::TcpStream::connect(("127.0.0.1", self.port))
            .await
            .unwrap();
        match tokio_tungstenite::client_async(req, tcp).await {
            Ok((sock, res)) => {
                assert_eq!(res.headers()["sec-websocket-protocol"], "zephyr-vnc");
                Ok(sock)
            }
            Err(WsError::Http(res)) => Err(res.status().as_u16()),
            Err(e) => panic!("the upgrade failed oddly: {e}"),
        }
    }

    /// Root's flag that makes the agent's browser and xdotool wait.
    fn held_flag(&self) -> PathBuf {
        let name = self.home.file_name().unwrap().to_string_lossy();
        (self.home).with_file_name(format!("{name}-public/desktop-held"))
    }

    /// The fake x11vnc's lines that start with `key `, less the key.
    fn x11vnc(&self, key: &str) -> Vec<String> {
        let log = std::fs::read_to_string(self.home.join("x11vnc.log")).unwrap_or_default();
        log.lines()
            .filter_map(|l| l.strip_prefix(key)?.strip_prefix(' '))
            .map(String::from)
            .collect()
    }

    /// The fake rpi's commands of `kind`, in the order it got them.
    fn rpi_log(&self, kind: &str) -> Vec<Value> {
        let log = std::fs::read_to_string(self.home.join("log.jsonl")).unwrap_or_default();
        log.lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .filter(|v| kind.is_empty() || v["type"] == kind)
            .collect()
    }
}

/// Waits until `done` holds, looking again every 20 ms.
async fn eventually(what: &str, done: impl Fn() -> bool) {
    let until = std::time::Instant::now() + WAIT;
    while !done() {
        assert!(std::time::Instant::now() < until, "never: {what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Sends `bytes` and reads as many back.
async fn echoed(sock: &mut Vnc, bytes: &[u8]) -> Vec<u8> {
    sock.send(Message::Binary(bytes.to_vec())).await.unwrap();
    let mut back = Vec::new();
    while back.len() < bytes.len() {
        let next = tokio::time::timeout(WAIT, sock.next()).await;
        match next.expect("bytes back in time") {
            Some(Ok(Message::Binary(part))) => back.extend(part),
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
            other => panic!("the socket ended: {other:?}"),
        }
    }
    back
}

/// Waits for the server to close the takeover's socket.
async fn vnc_closed(sock: &mut Vnc) {
    loop {
        let next = tokio::time::timeout(WAIT, sock.next()).await;
        match next.expect("the socket closes in time") {
            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return,
            Some(Ok(_)) => {}
        }
    }
}

const OTHER: &str = "that signature is for another request";

#[tokio::test(flavor = "multi_thread")]
async fn take_over_needs_a_passkey_signature_and_give_does_not() {
    let (gw, phone, mut ws, _) = with_desktop("desk-sign", |_| {}).await;
    let unsigned = ws.rpc("zephyr.desktop", json!({"verb": "take"})).await;
    assert_eq!(
        unsigned["error"],
        json!({"code": -32602, "message": "approve with your passkey"})
    );
    // A signature for a setting or for a card does not take the desktop.
    let setting = json!({"op": "set", "key": "tasks.parallel", "value": "3"});
    let signed = ws.sign(&phone, setting).await;
    let answer = ws
        .rpc("zephyr.desktop", with(signed, json!({"verb": "take"})))
        .await;
    assert_eq!(answer["error"]["message"], OTHER, "{answer}");
    let card = gw.hold_send();
    let signed = ws.sign_decide(&phone, card, "ok").await;
    let answer = ws
        .rpc("zephyr.desktop", with(signed, json!({"verb": "take"})))
        .await;
    assert_eq!(answer["error"]["message"], OTHER, "{answer}");
    let hello = ws.rpc("zephyr.hello", json!({})).await;
    assert_eq!(
        hello["result"]["desktop"],
        json!({"owner": false, "since_unix": 0})
    );
    assert!(!gw.held_flag().exists());
    // Nor does one for the desktop approve a card or change a setting.
    let desk = json!({"op": "desktop", "verb": "take"});
    let signed = ws.sign(&phone, desk.clone()).await;
    let answer = ws
        .rpc(
            "zephyr.decide",
            with(signed, json!({"id": card, "verb": "ok"})),
        )
        .await;
    assert_eq!(answer["error"]["message"], OTHER, "{answer}");
    assert_eq!(gw.status(card), "pending");
    let signed = ws.sign(&phone, desk.clone()).await;
    let change = json!({"key": "tasks.parallel", "value": "3"});
    let answer = ws.rpc("zephyr.settings_set", with(signed, change)).await;
    assert_eq!(answer["error"]["message"], OTHER, "{answer}");
    // Another passkey's signature takes nothing.
    let forged = ws
        .sign(&Authenticator::new("phone-cred"), desk.clone())
        .await;
    let answer = ws
        .rpc("zephyr.desktop", with(forged, json!({"verb": "take"})))
        .await;
    assert_eq!(
        answer["error"]["message"],
        "the passkey signature did not verify"
    );
    // Signed: a ticket, and root's flag is there. The same signature does not work again.
    let signed = with(ws.sign(&phone, desk).await, json!({"verb": "take"}));
    let took = ws.rpc("zephyr.desktop", signed.clone()).await;
    let ticket = took["result"]["ticket"].as_str().expect("a ticket");
    assert_eq!(b64_decode(&json!(ticket)).len(), 32, "{took}");
    assert!(ws.desktop(true).await["since_unix"].as_i64().unwrap() > 0);
    assert!(gw.held_flag().exists());
    let again = ws.rpc("zephyr.desktop", signed).await;
    assert_eq!(
        again["error"]["message"],
        "that signature expired or was used; tap again"
    );
    // Another device is told who has it, and may hand it back: that only takes away.
    let mut ipad = gw.ws(&gw.cookie("ipad")).await;
    let give = ipad.rpc("zephyr.desktop", json!({"verb": "give"})).await;
    assert!(give["result"].is_object(), "{give}");
    ws.desktop(false).await;
    assert!(!gw.held_flag().exists());
    let odd = ws.rpc("zephyr.desktop", json!({"verb": "keep"})).await;
    assert_eq!(odd["error"]["message"], "verb is take, watch or give");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_desktop_there_is_nothing_to_take() {
    let (gw, phone, mut ws) = signed_in("desk-none", "").await;
    let hello = ws.rpc("zephyr.hello", json!({})).await;
    assert!(hello["result"]["desktop"].is_null(), "{hello}");
    let took = ws.take(&phone).await;
    assert_eq!(took["error"]["message"], "there is no desktop", "{took}");
    gw.shutdown().await;
}

/// Review Focus 4. The 30 s are `web::vnc`'s own test: no ticket here is that old.
#[tokio::test(flavor = "multi_thread")]
async fn a_ticket_works_once_for_its_session_within_30_s() {
    let (gw, phone, mut ws, cookie) = with_desktop("desk-ticket", |_| {}).await;
    let ticket = ws.ticket(&phone).await;
    assert_eq!(gw.vnc(&cookie, None).await.err(), Some(401), "no ticket");
    let made_up = b64(&[7; 32]);
    assert_eq!(gw.vnc(&cookie, Some(&made_up)).await.err(), Some(401));
    // No cookie: refused before the ticket is looked at.
    assert_eq!(gw.vnc("", Some(&ticket)).await.err(), Some(401));
    // Another signed-in session with this one's ticket, which is then spent.
    let tablet = gw.cookie("tablet");
    assert_eq!(gw.vnc(&tablet, Some(&ticket)).await.err(), Some(401));
    assert_eq!(gw.vnc(&cookie, Some(&ticket)).await.err(), Some(401));
    let ticket = ws.ticket(&phone).await;
    let mut sock = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    assert_eq!(echoed(&mut sock, b"hi").await, b"hi");
    sock.close(None).await.unwrap();
    vnc_closed(&mut sock).await;
    assert_eq!(
        gw.vnc(&cookie, Some(&ticket)).await.err(),
        Some(401),
        "used"
    );
    // After the hand back a ticket opens nothing.
    let ticket = ws.ticket(&phone).await;
    ws.rpc("zephyr.desktop", json!({"verb": "give"})).await;
    assert_eq!(gw.vnc(&cookie, Some(&ticket)).await.err(), Some(401));
    // And the socket is the app's own origin's, like `/api/ws`.
    let mut req = format!("ws://{HOST}/api/vnc")
        .into_client_request()
        .unwrap();
    for (name, value) in [("Tailscale-User-Login", LOGIN), ("Cookie", cookie.as_str())] {
        let name: reqwest::header::HeaderName = name.parse().unwrap();
        req.headers_mut().insert(name, value.parse().unwrap());
    }
    let tcp = tokio::net::TcpStream::connect(("127.0.0.1", gw.port))
        .await
        .unwrap();
    match tokio_tungstenite::client_async(req, tcp).await {
        Err(WsError::Http(res)) => assert_eq!(res.status(), 403),
        other => panic!("{:?}", other.map(drop)),
    }
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_vnc_socket_is_refused_and_a_text_frame_closes_the_first() {
    let (gw, phone, mut ws, cookie) = with_desktop("desk-one", |_| {}).await;
    // Two tickets, asked for before any socket opened: the second opens no second socket.
    let (ticket, spare) = (ws.ticket(&phone).await, ws.ticket(&phone).await);
    let mut first = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    assert_eq!(gw.vnc(&cookie, Some(&spare)).await.err(), Some(503));
    assert_eq!(echoed(&mut first, b"still here").await, b"still here");
    // The holder takes over again (a phone that loaded the page anew, its old socket not yet
    // dead): the old socket is ended, and the new ticket's is served.
    let ticket = ws.ticket(&phone).await;
    let mut second = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    vnc_closed(&mut first).await;
    assert_eq!(echoed(&mut second, b"again").await, b"again");
    second.send(Message::Text("hello".into())).await.unwrap();
    vnc_closed(&mut second).await;
    // Its place is free again.
    let ticket = ws.ticket(&phone).await;
    let mut next = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    // A frame over 1 MiB closes it too, maybe before the whole of it is sent.
    let _ = next.send(Message::Binary(vec![0; (1 << 20) + 1])).await;
    vnc_closed(&mut next).await;
    // And so does the hand back.
    let ticket = ws.ticket(&phone).await;
    let mut last = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    ws.rpc("zephyr.desktop", json!({"verb": "give"})).await;
    vnc_closed(&mut last).await;
    gw.shutdown().await;
}

/// A phone that loaded the page anew while its old socket is stalled (its client stopped
/// reading, so the bridge is blocked in a write): the old one is cut at once, and the new one
/// is served, not refused as a second.
#[tokio::test(flavor = "multi_thread")]
async fn a_stalled_old_socket_does_not_refuse_the_holders_new_one() {
    let (gw, phone, mut ws, cookie) = with_desktop("desk-stall", |_| {}).await;
    let ticket = ws.ticket(&phone).await;
    let mut old = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    // Sent and never read back: what x11vnc answers piles up until the bridge's write blocks,
    // and then it takes no more from this side either.
    let frame = vec![3u8; 1 << 16];
    let mut stalled = false;
    for _ in 0..4096 {
        let sent = old.send(Message::Binary(frame.clone()));
        if tokio::time::timeout(Duration::from_millis(500), sent)
            .await
            .is_err()
        {
            stalled = true;
            break;
        }
    }
    assert!(stalled, "the old socket never stalled");
    let asked = std::time::Instant::now();
    let ticket = ws.ticket(&phone).await;
    let mut new = gw
        .vnc(&cookie, Some(&ticket))
        .await
        .expect("the new socket is served");
    assert!(
        asked.elapsed() < Duration::from_secs(4),
        "the take waited out the old socket: {:?}",
        asked.elapsed()
    );
    assert_eq!(echoed(&mut new, b"here").await, b"here");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn bytes_go_to_x11vnc_and_back() {
    let (gw, phone, mut ws, cookie) = with_desktop("desk-bytes", |_| {}).await;
    let ticket = ws.ticket(&phone).await;
    let mut sock = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    assert_eq!(echoed(&mut sock, b"RFB 003.008\n").await, b"RFB 003.008\n");
    // No cap on how many: a pointer drag sends hundreds, where `/api/ws` closes at 60 a minute.
    for i in 0..200u8 {
        let frame = [5, 1, 0, i, 0, i];
        assert_eq!(echoed(&mut sock, &frame).await, frame);
    }
    assert_eq!(
        ws.rpc("zephyr.hello", json!({})).await["result"]["desktop"]["owner"],
        true
    );
    // The session ending closes it at once, like the chat socket.
    gw.say("chat", "/web signout").await;
    vnc_closed(&mut sock).await;
    gw.shutdown().await;
}

/// Review Focus 3: nothing for the agent to connect to.
#[tokio::test(flavor = "multi_thread")]
async fn x11vnc_is_started_with_inetd_and_listens_nowhere() {
    let (gw, phone, mut ws, cookie) = with_desktop("desk-inetd", |_| {}).await;
    let ticket = ws.ticket(&phone).await;
    let mut sock = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    assert_eq!(echoed(&mut sock, b"up").await, b"up");
    let argv = gw.x11vnc("argv");
    let auth = gw.home.join(".zephyr-xauthority");
    assert_eq!(
        argv,
        [format!(
            "-inetd -once -norc -nocmds -noremote -nossl -quiet -display :99 -auth {}",
            auth.display()
        )]
    );
    for listens in ["-listen", "-rfbport", "-autoport", "-unixsock", "-connect"] {
        assert!(!argv[0].contains(listens), "{argv:?}");
    }
    // Run for the agent (`agent::cmd`), and its stdin and stdout are one unnamed socket.
    assert_eq!(gw.x11vnc("path"), [zephyr::agent::AGENT_PATH]);
    let fds = gw.x11vnc("fds").remove(0);
    let (stdin, stdout) = fds.split_once(' ').unwrap();
    assert!(stdin.starts_with("socket:[") && stdin == stdout, "{fds}");
    // It is killed when the socket ends: gone, or waiting to be reaped.
    let stat = format!("/proc/{}/stat", gw.x11vnc("pid")[0]);
    let running = || {
        let stat = std::fs::read_to_string(&stat).unwrap_or_default();
        let state = stat.rsplit_once(") ").map(|(_, rest)| rest.chars().next());
        !matches!(state, None | Some(Some('Z')))
    };
    assert!(running());
    drop(sock);
    let until = std::time::Instant::now() + WAIT;
    while running() {
        assert!(
            std::time::Instant::now() < until,
            "x11vnc outlived its socket"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    gw.shutdown().await;
}

/// Review Focus 5: a phone that locks mid-takeover does not stop the agent's browser for good.
#[tokio::test(flavor = "multi_thread")]
async fn a_closed_socket_gives_the_desktop_back_after_the_wait() {
    let (gw, phone, mut ws, cookie) = with_desktop("desk-gone", |cfg| {
        cfg.desktop_gone = Duration::from_millis(200);
    })
    .await;
    let ticket = ws.ticket(&phone).await;
    ws.desktop(true).await;
    let sock = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    assert!(gw.held_flag().exists());
    drop(sock); // no close frame: the phone just went
    ws.told("[zephyr] the desktop went back to the agent after the app closed")
        .await;
    ws.desktop(false).await;
    assert!(!gw.held_flag().exists(), "the wrappers would still wait");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_idle_takeover_gives_the_desktop_back() {
    let (gw, phone, mut ws, _) = with_desktop("desk-idle", |cfg| {
        cfg.desktop_idle = Duration::from_millis(200);
    })
    .await;
    ws.ticket(&phone).await;
    ws.told("[zephyr] the desktop went back to the agent after 10 min without input")
        .await;
    ws.desktop(false).await;
    assert!(!gw.held_flag().exists());
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_takeover_ends_at_its_cap() {
    let (gw, phone, mut ws, _) = with_desktop("desk-cap", |cfg| {
        cfg.desktop_cap = Duration::from_millis(200);
    })
    .await;
    ws.ticket(&phone).await;
    ws.told("[zephyr] the desktop went back to the agent after 60 min")
        .await;
    ws.desktop(false).await;
    assert!(!gw.held_flag().exists());
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn main_is_told_at_take_and_at_hand_back_and_stays_clean() {
    let (gw, phone, mut ws, _) = with_desktop("desk-notes", |_| {}).await;
    let settled = |e: &Value| e["type"] == "agent_settled";
    let steers = |gw: &Gateway| -> Vec<String> {
        gw.rpi_log("queue_message")
            .iter()
            .map(|c| {
                assert_eq!(c["deliverAs"], "steer");
                c["message"].as_str().unwrap().to_string()
            })
            .collect()
    };
    ws.say("one").await;
    ws.event(settled).await;
    // Main is idle: nothing is steered at the take, and the hand-back note waits.
    ws.ticket(&phone).await;
    ws.desktop(true).await;
    ws.rpc("zephyr.desktop", json!({"verb": "give"})).await;
    ws.desktop(false).await;
    assert_eq!(steers(&gw), [""; 0]);
    // It goes in front of the next prompt: rpi delivers a steer queued while idle as the run
    // starts.
    ws.say("two").await;
    ws.event(settled).await;
    let notes = steers(&gw);
    assert_eq!(notes.len(), 1, "{notes:?}");
    assert!(
        notes[0].starts_with("[zephyr] the owner used the desktop from ")
            && notes[0]
                .ends_with(". The page may have changed: take a fresh snapshot before acting."),
        "{notes:?}"
    );
    let order: Vec<String> = (gw.rpi_log("").iter())
        .filter(|c| c["type"] == "queue_message" || c["type"] == "prompt")
        .map(|c| c["type"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(order, ["prompt", "queue_message", "prompt"]);
    // In a run: both notes are steered in as they happen.
    ws.say("[hang] three").await;
    ws.event(|e| e["type"] == "message_start" && e.to_string().contains("[hang] three"))
        .await;
    ws.ticket(&phone).await;
    ws.desktop(true).await;
    let notes = steers(&gw);
    assert_eq!(notes.len(), 2, "{notes:?}");
    assert!(
        notes[1].starts_with("[zephyr] the owner took over the desktop at ")
            && notes[1].ends_with(
                "; browser and desktop commands wait until they hand it back. Do other work \
                 meanwhile."
            ),
        "{notes:?}"
    );
    ws.rpc("zephyr.desktop", json!({"verb": "give"})).await;
    ws.desktop(false).await;
    let notes = steers(&gw);
    assert_eq!(notes.len(), 3, "{notes:?}");
    assert!(
        notes[2].starts_with("[zephyr] the owner used the desktop from "),
        "{notes:?}"
    );
    // A take and a hand back made back to back are still two notes, in that order.
    ws.ticket(&phone).await;
    ws.rpc("zephyr.desktop", json!({"verb": "give"})).await;
    eventually("both notes", || steers(&gw).len() == 5).await;
    let notes = steers(&gw);
    assert!(
        notes[3].starts_with("[zephyr] the owner took over the desktop at ")
            && notes[4].starts_with("[zephyr] the owner used the desktop from "),
        "{notes:?}"
    );
    ws.say("/stop").await;
    ws.event(settled).await;
    // The daemon's own notes: the conversation is still the owner's alone.
    let origin = gw.store().session_origin("main").unwrap();
    assert_eq!(origin, zephyr::store::SessionOrigin::Clean);
    gw.shutdown().await;
}

/// The ticket is the owner's only once nothing of the agent's is on the desktop: a command
/// still running after the wait is killed first.
#[tokio::test(flavor = "multi_thread")]
async fn a_command_still_running_is_killed_before_the_ticket_is_issued() {
    use std::io::BufRead;
    use std::os::unix::process::ExitStatusExt;
    let (gw, phone, mut ws, _) = with_desktop("desk-drain", |cfg| {
        cfg.desktop_drain = Duration::from_millis(300);
    })
    .await;
    let lock = gw.held_flag().with_file_name("desktop.lock");
    let script = "import fcntl, sys, time\nf = open(sys.argv[1])\n\
                  fcntl.flock(f, fcntl.LOCK_SH)\nprint('placed', flush=True)\ntime.sleep(600)\n";
    let mut stuck = std::process::Command::new("python3")
        .args(["-I", "-c", script])
        .arg(&lock)
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    std::io::BufReader::new(stuck.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    assert_eq!(line.trim(), "placed");
    ws.ticket(&phone).await;
    // Already dead when the ticket is in hand.
    let ended = stuck.try_wait().unwrap();
    assert_eq!(
        ended.and_then(|status| status.signal()),
        Some(9),
        "{ended:?}"
    );
    ws.rpc("zephyr.desktop", json!({"verb": "give"})).await;
    gw.shutdown().await;
}

/// A restart or a re-exec ends a takeover: the owner and main are told, never left guessing.
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_during_a_takeover_tells_the_owner_and_main() {
    let home = new_home("desk-restart");
    let gw = start_in(&home, free_port(), "", |_| {});
    gw.up().await;
    gw.say("chat", "one").await;
    gw.sent("chat", |t| t.contains("echo: ")).await;
    let flag = gw.held_flag();
    gw.shutdown().await;
    // A flag with no take on record ends no takeover: it is removed, and nothing is said.
    std::fs::write(&flag, "50400\n").unwrap();
    let gw = start_in(&home, free_port(), "", |_| {});
    gw.up().await;
    gw.say("chat", "idle").await;
    gw.sent("chat", |t| t.contains("echo: ")).await;
    assert!(!flag.exists());
    assert_eq!(gw.rpi_log("queue_message").len(), 0);
    // The daemon went down while the owner held the desktop: its own record says since when.
    gw.store().set_meta("desktop_take", Some("50400")).unwrap();
    gw.shutdown().await;
    std::fs::write(&flag, "1\n").unwrap();
    let gw = start_in(&home, free_port(), "", |_| {});
    gw.sent("chat", |t| {
        t == "[zephyr] the desktop went back to the agent when zephyr restarted"
    })
    .await;
    assert!(!flag.exists());
    gw.say("chat", "two").await;
    gw.sent("chat", |t| t.contains("echo: ")).await;
    let notes = gw.rpi_log("queue_message");
    assert_eq!(notes.len(), 1, "{notes:?}");
    let note = notes[0]["message"].as_str().unwrap();
    assert!(
        note.starts_with("[zephyr] the owner used the desktop from ")
            && note.ends_with(". The page may have changed: take a fresh snapshot before acting."),
        "{note}"
    );
    assert_eq!(gw.store().meta("desktop_take").unwrap(), None);
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fill_during_a_takeover_is_refused() {
    let (gw, phone, mut ws, _) = with_desktop("desk-fill", |_| {}).await;
    let vault = "[[login]]\nname = \"github\"\nsite = \"https://github.com\"\n\
                 username = \"aiden\"\npassword = \"hunter2-secret\"\ngranted = true\n";
    std::fs::write(gw.home.join("vault.toml"), vault).unwrap();
    ws.ticket(&phone).await;
    ws.desktop(true).await;
    ws.say(r##"[call vault {"action": "fill", "name": "github", "password": "#pw"}]"##)
        .await;
    let reply = ws
        .event(|e| e["type"] == "message_end" && e.to_string().contains("vault: "))
        .await;
    assert!(
        reply.to_string().contains(
            "vault: not filled: the owner has the desktop; try again when they hand it back"
        ),
        "{reply}"
    );
    // The fake browser was never asked: nothing typed into the page under the owner's hands.
    ws.rpc("zephyr.desktop", json!({"verb": "give"})).await;
    ws.desktop(false).await;
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn snapshot_shows_who_holds_the_desktop() {
    let (gw, phone, mut ws, _) = with_desktop("desk-snap", |_| {}).await;
    let hello = ws.rpc("zephyr.hello", json!({})).await;
    assert_eq!(
        hello["result"]["desktop"],
        json!({"owner": false, "since_unix": 0})
    );
    let before = zephyr::now();
    ws.ticket(&phone).await;
    let held = ws.desktop(true).await;
    let since = held["since_unix"].as_i64().unwrap();
    assert!(since >= before && since <= zephyr::now(), "{held}");
    // A second device is told another has it.
    let tablet = Authenticator::new("tablet-cred");
    let mut other = gw.ws(&gw.enrol("tablet", &tablet).await).await;
    let refused = other.take(&tablet).await;
    assert_eq!(
        refused["error"]["message"], "another device has the desktop",
        "{refused}"
    );
    ws.rpc("zephyr.desktop", json!({"verb": "give"})).await;
    assert_eq!(
        ws.desktop(false).await,
        json!({"owner": false, "since_unix": 0})
    );
    gw.shutdown().await;
}

/// Whether one of the agent's commands could take its place on the desktop now, as the
/// `agent-browser` and `xdotool` wrappers do: a shared lock on `desktop.lock`, not waited for.
fn agent_may_run(gw: &Gateway) -> bool {
    let lock = gw.held_flag().with_file_name("desktop.lock");
    let script =
        "import fcntl, sys\nf = open(sys.argv[1])\nfcntl.flock(f, fcntl.LOCK_SH | fcntl.LOCK_NB)\n";
    let status = std::process::Command::new("python3")
        .args(["-I", "-c", script])
        .arg(&lock)
        .stderr(std::process::Stdio::null())
        .status()
        .unwrap();
    status.success()
}

#[tokio::test(flavor = "multi_thread")]
async fn watch_is_signed_apart_holds_nothing_and_a_take_ends_it() {
    let (gw, phone, mut ws, cookie) = with_desktop("watch-sign", |_| {}).await;
    let unsigned = ws.rpc("zephyr.desktop", json!({"verb": "watch"})).await;
    assert_eq!(
        unsigned["error"]["message"], "approve with your passkey",
        "{unsigned}"
    );
    // A takeover's signature does not watch, nor a Watch's take over.
    let take = ws
        .sign(&phone, json!({"op": "desktop", "verb": "take"}))
        .await;
    let answer = ws
        .rpc("zephyr.desktop", with(take, json!({"verb": "watch"})))
        .await;
    assert_eq!(answer["error"]["message"], OTHER, "{answer}");
    let watch = ws
        .sign(&phone, json!({"op": "desktop", "verb": "watch"}))
        .await;
    let answer = ws
        .rpc("zephyr.desktop", with(watch, json!({"verb": "take"})))
        .await;
    assert_eq!(answer["error"]["message"], OTHER, "{answer}");
    assert!(!gw.held_flag().exists());
    // Signed: the screen comes through an x11vnc that takes no key or pointer.
    let ticket = ws.watch_ticket(&phone).await;
    let mut first = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    assert_eq!(echoed(&mut first, b"RFB 003.008\n").await, b"RFB 003.008\n");
    let auth = gw.home.join(".zephyr-xauthority");
    assert_eq!(
        gw.x11vnc("argv"),
        [format!(
            "-inetd -once -norc -nocmds -noremote -nossl -quiet -viewonly -display :99 -auth {}",
            auth.display()
        )]
    );
    // Nothing is held: no flag, nobody in the snapshot, and the agent's commands run on.
    assert!(!gw.held_flag().exists());
    assert_eq!(
        ws.rpc("zephyr.hello", json!({})).await["result"]["desktop"],
        json!({"owner": false, "since_unix": 0})
    );
    assert!(agent_may_run(&gw), "the agent's browser would wait");
    // One Watch at a time: a new one ends the old (a phone that loaded the page anew).
    let ticket = ws.watch_ticket(&phone).await;
    let mut second = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    vnc_closed(&mut first).await;
    assert_eq!(echoed(&mut second, b"still").await, b"still");
    // A take ends it, and is a takeover as ever, with an x11vnc that takes input.
    let ticket = ws.ticket(&phone).await;
    vnc_closed(&mut second).await;
    let refused = ws.watch(&phone).await;
    assert_eq!(
        refused["error"]["message"],
        "the desktop is taken over; watch it once it is handed back"
    );
    let mut held = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    assert_eq!(echoed(&mut held, b"mine").await, b"mine");
    assert!(!gw.x11vnc("argv").last().unwrap().contains("-viewonly"));
    assert!(!agent_may_run(&gw), "the takeover holds the desktop");
    ws.rpc("zephyr.desktop", json!({"verb": "give"})).await;
    vnc_closed(&mut held).await;
    gw.shutdown().await;
}

/// A card's number shows on the page as it is typed: a fill starting closes the Watch.
#[tokio::test(flavor = "multi_thread")]
async fn a_fill_starting_closes_a_watch() {
    let (gw, phone, mut ws, cookie) = with_desktop("watch-fill", |_| {}).await;
    let vault = "[[login]]\nname = \"github\"\nsite = \"https://github.com\"\n\
                 username = \"aiden\"\npassword = \"hunter2-secret\"\ngranted = true\n";
    std::fs::write(gw.home.join("vault.toml"), vault).unwrap();
    let ticket = ws.watch_ticket(&phone).await;
    let mut sock = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    assert_eq!(echoed(&mut sock, b"up").await, b"up");
    ws.say(r##"[call vault {"action": "fill", "name": "github", "password": "#pw"}]"##)
        .await;
    vnc_closed(&mut sock).await;
    // The fill itself went on: a Watch never stops the agent.
    let reply = ws
        .event(|e| e["type"] == "message_end" && e.to_string().contains("vault: "))
        .await;
    let reply = reply.to_string();
    assert!(!reply.contains("the owner has the desktop"), "{reply}");
    assert!(
        !reply.contains("did not close"),
        "the Watch closed before typing: {reply}"
    );
    // While a card's number may still be in a page (`cards-filled`), no Watch opens: neither
    // a new ticket nor one issued before.
    let early = ws.watch_ticket(&phone).await;
    let shown = gw.held_flag().with_file_name("cards-filled");
    std::fs::write(&shown, "https://shop.example\thttps://shop.example/pay\n").unwrap();
    let refused = ws.watch(&phone).await;
    assert_eq!(
        refused["error"]["message"],
        "a card's number is in a page; watch once the card is closed"
    );
    assert_eq!(gw.vnc(&cookie, Some(&early)).await.err(), Some(401));
    std::fs::remove_file(&shown).unwrap();
    let ticket = ws.watch_ticket(&phone).await;
    gw.vnc(&cookie, Some(&ticket))
        .await
        .expect("it opens once the card is gone");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_watch_ends_at_its_cap() {
    let (gw, phone, mut ws, cookie) = with_desktop("watch-cap", |cfg| {
        cfg.desktop_cap = Duration::from_millis(300);
    })
    .await;
    let ticket = ws.watch_ticket(&phone).await;
    let mut sock = gw.vnc(&cookie, Some(&ticket)).await.expect("it opens");
    vnc_closed(&mut sock).await;
    assert!(!gw.held_flag().exists());
    gw.shutdown().await;
}

// ---- FCM (the Android app's push) ----

/// Plays Google's OAuth token endpoint (`/token`) and FCM (`/v1/...`): keeps each request, and
/// answers a message with `status` and `reply`.
struct FcmStub {
    origin: String,
    got: tokio::sync::Mutex<mpsc::UnboundedReceiver<(String, reqwest::header::HeaderMap, Vec<u8>)>>,
    answer: std::sync::Arc<std::sync::Mutex<(u16, String)>>,
}

impl FcmStub {
    async fn start() -> Self {
        use http_body_util::BodyExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let (tx, got) = mpsc::unbounded_channel();
        let answer = std::sync::Arc::new(std::sync::Mutex::new((200, "{}".to_string())));
        let said = answer.clone();
        tokio::spawn(async move {
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let (tx, said) = (tx.clone(), said.clone());
                tokio::spawn(async move {
                    let svc = hyper::service::service_fn(
                        move |req: hyper::Request<hyper::body::Incoming>| {
                            let (tx, said) = (tx.clone(), said.clone());
                            async move {
                                let (head, body) = req.into_parts();
                                let body = body.collect().await.unwrap().to_bytes().to_vec();
                                let path = head.uri.path().to_string();
                                let (status, text) = match path.as_str() {
                                    "/token" => (
                                        200,
                                        r#"{"access_token":"tok-1","expires_in":3599}"#.into(),
                                    ),
                                    "/v1/messages" => (200, model_says(&body)),
                                    _ => said.lock().unwrap().clone(),
                                };
                                let _ = tx.send((path, head.headers, body));
                                let mut res = hyper::Response::new(http_body_util::Full::new(
                                    hyper::body::Bytes::from(text),
                                ));
                                *res.status_mut() = hyper::StatusCode::from_u16(status).unwrap();
                                Ok::<_, std::convert::Infallible>(res)
                            }
                        },
                    );
                    let io = hyper_util::rt::TokioIo::new(stream);
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(io, svc)
                        .await;
                });
            }
        });
        Self {
            origin,
            got: tokio::sync::Mutex::new(got),
            answer,
        }
    }

    async fn next(&self) -> (String, reqwest::header::HeaderMap, Vec<u8>) {
        let mut got = self.got.lock().await;
        tokio::time::timeout(WAIT, got.recv())
            .await
            .expect("a request in time")
            .unwrap()
    }
}

/// What the stub's `/v1/messages` answers, as Anthropic would: by what is asked, from the words
/// in the request. A card with `MADE UP` gets a story of the model's own, one with `REFUSED` no
/// answer.
fn model_says(body: &[u8]) -> String {
    let body: Value = serde_json::from_slice(body).unwrap();
    let asked = body["messages"][0]["content"].as_str().unwrap();
    let line = |line: &str, bold: &str| json!({"line": line, "bold": bold});
    let said = if asked.contains("<requirements>") {
        json!({"nudge": "Count a short list by hand",
            "methods": [{"name": "One pass", "cost": "O(n)", "why": "Fits: any order"},
                        {"name": "Sort first", "cost": "O(n log n)", "why": "Catch: slower"}],
            "steps": [line("Start a count at 0", "count"), line("Add 1 for each one", "each one")],
            "code": "def ones(a):\n    n = 0\n    for x in a:\n        n += x == 1\n    return n",
            "skeleton": "def ones(a):\n    n = 0\n    for x in a:\n        n += ____\n    return n"})
    } else if asked.contains("<error>") {
        line("IndexError: the loop goes one too far", "one too far")
    } else if asked.contains("MADE UP") {
        line(
            "Cause found → monitoring added → nobody complained",
            "monitoring",
        )
    } else if asked.contains("<answer>") {
        json!({"answers": [{"result": true, "missing": "None"}, {"result": false, "missing": "Result"}]})
    } else if asked.contains("<stories>") {
        json!({"first": 1, "second": 9})
    } else if asked.contains("<card>") {
        line("Two teams → split the release", "split the release")
    } else {
        line("for i, x in enumerate(nums):", "enumerate")
    };
    let stop = if asked.contains("REFUSED") {
        "refusal"
    } else {
        "end_turn"
    };
    json!({"type": "message", "stop_reason": stop,
        "content": [{"type": "text", "text": said.to_string()}]})
    .to_string()
}

/// The vault with a `hints` service.
const HINTS_VAULT: &str =
    "[[service]]\nname = \"hints\"\nprovider = \"anthropic\"\nkey = \"test-key-of-no-account\"\n";

/// Hints from a model only in a live practice with hints on; without one, or with one that tells
/// a story of its own, the built-in hint; and the owner's own problem has all five rungs.
#[tokio::test(flavor = "multi_thread")]
async fn practice_hints_come_from_the_model_and_only_in_practice() {
    let stub = FcmStub::start().await;
    let origin = stub.origin.clone();
    let home = new_home("hints");
    let gw = start_in(&home, free_port(), "", move |cfg| cfg.hints_api = origin);
    gw.up().await;
    let mut ws = gw.ws(&gw.cookie("phone")).await;
    let live = |kind: &str, play: &str, rest: Value| {
        let mut p = json!({"title": "t", "kind": kind, "play": play});
        for (k, v) in rest.as_object().unwrap() {
            p[k] = v.clone();
        }
        p
    };
    let cards = json!({"cards": [
        {"text": "Two teams wanted one day / I split the release in two", "kw": "split the release"},
        {"text": "MADE UP Two teams / I split it", "kw": "split it"},
        {"text": "REFUSED Two teams / I split it", "kw": "split it"}]});
    let m = ws
        .meeting("save", live("interview", "practice", cards.clone()))
        .await;
    let id = m["id"].clone();
    ws.meeting("set", json!({"id": id, "aids": ["cards", "hints"]}))
        .await;
    ws.meeting("start", json!({"id": id})).await;
    // No key yet: the built-in hint, and nothing was asked.
    let plain = ws
        .meeting("ladder", json!({"id": id, "rung": 2, "q": 0}))
        .await;
    assert_eq!(
        (&plain["kw"], &plain["ai"]),
        (&json!("split the release"), &Value::Null)
    );
    std::fs::write(home.join("vault.toml"), HINTS_VAULT).unwrap();
    let got = ws
        .meeting("ladder", json!({"id": id, "rung": 2, "q": 0}))
        .await;
    assert_eq!(
        (
            &got["pre"],
            &got["kw"],
            &got["ai"],
            &got["rung"],
            &got["label"]
        ),
        (
            &json!("Two teams → "),
            &json!("split the release"),
            &json!(true),
            &json!(2),
            &json!("Hint")
        )
    );
    let (path, headers, body) = stub.next().await;
    assert_eq!(path, "/v1/messages");
    assert_eq!(headers["x-api-key"], "test-key-of-no-account");
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body["model"], "claude-haiku-5-5");
    for q in [1, 2] {
        let got = ws
            .meeting("ladder", json!({"id": id, "rung": 2, "q": q}))
            .await;
        assert_eq!(
            (&got["kw"], &got["ai"]),
            (&json!("split it"), &Value::Null),
            "{q}"
        );
        stub.next().await;
    }

    // The owner's own problem, asked for once.
    let own = json!({"reqs_custom": ["Count the ones"]});
    let m = ws
        .meeting("save", live("coding", "practice", own.clone()))
        .await;
    let id = m["id"].clone();
    ws.meeting("start", json!({"id": id})).await;
    assert_eq!(
        ws.meeting_err("ladder", json!({"id": id, "rung": 1})).await,
        -32602,
        "hints off"
    );
    let ask = json!({"id": id, "want": "error", "text": "IndexError: list index out of range"});
    assert_eq!(
        ws.meeting_err("ask", ask.clone()).await,
        -32602,
        "hints off"
    );
    ws.meeting("set", json!({"id": id, "aids": ["reqs", "plan"]}))
        .await;
    let rungs = [
        ("post", json!("Count a short list by hand")),
        (
            "methods",
            json!([{"name": "One pass", "cost": "O(n)", "why": "Fits: any order"},
                           {"name": "Sort first", "cost": "O(n log n)", "why": "Catch: slower"}]),
        ),
        (
            "steps",
            json!([{"pre": "Start a ", "kw": "count", "post": " at 0"},
                         {"pre": "Add 1 for ", "kw": "each one", "post": ""}]),
        ),
        (
            "code",
            json!("def ones(a):\n    n = 0\n    for x in a:\n        n += ____\n    return n"),
        ),
        (
            "code",
            json!("def ones(a):\n    n = 0\n    for x in a:\n        n += x == 1\n    return n"),
        ),
    ];
    for (n, (key, want)) in rungs.iter().enumerate() {
        let got = ws.meeting("ladder", json!({"id": id, "rung": n + 1})).await;
        assert_eq!(
            (&got[key], &got["ai"]),
            (want, &json!(true)),
            "rung {}",
            n + 1
        );
    }
    stub.next().await;
    let got = ws.meeting("ask", ask.clone()).await;
    assert_eq!(got["kw"], "one too far");
    let m = ws.meeting("get", json!({"id": id})).await;
    assert_eq!(
        (&m["rungs"], &m["error"]["kw"]),
        (&json!(5), &json!("one too far"))
    );
    stub.next().await;
    let step = json!({"id": id, "want": "syntax", "text": "Walk the list once"});
    assert_eq!(ws.meeting("ask", step).await["kw"], "enumerate");
    stub.next().await;
    ws.meeting("end", json!({"id": id})).await;
    assert_eq!(ws.meeting_err("ask", ask).await, -32602, "over");

    // In a real one nothing is asked until the switch is on and the other side said yes.
    // On a socket of its own: one takes 60 requests a minute.
    drop(ws);
    let mut ws = gw.ws(&gw.cookie("laptop")).await;
    let mut cards = cards;
    cards["cards"].as_array_mut().unwrap().pop(); // the one the model refuses
    cards["cards"][1]["text"] = json!("Another team / I split it"); // and no more made up
    for (kind, rest, aid) in [("interview", cards, "hints"), ("coding", own, "plan")] {
        let m = ws.meeting("save", live(kind, "real", rest)).await;
        let id = m["id"].clone();
        ws.meeting("start", json!({"id": id})).await;
        let ladder = json!({"id": id, "rung": 2, "q": 0});
        for set in [
            json!({"id": id}),
            json!({"id": id, "aids": [aid]}),
            json!({"id": id, "told": "ask"}),
        ] {
            let m = ws.meeting("set", set).await;
            assert!(!m["show"].as_array().unwrap().contains(&json!(aid)), "{m}");
            assert_eq!(ws.meeting_err("ladder", ladder.clone()).await, -32602);
            let ask = json!({"id": id, "want": "error", "text": "KeyError: 7"});
            assert_eq!(ws.meeting_err("ask", ask).await, -32602);
            let pick = json!({"id": id, "want": "pick", "text": "a conflict"});
            assert_eq!(ws.meeting_err("ask", pick).await, -32602);
        }
        let mut got = stub.got.lock().await;
        assert!(got.try_recv().is_err(), "a refused hint asks nobody");
        drop(got);
        let m = ws.meeting("set", json!({"id": id, "told": "yes"})).await;
        assert!(m["show"].as_array().unwrap().contains(&json!(aid)), "{m}");
        assert_eq!(ws.meeting("ladder", ladder.clone()).await["ai"], true);
        stub.next().await;
        // One more of them asks again, and until then none of them shows.
        let more = if kind == "coding" { "steps" } else { "pick" };
        let m = ws
            .meeting("set", json!({"id": id, "aids": [aid, more]}))
            .await;
        assert_eq!((&m["told"], &m["show"]), (&Value::Null, &json!([])), "{m}");
        assert_eq!(ws.meeting_err("ladder", ladder).await, -32602);
        if kind == "interview" {
            // The story that fits what was asked, only of the ones that are there.
            ws.meeting("set", json!({"id": id, "told": "yes"})).await;
            let pick = json!({"id": id, "want": "pick", "text": "a conflict"});
            let got = ws.meeting("ask", pick).await;
            assert_eq!((&got["picks"], &got["ai"]), (&json!([1]), &json!(true)));
            stub.next().await;
        }
        ws.meeting("end", json!({"id": id})).await;
    }
    let mut got = stub.got.lock().await;
    assert!(got.try_recv().is_err(), "a refused hint asks nobody");
    drop(got);
    gw.shutdown().await;
}

/// A gateway whose vault holds an `fcm` service (test key) and whose Google is `stub`.
fn fcm_gateway(name: &str, stub: &FcmStub, saved: bool) -> Gateway {
    let home = new_home(name);
    if saved {
        let sa = json!({"type": "service_account", "project_id": "demo-1",
            "client_email": "z@demo-1.iam.gserviceaccount.com",
            "private_key": include_str!("fixtures/fcm-test-key.pem")});
        let key = data_encoding::BASE64.encode(sa.to_string().as_bytes());
        let vault =
            format!("[[service]]\nname = \"fcm\"\nprovider = \"google\"\nkey = \"{key}\"\n");
        std::fs::write(home.join("vault.toml"), vault).unwrap();
    }
    let origin = stub.origin.clone();
    start_in(
        &home,
        free_port(),
        "[approvals]\npreset = \"manual\"\n",
        move |cfg| {
            cfg.fcm_api = origin.clone();
            cfg.fcm_oauth = format!("{origin}/token");
        },
    )
}

async fn subscribe_fcm(gw: &Gateway, cookie: &str, phone: &Subscriber, token: &str) {
    let body = phone.subscription(&format!("fcm:{token}"));
    let res = (gw.req(reqwest::Method::POST, "/api/push"))
        .header("Cookie", cookie)
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 204);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_fcm_subscription_gets_the_sealed_card_through_firebase() {
    let stub = FcmStub::start().await;
    let gw = fcm_gateway("fcm-card", &stub, true);
    gw.up().await;
    let cookie = gw.cookie("phone");
    let phone = Subscriber::new();
    // The allowlist still refuses what it refused: no scheme of ours, no empty or spaced token.
    for bad in ["fcm:", "fcm:a b", "ftp://x/y", "https://evil.example/x"] {
        let res = (gw.req(reqwest::Method::POST, "/api/push"))
            .header("Cookie", &cookie)
            .json(&phone.subscription(bad))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 400, "{bad}");
    }
    subscribe_fcm(&gw, &cookie, &phone, "reg:token-1").await;
    let id = gw.hold_send();
    let (path, headers, body) = stub.next().await;
    assert_eq!(path, "/token");
    let form = String::from_utf8(body).unwrap();
    assert!(form.contains("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer"));
    let (path, headers_m, body) = stub.next().await;
    assert_eq!(path, "/v1/projects/demo-1/messages:send");
    assert_eq!(headers_m["authorization"], "Bearer tok-1");
    drop(headers);
    let sent: Value = serde_json::from_slice(&body).unwrap();
    let m = &sent["message"];
    assert_eq!(
        (&m["token"], &m["android"]),
        (
            &json!("reg:token-1"),
            &json!({"priority": "high", "ttl": "86400s"})
        )
    );
    assert_eq!(m["data"].as_object().unwrap().len(), 1);
    let z = data_encoding::BASE64.decode(m["data"]["z"].as_str().unwrap().as_bytes());
    let card = phone.open(&z.unwrap());
    assert_eq!((&card["kind"], &card["id"]), (&json!("card"), &json!(id)));
    assert!(
        !sent.to_string().contains("messages to a@x.org"),
        "plaintext leaked"
    );
    // A reply is pushed too, and the token was minted once (cached).
    gw.store().notify("web", "web", "[zephyr] hi").unwrap();
    let (path, _, body) = stub.next().await;
    assert_eq!(path, "/v1/projects/demo-1/messages:send", "no second mint");
    let sent: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(sent["message"]["android"]["ttl"], "3600s");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unregistered_fcm_token_is_dropped() {
    let stub = FcmStub::start().await;
    *stub.answer.lock().unwrap() = (
        404,
        r#"{"error":{"code":404,"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}"#
            .into(),
    );
    let gw = fcm_gateway("fcm-gone", &stub, true);
    gw.up().await;
    let cookie = gw.cookie("phone");
    subscribe_fcm(&gw, &cookie, &Subscriber::new(), "reg:gone").await;
    assert_eq!(gw.store().pushes().unwrap().len(), 1);
    gw.hold_send();
    stub.next().await; // the mint
    stub.next().await; // the refused message
    let store = gw.store();
    let deadline = std::time::Instant::now() + WAIT;
    while !store.pushes().unwrap().is_empty() {
        assert!(
            std::time::Instant::now() < deadline,
            "the subscription stays"
        );
        tokio::task::yield_now().await;
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn without_an_fcm_service_the_subscription_is_kept_and_nothing_is_sent() {
    let stub = FcmStub::start().await;
    let gw = fcm_gateway("fcm-none", &stub, false);
    gw.up().await;
    let cookie = gw.cookie("phone");
    subscribe_fcm(&gw, &cookie, &Subscriber::new(), "reg:kept").await;
    gw.hold_send();
    gw.hold_send();
    let quiet = tokio::time::timeout(Duration::from_millis(800), stub.next()).await;
    assert!(quiet.is_err(), "nothing reaches Google");
    assert_eq!(gw.store().pushes().unwrap().len(), 1);
    gw.shutdown().await;
}

// ---- APNs (the iOS app's push) ----

const APNS_ACCOUNT: &str = "ABCDE12345.KEY0000001.io.github.yansigit.zephyr";

/// A gateway whose vault holds an `apns` service (test key); APNs production is `stub`'s
/// `/prod`, the sandbox its `/dev`.
fn apns_gateway(name: &str, stub: &FcmStub) -> Gateway {
    let home = new_home(name);
    let key = data_encoding::BASE64.encode(include_bytes!("fixtures/apns-test-key.p8"));
    let vault = format!(
        "[[service]]\nname = \"apns\"\nprovider = \"apple\"\naccount = \"{APNS_ACCOUNT}\"\nkey = \"{key}\"\n"
    );
    std::fs::write(home.join("vault.toml"), vault).unwrap();
    let origin = stub.origin.clone();
    start_in(
        &home,
        free_port(),
        "[approvals]\npreset = \"manual\"\n",
        move |cfg| {
            cfg.apns_api = format!("{origin}/prod");
            cfg.apns_sandbox_api = format!("{origin}/dev");
        },
    )
}

async fn subscribe_apns(gw: &Gateway, cookie: &str, token: &str) {
    let body = Subscriber::new().subscription(&format!("apns:{token}"));
    let res = (gw.req(reqwest::Method::POST, "/api/push"))
        .header("Cookie", cookie)
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 204);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_apns_subscription_gets_an_alert_with_no_content() {
    let stub = FcmStub::start().await;
    let gw = apns_gateway("apns-card", &stub);
    gw.up().await;
    let cookie = gw.cookie("iphone");
    let token = "a1".repeat(32);
    subscribe_apns(&gw, &cookie, &token).await;
    let id = gw.hold_send();
    let (path, headers, body) = stub.next().await;
    assert_eq!(path, format!("/prod/3/device/{token}"));
    assert_eq!(headers["apns-topic"], "io.github.yansigit.zephyr");
    assert_eq!(headers["apns-push-type"], "alert");
    assert_eq!(headers["apns-priority"], "10");
    assert_eq!(headers["apns-collapse-id"], format!("card-{id}"));
    // The provider token is the test key's ES256 over Apple's header and claims.
    let jwt = (headers["authorization"].to_str().unwrap())
        .strip_prefix("bearer ")
        .or_else(|| {
            headers["authorization"]
                .to_str()
                .unwrap()
                .strip_prefix("Bearer ")
        })
        .unwrap()
        .to_string();
    let parts: Vec<_> = jwt.split('.').collect();
    let header: Value = serde_json::from_slice(&b64_decode(&json!(parts[0]))).unwrap();
    assert_eq!(header, json!({"alg": "ES256", "kid": "KEY0000001"}));
    let sent: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        sent["body"],
        json!({"kind": "card", "id": id, "quick": true})
    );
    assert_eq!(
        sent["aps"]["alert"]["title"],
        format!("zephyr: approve #{id}")
    );
    assert!(
        !sent.to_string().contains("a@x.org"),
        "content leaked: {sent}"
    );
    // A reply: a lower priority, its own collapse id, and the same provider token (cached).
    gw.store().notify("web", "web", "[zephyr] hi").unwrap();
    let (_, headers, body) = stub.next().await;
    assert_eq!(headers["apns-priority"], "5");
    assert_eq!(headers["apns-collapse-id"], "reply");
    assert!(headers["authorization"].to_str().unwrap().ends_with(&jwt));
    assert!(!String::from_utf8(body).unwrap().contains("hi"));
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bad_apns_token_is_tried_on_the_sandbox_then_dropped() {
    let stub = FcmStub::start().await;
    *stub.answer.lock().unwrap() = (400, r#"{"reason":"BadDeviceToken"}"#.into());
    let gw = apns_gateway("apns-bad", &stub);
    gw.up().await;
    let cookie = gw.cookie("iphone");
    let token = "b2".repeat(32);
    subscribe_apns(&gw, &cookie, &token).await;
    gw.hold_send();
    assert_eq!(stub.next().await.0, format!("/prod/3/device/{token}"));
    assert_eq!(stub.next().await.0, format!("/dev/3/device/{token}"));
    let store = gw.store();
    let deadline = std::time::Instant::now() + WAIT;
    while !store.pushes().unwrap().is_empty() {
        assert!(
            std::time::Instant::now() < deadline,
            "the subscription stays"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    gw.shutdown().await;
}

/// The Android app is its own WebAuthn authenticator: what it builds (mobile/test/vectors,
/// written by its Jest test) must pass the daemon's own checks, byte for byte.
#[test]
fn the_android_apps_registration_and_assertion_pass_the_daemons_checks() {
    use zephyr::web::passkey;
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../mobile/test/vectors/webauthn.json");
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let host = v["host"].as_str().unwrap();
    let challenge = |c: &Value| <[u8; 32]>::try_from(b64_decode(c)).unwrap();

    let created = passkey::created(&v["registration"]["body"]).unwrap();
    let point = passkey::check_created(host, &challenge(&v["registration"]["challenge"]), &created)
        .unwrap();
    assert_eq!(
        data_encoding::HEXLOWER.encode(&point),
        v["publicKey"]["point"].as_str().unwrap()
    );

    let a = &v["assertion"];
    let stored = a["storedCountBefore"].as_u64().unwrap() as u32;
    let assertion = passkey::assertion(&a["body"]).unwrap();
    let count = passkey::verify(
        host,
        &challenge(&a["challenge"]),
        &point,
        stored,
        &assertion,
    );
    assert_eq!(count, Ok(a["counter"].as_u64().unwrap() as u32));
    // The same assertion is refused on another host and once its count has been stored.
    let again = passkey::assertion(&a["body"]).unwrap();
    assert!(passkey::verify(
        "other.test",
        &challenge(&a["challenge"]),
        &point,
        stored,
        &again
    )
    .is_err());
    let again = passkey::assertion(&a["body"]).unwrap();
    assert!(passkey::verify(
        host,
        &challenge(&a["challenge"]),
        &point,
        count.unwrap(),
        &again
    )
    .is_err());
}

// ---- the meeting helper (DESIGN §4.27) ----

impl Ws {
    /// A meeting method's result; panics on an error.
    async fn meeting(&mut self, method: &str, params: Value) -> Value {
        let answer = self.rpc(&format!("zephyr.meeting_{method}"), params).await;
        assert!(answer["error"].is_null(), "{method}: {answer}");
        answer["result"].clone()
    }

    /// A meeting method's error code, which it must give.
    async fn meeting_err(&mut self, method: &str, params: Value) -> i64 {
        let answer = self.rpc(&format!("zephyr.meeting_{method}"), params).await;
        assert!(answer["result"].is_null(), "{method} should fail: {answer}");
        answer["error"]["code"].as_i64().unwrap()
    }
}

async fn meeting_ws(name: &str) -> (Gateway, Ws) {
    let gw = start(name);
    gw.up().await;
    let ws = gw.ws(&gw.cookie("phone")).await;
    (gw, ws)
}

#[tokio::test(flavor = "multi_thread")]
async fn meetings_are_made_read_changed_listed_and_deleted() {
    let (gw, mut ws) = meeting_ws("meeting-crud").await;
    assert_eq!(ws.meeting("list", json!({})).await, json!({"meetings": []}));
    let cards = json!([
        {"text": "근황: 이직 후 팀 분위기", "kw": "팀 분위기"},
        {"text": "지난번 약속: 포트폴리오 링크 보내기", "who": "ai"},
    ]);
    let m = ws
        .meeting(
            "save",
            json!({"title": "김OO 커피챗", "kind": "chat", "play": "real", "person": "김OO",
                   "purpose": "추천 부탁", "cards": cards}),
        )
        .await;
    let id = m["id"].as_i64().unwrap();
    assert_eq!(
        (&m["phase"], &m["play"], &m["minutes"], &m["lang"]),
        (&json!("prep"), &Value::Null, &json!(30), &json!("en")),
        "chat forces play null, and English is the default: {m}"
    );
    assert_eq!(
        (&m["show"], &m["aids"], &m["cur"]),
        (&json!([]), &json!([]), &json!(0))
    );
    assert_eq!(m["cards"][0]["kw"], "팀 분위기");
    assert_eq!(m["cards"][1]["who"], "ai");
    assert_eq!(
        (&m["notes"], &m["wrap"], &m["problem"]),
        (&json!([]), &Value::Null, &Value::Null)
    );
    assert_eq!(ws.meeting("get", json!({"id": id})).await, m);

    // Editing: a card with an id keeps it; one without is new; one left out goes (prep).
    let first = m["cards"][0]["id"].clone();
    let edit = json!({"id": id, "title": "커피챗", "minutes": 20,
        "cards": [{"id": first, "text": "근황: 팀 분위기", "kw": "팀 분위기"}, {"text": "물어볼 것: 채용 일정"}]});
    let m = ws.meeting("save", edit).await;
    assert_eq!(
        (&m["title"], &m["minutes"], &m["person"]),
        (&json!("커피챗"), &json!(20), &json!("김OO"))
    );
    let texts: Vec<&str> = (m["cards"].as_array().unwrap().iter())
        .map(|c| c["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["근황: 팀 분위기", "물어볼 것: 채용 일정"]);
    assert_eq!(m["cards"][0]["id"], first);

    // A coding meeting takes a built-in problem, and its length.
    let problems = ws.meeting("problems", json!({})).await;
    let list = problems["problems"].as_array().unwrap();
    assert!(list.len() >= 3, "{problems}");
    assert!(list
        .iter()
        .all(|p| p["reqs"].as_array().unwrap().len() >= 3 && p["ladder"].is_null()));
    let pid = list[0]["id"].clone();
    let code = ws
        .meeting(
            "save",
            json!({"title": "연습", "kind": "coding", "problem_id": pid}),
        )
        .await;
    assert_eq!(
        (&code["play"], &code["problem"]["id"]),
        (&json!("practice"), &pid)
    );
    assert_eq!(code["minutes"], list[0]["minutes"]);
    assert_eq!(code["problem"]["reqs"], list[0]["reqs"]);

    let listed = ws.meeting("list", json!({})).await;
    let ids: Vec<i64> = (listed["meetings"].as_array().unwrap().iter())
        .map(|m| m["id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, [code["id"].as_i64().unwrap(), id], "newest first");
    assert!(
        listed["meetings"][0]["cards"].is_null(),
        "the list is brief"
    );

    assert_eq!(ws.meeting("delete", json!({"id": id})).await, json!({}));
    assert_eq!(ws.meeting_err("get", json!({"id": id})).await, -32000);
    assert_eq!(ws.meeting_err("delete", json!({"id": id})).await, -32000);
    let db = rusqlite::Connection::open(gw.home.join("state.db")).unwrap();
    let cards: i64 = db
        .query_row(
            "SELECT count(*) FROM meeting_cards WHERE meeting = ?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(cards, 0, "its cards went with it");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_meeting_runs_from_start_to_wrap_up() {
    let (gw, mut ws) = meeting_ws("meeting-flow").await;
    let m = ws
        .meeting(
            "save",
            json!({"title": "커피챗", "kind": "chat", "person": "김OO", "lang": "ko",
                   "cards": [{"text": "근황: 다시 연락드릴게요"},
                             {"text": "포트폴리오 링크 보내기", "todo": true}]}),
        )
        .await;
    let id = m["id"].as_i64().unwrap();
    assert_eq!(
        (&m["cards"][0]["todo"], &m["cards"][1]["todo"]),
        (&json!(false), &json!(true)),
        "a card is a promise (약속) only when marked"
    );
    assert_eq!(
        ws.meeting_err("note", json!({"id": id, "text": "x"})).await,
        -32602,
        "not live yet"
    );
    assert_eq!(
        ws.meeting_err("wrap", json!({"id": id, "step": 2})).await,
        -32602,
        "not ended"
    );
    let live = ws.meeting("start", json!({"id": id})).await;
    assert_eq!(live["phase"], "live");
    let started = live["started"].as_i64().unwrap();
    assert!(started >= m["created"].as_i64().unwrap());
    assert_eq!(
        ws.meeting("start", json!({"id": id})).await["started"],
        started,
        "idempotent"
    );

    // Cards may be added and moved through while live, not removed.
    let two = live["cards"][1]["id"].clone();
    let one = live["cards"][0]["id"].clone();
    let keep_one = json!({"id": id, "cards": [{"id": two, "text": "포트폴리오 링크 보내기"}]});
    assert_eq!(ws.meeting_err("save", keep_one).await, -32602);
    let set = ws
        .meeting(
            "set",
            json!({"id": id, "cur": 1, "done": {"card_id": one, "on": true}}),
        )
        .await;
    assert_eq!(
        (&set["cur"], &set["cards"][0]["done"]),
        (&json!(1), &json!(true))
    );
    let added = json!({"id": id, "cards": [{"id": one, "text": "근황: 다시 연락드릴게요"},
        {"id": two, "text": "포트폴리오 링크 보내기"}, {"text": "다음 만남 잡기"}]});
    let m = ws.meeting("save", added).await;
    assert_eq!(m["cards"].as_array().unwrap().len(), 3);
    assert_eq!(
        m["cards"][0]["done"], true,
        "an edited card keeps its check"
    );
    assert_eq!(
        m["cards"][1]["todo"], true,
        "and its promise when the edit leaves it out"
    );

    let note = ws
        .meeting("note", json!({"id": id, "text": "채용 공고 다음 달"}))
        .await;
    assert_eq!(note["note"]["text"], "채용 공고 다음 달");
    assert!(note["note"]["at"].as_i64().unwrap() >= started);
    assert_eq!(note["note"]["card"], 1, "taken on the card at cur");
    let mark = ws.meeting("note", json!({"id": id})).await["note"].clone();
    assert_eq!(mark["text"], "", "a one-tap mark");
    assert_eq!(mark["card"], Value::Null, "a mark is the time alone");
    let named = ws
        .meeting("note", json!({"id": id, "text": "첫 카드 때", "card": 0}))
        .await["note"]
        .clone();
    assert_eq!(named["card"], 0, "the card the app names");
    ws.meeting("note_rm", json!({"id": id, "note_id": named["id"]}))
        .await;
    assert_eq!(
        ws.meeting_err("note", json!({"id": id, "card": 3})).await,
        -32602,
        "no such card"
    );
    let wrong = ws
        .meeting("note", json!({"id": id, "text": "잘못 누름"}))
        .await["note"]
        .clone();
    assert_eq!(
        ws.meeting("note_rm", json!({"id": id, "note_id": wrong["id"]}))
            .await,
        json!({})
    );
    assert_eq!(
        ws.meeting_err("note_rm", json!({"id": id, "note_id": wrong["id"]}))
            .await,
        -32000
    );
    ws.meeting("note", json!({"id": id, "text": "할 일: 이력서 보내기"}))
        .await;
    let notes = ws.meeting("get", json!({"id": id})).await["notes"].clone();
    assert_eq!(notes.as_array().unwrap().len(), 3, "{notes}");
    assert_eq!(notes[0]["card"], 1, "the card is stored: {notes}");

    let ended = ws.meeting("end", json!({"id": id})).await;
    assert_eq!(ended["phase"], "wrap");
    assert!(ended["ended"].as_i64().unwrap() >= started);
    let wrap = &ended["wrap"];
    let summary = wrap["summary"].as_array().unwrap();
    assert_eq!(summary.len(), 3, "{wrap}");
    assert!(
        summary[0]
            .as_str()
            .unwrap()
            .ends_with("분 · 채용 공고 다음 달"),
        "{wrap}"
    );
    assert!(
        (summary[1].as_str().unwrap()).ends_with("분 · ★ 표시"),
        "a mark without a card is its time: {wrap}"
    );
    let actions: Vec<&str> = (wrap["actions"].as_array().unwrap().iter())
        .map(|a| a["text"].as_str().unwrap())
        .collect();
    assert_eq!(
        actions,
        ["포트폴리오 링크 보내기", "이력서 보내기"],
        "the promise card and the 할 일 note, not the card that only says 연락"
    );
    assert_eq!(wrap["draft"]["to"], "");
    assert_eq!(wrap["draft"]["subject"], "김OO님, 오늘 감사했습니다");
    assert!(wrap["draft"]["body"]
        .as_str()
        .unwrap()
        .contains("- 이력서 보내기"));
    assert_eq!(wrap["step"], 1);
    // Ending again keeps the edits; notes still go in after the end.
    let edits = json!({"id": id, "step": 2, "summary": ["고친 요약"],
        "actions": [{"text": "링크 보내기", "due": "내일", "on": false}],
        "draft": {"to": "kim@example.com"}});
    let saved = ws.meeting("wrap", edits).await;
    assert_eq!(saved["wrap"]["summary"], json!(["고친 요약"]));
    assert_eq!(
        saved["wrap"]["actions"],
        json!([{"text": "링크 보내기", "due": "내일", "on": false}])
    );
    assert_eq!(saved["wrap"]["draft"]["to"], "kim@example.com");
    assert_eq!(
        saved["wrap"]["draft"]["subject"], "김OO님, 오늘 감사했습니다",
        "kept"
    );
    assert_eq!(
        ws.meeting("end", json!({"id": id})).await["wrap"],
        saved["wrap"]
    );
    ws.meeting("note", json!({"id": id, "text": "나중에 생각난 것"}))
        .await;
    assert_eq!(ws.meeting_err("start", json!({"id": id})).await, -32602);
    assert_eq!(
        ws.meeting_err("save", json!({"id": id, "cards": []})).await,
        -32602
    );
    assert_eq!(
        ws.meeting_err("wrap", json!({"id": id, "step": 4})).await,
        -32602
    );

    // An interview or coding meeting gets no draft.
    let iv = ws
        .meeting("save", json!({"title": "면접", "kind": "interview"}))
        .await;
    ws.meeting("start", json!({"id": iv["id"]})).await;
    let ended = ws.meeting("end", json!({"id": iv["id"]})).await;
    assert_eq!(
        ended["wrap"]["draft"],
        json!({"to": "", "subject": "", "body": ""})
    );
    assert_eq!(
        ws.meeting("delete", json!({"id": iv["id"]})).await,
        json!({})
    );
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_meeting_rules_are_kept_by_the_server() {
    let (gw, mut ws) = meeting_ws("meeting-rules").await;
    let chat = ws
        .meeting("save", json!({"title": "c", "kind": "chat"}))
        .await["id"]
        .clone();
    let iv = ws
        .meeting(
            "save",
            json!({"title": "i", "kind": "interview", "play": "real",
        "cards": [{"text": "결제 장애, 3일 만에 복구"}]}),
        )
        .await;
    let id = iv["id"].clone();
    assert_eq!(iv["play"], "real");
    // Rule 1: a real one begins with the owner's own notes, and a chat has no switches.
    let own = json!(["left", "notice", "order", "cards", "qs", "blank"]);
    assert_eq!((&iv["aids"], &iv["told"]), (&own, &Value::Null));
    for p in [
        json!({"id": chat, "aids": ["left"]}),
        json!({"id": chat, "play": "practice"}),
        json!({"id": id, "aids": ["everything"]}),
        json!({"id": id, "told": "maybe"}),
        // Nobody can say yes to nothing.
        json!({"id": id, "told": "yes"}),
    ] {
        assert_eq!(ws.meeting_err("set", p.clone()).await, -32602, "{p}");
    }
    // Rule 2: what a model makes waits for the other side's yes.
    let m = ws
        .meeting("set", json!({"id": id, "aids": ["left", "hints"]}))
        .await;
    assert_eq!(
        (&m["aids"], &m["show"]),
        (&json!(["left", "hints"]), &json!(["left"]))
    );
    let m = ws.meeting("set", json!({"id": id, "told": "yes"})).await;
    assert_eq!(m["show"], json!(["left", "hints"]));
    let m = ws
        .meeting("set", json!({"id": id, "play": "practice"}))
        .await;
    assert_eq!(
        (&m["play"], &m["show"], &m["told"]),
        (
            &json!("practice"),
            &json!(["left", "um", "loud", "face", "hints"]),
            &Value::Null
        ),
        "with the coach, and nobody is told of a practice"
    );
    // Made real again, by either method, that group is off.
    let m = ws.meeting("set", json!({"id": id, "play": "real"})).await;
    assert_eq!((&m["aids"], &m["told"]), (&json!(["left"]), &Value::Null));
    ws.meeting("set", json!({"id": id, "play": "practice"}))
        .await;
    // The microphone: off by default, one meeting at a time, never in a real coding test.
    assert_eq!(m["mic"], false);
    let m = ws.meeting("set", json!({"id": chat, "mic": true})).await;
    assert_eq!(m["mic"], true, "{m}");
    let m = ws.meeting("set", json!({"id": id, "mic": true})).await;
    assert_eq!((&m["mic"], &m["play"]), (&json!(true), &json!("practice")));
    let test = json!({"title": "t", "kind": "coding"});
    let test = ws.meeting("save", test).await["id"].clone();
    ws.meeting("set", json!({"id": test, "mic": true})).await;
    let m = ws.meeting("set", json!({"id": test, "play": "real"})).await;
    assert_eq!(m["mic"], false, "a real test turns it off");
    assert_eq!(
        ws.meeting_err("set", json!({"id": test, "mic": true}))
            .await,
        -32602
    );
    // The same by `meeting_save`; and a refused call changes nothing.
    ws.meeting("set", json!({"id": id, "aids": ["left", "hints"]}))
        .await;
    let m = ws.meeting("save", json!({"id": id, "play": "real"})).await;
    assert_eq!(m["aids"], json!(["left"]));
    assert_eq!(
        ws.meeting_err("set", json!({"id": id, "aids": ["cards"], "cur": 9}))
            .await,
        -32602
    );
    assert_eq!(
        ws.meeting("get", json!({"id": id})).await["aids"],
        json!(["left"])
    );
    // No rung while the hints are off, nor before the start even with it on.
    assert_eq!(
        ws.meeting_err("ladder", json!({"id": id, "rung": 1})).await,
        -32602
    );
    let on = json!({"id": id, "play": "practice", "aids": ["cards", "hints"]});
    ws.meeting("set", on).await;
    assert_eq!(
        ws.meeting_err("ladder", json!({"id": id, "rung": 1})).await,
        -32602,
        "not live"
    );
    ws.meeting("start", json!({"id": id})).await;
    assert_eq!(
        ws.meeting("ladder", json!({"id": id, "rung": 1})).await["rung"],
        1
    );
    // Rule 3: play is fixed once live, by either method, so practice can't be made real or
    // back; the same play again is no change.
    assert_eq!(
        ws.meeting_err("set", json!({"id": id, "play": "real"}))
            .await,
        -32602
    );
    assert_eq!(
        ws.meeting_err("save", json!({"id": id, "play": "real"}))
            .await,
        -32602
    );
    let m = ws
        .meeting("set", json!({"id": id, "play": "practice"}))
        .await;
    assert_eq!(
        (&m["play"], &m["show"]),
        (&json!("practice"), &json!(["cards", "hints"]))
    );
    let real = ws
        .meeting(
            "save",
            json!({"title": "r", "kind": "interview", "play": "real"}),
        )
        .await["id"]
        .clone();
    ws.meeting("start", json!({"id": real})).await;
    assert_eq!(
        ws.meeting_err(
            "set",
            json!({"id": real, "play": "practice", "aids": ["hints"]})
        )
        .await,
        -32602,
        "real stays real"
    );
    let m = ws
        .meeting(
            "set",
            json!({"id": real, "aids": ["order", "hints"], "told": "yes"}),
        )
        .await;
    assert_eq!(
        (&m["play"], &m["aids"]),
        (&json!("real"), &json!(["order", "hints"]))
    );
    // The end forgets the yes, closes the ladder and freezes `set`.
    ws.meeting("end", json!({"id": id})).await;
    let ended = ws.meeting("end", json!({"id": real})).await;
    assert_eq!(
        (&ended["told"], &ended["aids"]),
        (&Value::Null, &json!(["order"]))
    );
    assert_eq!(
        ws.meeting_err("ladder", json!({"id": id, "rung": 1})).await,
        -32602
    );
    for p in [
        json!({"id": id, "aids": ["left"]}),
        json!({"id": real, "aids": []}),
        json!({"id": id, "cur": 0}),
    ] {
        assert_eq!(ws.meeting_err("set", p.clone()).await, -32602, "{p}");
    }
    ws.meeting("note", json!({"id": id, "text": "끝난 뒤 메모"}))
        .await;
    // A chat never takes a play, whatever is sent.
    let m = ws
        .meeting("save", json!({"id": chat, "play": "practice"}))
        .await;
    assert_eq!(m["play"], Value::Null);
    gw.shutdown().await;
}

/// Turns on exactly `aids` in a real test, with the yes they need, if there are any.
async fn allow(ws: &mut Ws, id: &Value, aids: &Value) -> Value {
    let mut p = json!({"id": id, "aids": aids});
    if aids != &json!([]) {
        p["told"] = json!("yes");
    }
    ws.meeting("set", p).await
}

#[tokio::test(flavor = "multi_thread")]
async fn a_real_coding_meeting_sends_only_what_was_approved() {
    let (gw, mut ws) = meeting_ws("meeting-timer-only").await;
    let m = ws
        .meeting(
            "save",
            json!({"title": "c", "kind": "coding", "play": "real", "problem_id": "pair"}),
        )
        .await;
    let id = m["id"].clone();
    let keys = |m: &Value| {
        let mut k: Vec<String> = m["problem"].as_object().unwrap().keys().cloned().collect();
        k.sort();
        k
    };
    // Rule 5: timer only, so the problem keeps its name and length but not its text.
    // n_reqs stays, so the wrap can say "1/4" after the requirements are gone.
    assert_eq!(keys(&m), ["id", "level", "minutes", "n_reqs", "title"]);
    ws.meeting("start", json!({"id": id})).await;
    assert_eq!(
        keys(&ws.meeting("get", json!({"id": id})).await),
        ["id", "level", "minutes", "n_reqs", "title"]
    );
    // Each aid brings its own part and no other.
    let on = ws
        .meeting("set", json!({"id": id, "aids": ["reading"], "told": "yes"}))
        .await;
    assert!(
        on["problem"]["text"].is_string() && on["problem"]["example"].is_array(),
        "{on}"
    );
    let on = ws
        .meeting(
            "set",
            json!({"id": id, "aids": ["breaks", "reqs"], "told": "yes"}),
        )
        .await;
    assert!(
        on["problem"]["reqs"].is_array()
            && on["problem"]["text"].is_null()
            && on["problem"]["example"].is_null(),
        "{on}"
    );
    let off = ws.meeting("set", json!({"id": id, "aids": []})).await;
    assert!(
        off["problem"]["text"].is_null() && off["problem"]["reqs"].is_null(),
        "{off}"
    );
    let two = json!({"title": "2", "kind": "coding", "play": "real", "cards": [{"text": "Mine"}]});
    let id2 = ws.meeting("save", two).await["id"].clone();
    ws.meeting("start", json!({"id": id2})).await;
    let ended = ws.meeting("end", json!({"id": id})).await;
    assert!(ended["problem"]["text"].is_null(), "{ended}");
    assert_eq!(ended["problem"]["n_reqs"], 5, "{ended}");
    // Ticked but not said yes to, nothing goes out either.
    let m = ws
        .meeting("set", json!({"id": id2, "aids": ["steps", "left"]}))
        .await;
    assert_eq!(
        (&m["show"], &m["minutes"], &m["cards"]),
        (&json!([]), &Value::Null, &json!([])),
        "{m}"
    );
    ws.meeting("delete", json!({"id": id2})).await;
    // The owner's own steps and checks, live: only the ones ticked.
    let cards = json!([{"text": "Read it twice"}, {"text": "Empty input", "tag": "check"}]);
    let own = json!({"title": "o", "kind": "coding", "play": "real", "cards": cards});
    let own = ws.meeting("save", own).await;
    assert_eq!(own["cards"].as_array().unwrap().len(), 2, "theirs to edit");
    let id = own["id"].clone();
    let texts = |m: &Value| -> Vec<String> {
        (m["cards"].as_array().unwrap().iter())
            .map(|c| c["text"].as_str().unwrap().to_string())
            .collect()
    };
    let live = ws.meeting("start", json!({"id": id})).await;
    assert!(texts(&live).is_empty(), "{live}");
    for (aids, want) in [
        (json!(["steps"]), vec!["Read it twice"]),
        (json!(["checks"]), vec!["Empty input"]),
        (json!(["place", "breaks", "reqs", "reading"]), vec![]),
    ] {
        let m = allow(&mut ws, &id, &aids).await;
        assert_eq!(texts(&m), want);
    }
    // The rest of what an unticked aid has: the marks, the stages, the checks made, the lines.
    let lines = json!(["Return a pair", "Keep order"]);
    ws.meeting("save", json!({"id": id, "reqs_custom": lines}))
        .await;
    ws.meeting(
        "set",
        json!({"id": id, "stage": "Read", "req": {"index": 0}}),
    )
    .await;
    ws.meeting("note", json!({"id": id, "text": "A thought"}))
        .await;
    for (aids, notes, stages, done, reqs, read) in [
        (json!([]), 0, 0, 0, false, false),
        (json!(["breaks", "steps", "checks"]), 0, 0, 0, false, false),
        (json!(["place"]), 1, 1, 0, false, false),
        (json!(["reqs"]), 0, 0, 1, true, false),
        (json!(["reading"]), 0, 0, 0, false, true),
    ] {
        allow(&mut ws, &id, &aids).await;
        let m = ws.meeting("get", json!({"id": id})).await;
        let n = |key: &str| m[key].as_array().unwrap().len();
        assert_eq!(
            (n("notes"), n("stages"), n("reqs_done")),
            (notes, stages, done),
            "{aids}: {m}"
        );
        let p = &m["problem"];
        assert_eq!(
            (p["reqs"].is_array(), p["lines"].is_array()),
            (reqs, read),
            "{aids}: {m}"
        );
        assert_eq!(m["reqs_custom"].is_array(), reqs, "{aids}: {m}");
        let all = m.to_string();
        assert_eq!(all.contains("Keep order"), reqs || read, "{aids}: {m}");
    }
    let ended = ws.meeting("end", json!({"id": id})).await;
    assert_eq!(texts(&ended).len(), 2, "nothing is lost: {ended}");
    assert_eq!(ended["notes"].as_array().unwrap().len(), 1, "{ended}");
    // The HUD reads a planned one the same way; the window it is written in has it whole.
    let plan = json!({"title": "p", "kind": "coding", "play": "real", "cards": cards,
                      "reqs_custom": lines});
    let id = ws.meeting("save", plan).await["id"].clone();
    let whole = ws.meeting("get", json!({"id": id})).await;
    assert_eq!(texts(&whole).len(), 2, "{whole}");
    let hud = ws.meeting("get", json!({"id": id, "view": "hud"})).await;
    assert!(
        texts(&hud).is_empty() && hud["reqs_custom"].is_null() && hud["problem"]["reqs"].is_null(),
        "{hud}"
    );
    // Practice keeps the whole problem.
    let p = ws
        .meeting(
            "save",
            json!({"title": "p", "kind": "coding", "problem_id": "pair"}),
        )
        .await;
    assert!(p["problem"]["text"].is_string() && p["problem"]["reqs"].is_array());
    gw.shutdown().await;
}

/// Every switch of an interview by itself, in a practice and in a real one: what is off never goes
/// out, whichever it is.
#[tokio::test(flavor = "multi_thread")]
async fn an_interview_sends_only_what_is_on() {
    let (gw, mut ws) = meeting_ws("meeting-switches").await;
    let steps = json!([{"lines": ["STORY line"], "keys": "KEYS one"}, {}, {"lines": ["did it"]}]);
    let cards = json!([
        {"text": "x", "name": "NAME", "steps": steps},
        {"text": "WHYUS a small team", "tag": "they_ask"},
        {"text": "MYQ first days", "tag": "my_q"},
        {"text": "BLANK a moment", "tag": "if_blank"}]);
    for play in ["practice", "real"] {
        let m =
            json!({"title": "s", "kind": "interview", "play": play, "minutes": 47, "cards": cards});
        let m = ws.meeting("save", m).await;
        assert_eq!(m["cards"][0]["steps"][0]["keys"], "KEYS one", "{m}");
        assert_eq!(
            m["cards"][0]["steps"][1]["lines"],
            json!([]),
            "empty stays empty"
        );
        let id = m["id"].clone();
        ws.meeting("start", json!({"id": id})).await;
        ws.meeting("note", json!({"id": id, "text": "ASKED it"}))
            .await;
        for aid in [
            "", "left", "notice", "talk", "order", "cards", "qs", "blank", "pick", "hints",
        ] {
            let aids: Vec<&str> = [aid].into_iter().filter(|a| !a.is_empty()).collect();
            let told = play == "real" && ["pick", "hints"].contains(&aid);
            let m = ws.meeting("set", json!({"id": id, "aids": aids})).await;
            assert_eq!(m["show"], json!(if told { vec![] } else { aids }), "{m}");
            let all = ws.meeting("get", json!({"id": id})).await.to_string();
            for (word, of) in [
                ("STORY", "cards"),
                ("KEYS", "cards"),
                ("NAME", "cards"),
                ("WHYUS", "cards"),
                ("ASKED", "cards"),
                ("MYQ", "qs"),
                ("BLANK", "blank"),
            ] {
                assert_eq!(
                    all.contains(word),
                    aid == of,
                    "{word} with {aid} in {play}: {all}"
                );
            }
            let timed = ["left", "notice"].contains(&aid);
            assert_eq!(all.contains("\"minutes\":47"), timed, "{aid}: {all}");
        }
        // Each card keeps its place among them all.
        let m = ws.meeting("set", json!({"id": id, "aids": ["qs"]})).await;
        assert_eq!(m["cards"][0]["i"], 2);
        let over = ws.meeting("end", json!({"id": id})).await;
        assert_eq!(
            over["cards"].as_array().unwrap().len(),
            4,
            "nothing is lost"
        );
    }
    let long = json!([{"lines": ["1", "2", "3", "4"]}]);
    let bad = json!({"title": "l", "kind": "interview", "cards": [{"text": "x", "steps": long}]});
    assert_eq!(ws.meeting_err("save", bad).await, -32602);
    gw.shutdown().await;
}

/// The coach: numbers after the end, once; the answers' words only with the switch and the yes, only
/// to the model, and never kept.
#[tokio::test(flavor = "multi_thread")]
async fn the_coach_keeps_numbers_and_never_words() {
    let stub = FcmStub::start().await;
    let origin = stub.origin.clone();
    let home = new_home("meeting-coach");
    std::fs::write(home.join("vault.toml"), HINTS_VAULT).unwrap();
    let gw = start_in(&home, free_port(), "", move |cfg| cfg.hints_api = origin);
    gw.up().await;
    let mut ws = gw.ws(&gw.cookie("phone")).await;
    let new = |play: &str| json!({"title": "c", "kind": "interview", "play": play, "cards": [{"text": "x"}]});
    let heard = |fillers: i64| {
        json!({"words": 1000 - fillers, "fillers": fillers, "talk": 420.5, "answers": 2,
               "longest": 100.0, "texts": ["SECRET we split it", "SECRET and then"]})
    };
    let bring = |id: &Value, mut v: Value| {
        v["id"] = id.clone();
        v
    };
    // On in a practice, off in a real one.
    let m = ws.meeting("save", new("practice")).await;
    for aid in ["um", "loud", "face"] {
        assert!(m["show"].as_array().unwrap().contains(&json!(aid)), "{m}");
    }
    let real = ws.meeting("save", new("real")).await;
    assert_eq!(
        real["aids"],
        json!(["left", "notice", "order", "cards", "qs", "blank"])
    );
    // Five practices with the live note alone: numbers, and no model is asked whatever is sent.
    for i in 0..5 {
        let id = ws.meeting("save", new("practice")).await["id"].clone();
        ws.meeting("start", json!({"id": id})).await;
        let early = bring(&id, heard(60));
        assert_eq!(ws.meeting_err("coach", early).await, -32602, "not over yet");
        let over = ws.meeting("end", json!({"id": id})).await;
        assert_eq!(
            over["coach"],
            json!({"view": null}),
            "expected, not there yet"
        );
        let v = ws.meeting("coach", bring(&id, heard(60 + i))).await;
        assert_eq!(v["coach"]["view"]["facts"][0]["level"], Value::Null, "{v}");
        assert_eq!(v["coach"]["view"]["facts"][0]["n"], i);
        assert_eq!(
            ws.meeting_err("coach", bring(&id, heard(1))).await,
            -32602,
            "once"
        );
    }
    // Then the next is next to them.
    let id = m["id"].clone();
    ws.meeting("start", json!({"id": id})).await;
    ws.meeting("end", json!({"id": id})).await;
    assert_eq!(
        ws.meeting_err("coach", json!({"id": id, "words": -1}))
            .await,
        -32602
    );
    let v = ws.meeting("coach", bring(&id, heard(20))).await;
    assert_eq!(
        (
            &v["coach"]["view"]["facts"][0]["level"],
            &v["coach"]["view"]["good"]
        ),
        (&json!("up"), &json!("fillers")),
        "{v}"
    );
    let mut got = stub.got.lock().await;
    assert!(got.try_recv().is_err(), "nobody was asked");
    drop(got);
    drop(ws);

    // A real one: with the switch but no yes nobody is asked; with it, once.
    let mut ws = gw.ws(&gw.cookie("laptop")).await;
    for told in [Value::Null, json!("yes")] {
        let id = ws.meeting("save", new("real")).await["id"].clone();
        let mut set = json!({"id": id, "aids": ["um", "content"]});
        if told == "yes" {
            set["told"] = told.clone();
        }
        ws.meeting("set", set).await;
        ws.meeting("start", json!({"id": id})).await;
        ws.meeting("end", json!({"id": id})).await;
        let v = ws.meeting("coach", bring(&id, heard(60))).await["coach"]["view"].clone();
        if told == "yes" {
            assert_eq!(
                (&v["results"], &v["missing"]),
                (&json!(1), &json!(3)),
                "{v}"
            );
            let (_, _, body) = stub.next().await;
            assert!(String::from_utf8_lossy(&body).contains("SECRET"));
        } else {
            assert_eq!(v["results"], Value::Null, "{v}");
        }
        assert_eq!(
            ws.meeting("get", json!({"id": id})).await["coach"]["view"],
            v
        );
    }
    // With the coach off there is nothing to bring.
    let id = real["id"].clone();
    ws.meeting("start", json!({"id": id})).await;
    let over = ws.meeting("end", json!({"id": id})).await;
    assert!(over["coach"].is_null());
    assert_eq!(ws.meeting_err("coach", bring(&id, heard(1))).await, -32602);
    let mut got = stub.got.lock().await;
    assert!(got.try_recv().is_err(), "asked once");
    drop(got);
    // The words are in no file.
    for file in ["state.db", "state.db-wal"] {
        let bytes = std::fs::read(gw.home.join(file)).unwrap_or_default();
        assert!(!bytes.windows(6).any(|w| w == b"SECRET"), "{file}");
    }
    gw.shutdown().await;
}

/// The pages of one owner hear of each other's changes at once: which meeting, never a word of it.
#[tokio::test(flavor = "multi_thread")]
async fn a_change_reaches_the_other_pages_at_once() {
    let (gw, mut window) = meeting_ws("meeting-watch").await;
    let mut hud = gw.ws(&gw.cookie("hud")).await;
    let mut old = gw.ws(&gw.cookie("phone2")).await;
    for ws in [&mut window, &mut hud] {
        ws.meeting("watch", json!({})).await;
    }
    let m = json!({"title": "t", "kind": "interview", "cards": [{"text": "x"}]});
    let id = window.meeting("save", m).await["id"].clone();
    let changed = |id: &Value| json!({"jsonrpc": "2.0", "method": "zephyr.meeting_changed", "params": {"id": id}});
    assert_eq!(hud.frame().await.unwrap(), changed(&id));
    window.meeting("start", json!({"id": id})).await;
    assert_eq!(hud.frame().await.unwrap(), changed(&id));
    let note = json!({"id": id, "text": "SECRET a conflict"});
    let note = window.meeting("note", note).await["note"]["id"].clone();
    let told = json!({"jsonrpc": "2.0", "method": "zephyr.meeting_changed", "params": {"id": id, "note": note}});
    assert_eq!(hud.frame().await.unwrap(), told, "and not what");
    // The HUD answers, to the window alone.
    let shown = |how: &str| json!({"id": id, "note": note, "how": how});
    hud.meeting("shown", shown("found")).await;
    let told = window.frame().await.unwrap();
    assert_eq!(
        (&told["params"]["shown"], &told["params"]["how"]),
        (&note, &json!("found"))
    );
    for bad in [shown("SECRET"), json!({"id": id, "how": "found"})] {
        assert_eq!(hud.meeting_err("shown", bad).await, -32602);
    }
    // Reading is no change, a page that did not ask hears nothing, and nobody hears itself.
    window.meeting("get", json!({"id": id})).await;
    window.meeting("list", json!({})).await;
    assert_eq!(
        window.meeting_err("set", json!({"id": id, "cur": 9})).await,
        -32602
    );
    hud.meeting("get", json!({"id": id})).await;
    old.meeting("get", json!({"id": id})).await;
    for ws in [&window, &hud, &old] {
        assert!(ws.events.is_empty(), "{:?}", ws.events);
    }
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_real_interview_with_no_cards_takes_one_while_live() {
    let (gw, mut ws) = meeting_ws("meeting-add-live").await;
    let m = ws
        .meeting(
            "save",
            json!({"title": "i", "kind": "interview", "play": "real"}),
        )
        .await;
    let id = m["id"].clone();
    ws.meeting("start", json!({"id": id})).await;
    let listed = ws.meeting("list", json!({})).await;
    assert_eq!(listed["meetings"][0]["n_cards"], 0);
    // What the app's "메모 추가" sends.
    let got = ws
        .meeting(
            "save",
            json!({"id": id, "cards": [{"text": "결제 장애, 3일 만에 복구", "who": "me"}]}),
        )
        .await;
    assert_eq!(
        (&got["phase"], &got["cards"][0]["text"], &got["cur"]),
        (
            &json!("live"),
            &json!("결제 장애, 3일 만에 복구"),
            &json!(0)
        )
    );
    let listed = ws.meeting("list", json!({})).await;
    assert_eq!(listed["meetings"][0]["n_cards"], 1);
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_meeting_ladder_gives_each_rung_and_records_the_highest() {
    let (gw, mut ws) = meeting_ws("meeting-ladder").await;
    let iv = ws
        .meeting(
            "save",
            json!({"title": "면접 연습", "kind": "interview", "lang": "ko", "cards": [
        {"text": "자기소개: 결제팀 4년, 장애 대응 담당", "kw": "결제팀 4년"},
        {"text": "어려웠던 프로젝트: 결제 장애, 3일 만에 복구", "kw": "3일 만에 복구"}]}),
        )
        .await;
    let id = iv["id"].clone();
    ws.meeting("set", json!({"id": id, "aids": ["cards", "hints"]}))
        .await;
    ws.meeting("start", json!({"id": id})).await;
    let one = ws.meeting("ladder", json!({"id": id, "rung": 1})).await;
    assert_eq!(
        (&one["label"], &one["kw"]),
        (&json!("살짝"), &json!("결과부터"))
    );
    let two = ws
        .meeting("ladder", json!({"id": id, "rung": 2, "q": 0}))
        .await;
    assert_eq!(
        (&two["label"], &two["pre"], &two["kw"]),
        (&json!("힌트"), &json!("자기소개: "), &json!("결제팀 4년"))
    );
    let three = ws
        .meeting("ladder", json!({"id": id, "rung": 3, "q": 1}))
        .await;
    assert_eq!(three["label"], "답");
    assert_eq!(three["pre"], "예시 답: 어려웠던 프로젝트: 결제 장애, ");
    assert_eq!(
        (&three["kw"], &three["code"]),
        (&json!("3일 만에 복구"), &json!(""))
    );
    assert_eq!(ws.meeting("get", json!({"id": id})).await["rungs"], 3);
    ws.meeting("ladder", json!({"id": id, "rung": 1})).await;
    assert_eq!(
        ws.meeting("get", json!({"id": id})).await["rungs"],
        3,
        "the highest stays"
    );
    assert_eq!(
        ws.meeting_err("ladder", json!({"id": id, "rung": 4})).await,
        -32602
    );
    assert_eq!(
        ws.meeting_err("ladder", json!({"id": id, "rung": 1, "q": 5}))
            .await,
        -32602
    );

    // Coding: the built-in problem's ladder, with the code on the answer.
    let code = ws
        .meeting("save", json!({"title": "코딩", "kind": "coding"}))
        .await;
    let cid = code["id"].clone();
    ws.meeting("set", json!({"id": cid, "aids": ["reqs", "plan"]}))
        .await;
    ws.meeting("start", json!({"id": cid})).await;
    assert_eq!(
        ws.meeting_err("ladder", json!({"id": cid, "rung": 1}))
            .await,
        -32602,
        "no problem"
    );
    ws.meeting("save", json!({"id": cid, "problem_id": "brackets"}))
        .await;
    // English by default, as the meeting is.
    let r2 = ws.meeting("ladder", json!({"id": cid, "rung": 2})).await;
    assert_eq!((&r2["kw"], &r2["code"]), (&json!("stack"), &json!("")));
    assert_eq!(
        (&r2["label"], &r2["methods"][0]["name"]),
        (&json!("Method"), &json!("Stack"))
    );
    let r3 = ws.meeting("ladder", json!({"id": cid, "rung": 3})).await;
    assert_eq!(
        (&r3["steps"][2]["kw"], &r3["code"]),
        (&json!("push"), &json!(""))
    );
    let r4 = ws.meeting("ladder", json!({"id": cid, "rung": 4})).await;
    assert!(r4["code"].as_str().unwrap().contains("if ____:"), "{r4}");
    let r5 = ws.meeting("ladder", json!({"id": cid, "rung": 5})).await;
    assert!(
        r5["code"].as_str().unwrap().contains("def balanced"),
        "{r5}"
    );
    assert_eq!(
        ws.meeting_err("ladder", json!({"id": cid, "rung": 6}))
            .await,
        -32602
    );
    // When it is planned for: kept, listed, and taken away with 0.
    let m = ws
        .meeting("save", json!({"id": cid, "plan_at": 1_800_000_000}))
        .await;
    assert_eq!(m["plan_at"], 1_800_000_000);
    let list = ws.meeting("list", json!({})).await;
    assert_eq!(list["meetings"][0]["plan_at"], 1_800_000_000);
    let m = ws.meeting("save", json!({"id": cid, "plan_at": 0})).await;
    assert!(m["plan_at"].is_null());
    assert_eq!(
        ws.meeting_err("save", json!({"id": cid, "plan_at": "soon"}))
            .await,
        -32602
    );
    let m = ws
        .meeting("set", json!({"id": cid, "req": {"index": 2, "on": true}}))
        .await;
    let m2 = ws
        .meeting("set", json!({"id": cid, "req": {"index": 0}}))
        .await;
    assert_eq!(
        (&m["reqs_done"], &m2["reqs_done"]),
        (&json!([2]), &json!([0, 2]))
    );
    let m = ws
        .meeting("set", json!({"id": cid, "req": {"index": 2, "on": false}}))
        .await;
    assert_eq!((&m["reqs_done"], &m["rungs"]), (&json!([0]), &json!(5)));
    assert_eq!(
        ws.meeting_err("set", json!({"id": cid, "req": {"index": 9}}))
            .await,
        -32602
    );
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn meeting_limits_are_refused() {
    let (gw, mut ws) = meeting_ws("meeting-limits").await;
    let card = |n: usize| json!({"text": format!("카드 {n}")});
    for bad in [
        json!({"title": "x".repeat(81), "kind": "chat"}),
        json!({"title": "", "kind": "chat"}),
        json!({"kind": "chat"}),
        json!({"title": "t"}),
        json!({"title": "t", "kind": "party"}),
        json!({"title": "t", "kind": "interview", "play": "live"}),
        json!({"title": "t", "kind": "chat", "lang": "fr"}),
        json!({"title": "t", "kind": "chat", "minutes": 4}),
        json!({"title": "t", "kind": "chat", "minutes": 241}),
        json!({"title": "t", "kind": "chat", "cards": [{"text": "가".repeat(201)}]}),
        json!({"title": "t", "kind": "chat", "cards": [{"text": ""}]}),
        json!({"title": "t", "kind": "chat", "cards": [{"text": "a", "kw": "b"}]}),
        json!({"title": "t", "kind": "chat", "cards": [{"text": "a", "who": "them"}]}),
        json!({"title": "t", "kind": "chat", "cards": (0..21).map(card).collect::<Vec<_>>()}),
        json!({"title": "t", "kind": "interview", "cards": (0..9).map(card).collect::<Vec<_>>()}),
        json!({"title": "t", "kind": "coding", "problem_id": "nope"}),
        json!({"title": "t", "kind": "chat", "problem_id": "pair"}),
        json!({"title": "t", "kind": "chat", "cards": [{"text": "a", "tag": "boss"}]}),
        json!({"title": "t", "kind": "coding",
               "reqs_custom": (0..13).map(|i| format!("r{i}")).collect::<Vec<_>>()}),
        json!({"title": "t", "kind": "coding", "reqs_custom": ["x".repeat(201)]}),
        json!({"title": "t", "kind": "coding", "reqs_custom": "a"}),
        json!({"title": "t", "kind": "chat", "reqs_custom": ["a"]}),
    ] {
        assert_eq!(ws.meeting_err("save", bad.clone()).await, -32602, "{bad}");
    }
    assert_eq!(
        ws.meeting("list", json!({})).await["meetings"],
        json!([]),
        "none was made"
    );
    // At the limits, it is taken.
    let m = ws
        .meeting(
            "save",
            json!({"title": "가".repeat(80), "kind": "chat", "minutes": 240,
            "cards": (0..20).map(|_| json!({"text": "나".repeat(200)})).collect::<Vec<_>>()}),
        )
        .await;
    let id = m["id"].clone();
    assert_eq!(m["cards"].as_array().unwrap().len(), 20);
    ws.meeting("start", json!({"id": id})).await;
    assert_eq!(
        ws.meeting_err("note", json!({"id": id, "text": "x".repeat(501)}))
            .await,
        -32602
    );
    ws.meeting("note", json!({"id": id, "text": "x".repeat(500)}))
        .await;
    assert_eq!(
        ws.meeting_err("note", json!({"id": id, "text": 5})).await,
        -32602
    );
    assert_eq!(ws.meeting_err("get", json!({})).await, -32602);
    assert_eq!(ws.meeting_err("get", json!({"id": 999})).await, -32000);
    assert_eq!(ws.meeting_err("start", json!({"id": 999})).await, -32000);
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn single_line_meeting_fields_lose_their_line_breaks() {
    let (gw, mut ws) = meeting_ws("meeting-lines").await;
    let m = ws
        .meeting(
            "save",
            json!({"title": "커피\r\n챗", "kind": "chat", "person": "김\nOO",
                   "purpose": "근황\t나누기",
                   "cards": [{"text": "링크\r\n보내기 약속", "kw": "링크\n보내기"}]}),
        )
        .await;
    assert_eq!(
        (&m["title"], &m["person"], &m["purpose"]),
        (&json!("커피 챗"), &json!("김 OO"), &json!("근황 나누기"))
    );
    assert_eq!(
        (&m["cards"][0]["text"], &m["cards"][0]["kw"]),
        (&json!("링크 보내기 약속"), &json!("링크 보내기"))
    );
    let id = m["id"].clone();
    ws.meeting("start", json!({"id": id})).await;
    let note = ws
        .meeting("note", json!({"id": id, "text": "첫 줄\n둘째 줄"}))
        .await;
    assert_eq!(
        note["note"]["text"], "첫 줄\n둘째 줄",
        "a note keeps its lines"
    );
    ws.meeting("end", json!({"id": id})).await;
    let saved = ws
        .meeting(
            "wrap",
            json!({"id": id, "actions": [{"text": "이력서\r\n보내기", "due": "내일"}],
                   "draft": {"to": "kim@example.com\r\nBcc: x@example.com",
                             "subject": "감사\n합니다", "body": "안녕하세요.\n\n감사합니다.\n"}}),
        )
        .await;
    let wrap = &saved["wrap"];
    assert_eq!(wrap["actions"][0]["text"], "이력서 보내기");
    assert_eq!(wrap["draft"]["to"], "kim@example.com Bcc: x@example.com");
    assert_eq!(wrap["draft"]["subject"], "감사 합니다");
    assert_eq!(wrap["draft"]["body"], "안녕하세요.\n\n감사합니다.\n");
    gw.shutdown().await;
}

/// Every file under `dir` but state.db (and its journal) and the backups of it, the one place
/// meeting text is kept.
fn files_but_the_db(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("state.db") || name == "backups" {
            continue;
        }
        if path.is_dir() {
            files_but_the_db(&path, out);
        } else {
            out.push(path);
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn meeting_text_never_reaches_the_session_or_the_logs() {
    let (gw, mut ws) = meeting_ws("meeting-private").await;
    ws.rpc("zephyr.subscribe", json!({})).await;
    // The main session exists and holds what was said to it.
    ws.say("plain hello before the meeting").await;
    ws.event(|e| e["type"] == "agent_settled").await;
    const SECRET: [&str; 6] = [
        "회의제목QX7",
        "상대이름QX7",
        "목적QX7",
        "카드내용QX7",
        "메모내용QX7",
        "약속 보내기QX7",
    ];
    let m = ws
        .meeting(
            "save",
            json!({"title": SECRET[0], "kind": "chat", "person": SECRET[1],
            "purpose": SECRET[2], "cards": [{"text": SECRET[3]}, {"text": SECRET[5]}]}),
        )
        .await;
    let id = m["id"].clone();
    ws.meeting("start", json!({"id": id})).await;
    ws.meeting("note", json!({"id": id, "text": SECRET[4]}))
        .await;
    ws.meeting("note", json!({"id": id, "text": "→ 할일QX7"}))
        .await;
    ws.meeting("set", json!({"id": id, "cur": 1})).await;
    let ended = ws.meeting("end", json!({"id": id})).await;
    assert!(ended["wrap"]["draft"]["body"]
        .as_str()
        .unwrap()
        .contains("QX7"));
    ws.meeting("wrap", json!({"id": id, "step": 3, "summary": ["요약QX7"]}))
        .await;
    let iv = ws
        .meeting(
            "save",
            json!({"title": "면접QX7", "kind": "interview",
        "cards": [{"text": "이야기QX7", "kw": "이야기QX7"}]}),
        )
        .await;
    ws.meeting("set", json!({"id": iv["id"], "aids": ["cards", "hints"]}))
        .await;
    ws.meeting("start", json!({"id": iv["id"]})).await;
    ws.meeting("ladder", json!({"id": iv["id"], "rung": 3}))
        .await;
    // Something after it in main, so a leak would have had its chance to be written.
    ws.say("plain hello after the meeting").await;
    ws.event(|e| e["type"] == "agent_settled").await;
    let log = std::fs::read_to_string(gw.home.join("log.jsonl")).unwrap();
    assert!(
        log.contains("plain hello after the meeting"),
        "fake-rpi logged the prompts"
    );
    let mut files = vec![];
    files_but_the_db(&gw.home, &mut files);
    let sessions: Vec<&PathBuf> = (files.iter())
        .filter(|p| {
            p.to_string_lossy().ends_with(".jsonl") && p.to_string_lossy().contains("sessions")
        })
        .collect();
    assert!(
        sessions.iter().any(|p| std::fs::read_to_string(p)
            .unwrap_or_default()
            .contains("plain hello before the meeting")),
        "the main session file is there: {files:?}"
    );
    for file in &files {
        let bytes = std::fs::read(file).unwrap_or_default();
        let text = String::from_utf8_lossy(&bytes);
        assert!(!text.contains("QX7"), "meeting text in {}", file.display());
    }
    // It is in the meeting tables, and nowhere else in state.db.
    let db = rusqlite::Connection::open(gw.home.join("state.db")).unwrap();
    let tables: Vec<String> = {
        let mut stmt = db
            .prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'meeting%'",
            )
            .unwrap();
        let rows = stmt.query_map([], |r| r.get(0)).unwrap();
        rows.map(Result::unwrap).collect()
    };
    for table in tables {
        let mut stmt = db.prepare(&format!("SELECT * FROM {table}")).unwrap();
        let columns = stmt.column_count();
        let mut rows = stmt.query([]).unwrap();
        while let Some(row) = rows.next().unwrap() {
            for i in 0..columns {
                if let Ok(rusqlite::types::ValueRef::Text(t)) = row.get_ref(i) {
                    let t = String::from_utf8_lossy(t);
                    assert!(!t.contains("QX7"), "meeting text in table {table}");
                }
            }
        }
    }
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_meeting_call_clock_tags_and_marks_without_a_card() {
    let (gw, mut ws) = meeting_ws("meeting-clock").await;
    let m = ws
        .meeting(
            "save",
            json!({"title": "Coffee", "kind": "chat", "person": "Kim", "cards": [
                {"text": "What is the team like?", "tag": "my_q"},
                {"text": "Why us: the payments work", "tag": "they_ask"},
                {"text": "Send the portfolio link", "todo": true}]}),
        )
        .await;
    let id = m["id"].clone();
    assert_eq!((&m["lang"], &m["call_at"]), (&json!("en"), &Value::Null));
    let tags: Vec<&Value> = m["cards"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| &c["tag"])
        .collect();
    assert_eq!(tags, [&json!("my_q"), &json!("they_ask"), &Value::Null]);
    // An edit that leaves `tag` out keeps it; `null` clears it.
    let cards = m["cards"].clone();
    let edit = json!({"id": id, "cards": [
        {"id": cards[0]["id"], "text": "What is the team like?"},
        {"id": cards[1]["id"], "text": "Why us: the payments work", "tag": null},
        {"id": cards[2]["id"], "text": "Send the portfolio link", "tag": "they_ask"}]});
    let m = ws.meeting("save", edit).await;
    let tags: Vec<&Value> = m["cards"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| &c["tag"])
        .collect();
    assert_eq!(tags, [&json!("my_q"), &Value::Null, &json!("they_ask")]);
    assert_eq!(m["cards"][2]["todo"], true);

    // The call clock: only while live, pressed again to reset.
    assert_eq!(
        ws.meeting_err("set", json!({"id": id, "call_start": true}))
            .await,
        -32602,
        "not live yet"
    );
    let live = ws.meeting("start", json!({"id": id})).await;
    let started = live["started"].as_i64().unwrap();
    let set = ws
        .meeting("set", json!({"id": id, "call_start": true}))
        .await;
    let call_at = set["call_at"].as_i64().unwrap();
    assert!(call_at >= started);
    let again = ws
        .meeting("set", json!({"id": id, "call_start": true}))
        .await;
    assert!(again["call_at"].as_i64().unwrap() >= call_at);
    assert_eq!(
        ws.meeting_err("set", json!({"id": id, "call_start": false}))
            .await,
        -32602
    );

    // A mark is the time alone, unless the app names a card; a label is set on it later.
    ws.meeting("set", json!({"id": id, "cur": 1})).await;
    let mark = ws.meeting("note", json!({"id": id})).await["note"].clone();
    assert_eq!((&mark["text"], &mark["card"]), (&json!(""), &Value::Null));
    let on_card = ws.meeting("note", json!({"id": id, "card": 0})).await["note"].clone();
    assert_eq!(on_card["card"], 0);
    let labelled = ws
        .meeting(
            "note",
            json!({"id": id, "note_id": mark["id"], "text": "Missed question"}),
        )
        .await["note"]
        .clone();
    assert_eq!(
        (
            &labelled["id"],
            &labelled["at"],
            &labelled["text"],
            &labelled["card"]
        ),
        (
            &mark["id"],
            &mark["at"],
            &json!("Missed question"),
            &Value::Null
        )
    );
    assert_eq!(
        ws.meeting_err("note", json!({"id": id, "note_id": 99999, "text": "x"}))
            .await,
        -32000
    );
    ws.meeting("note", json!({"id": id, "text": "todo: intro to Lee"}))
        .await;
    let typed = ws.meeting("get", json!({"id": id})).await["notes"][2].clone();
    assert_eq!(typed["card"], 1, "a typed note still takes the card at cur");

    // An English meeting's wrap-up: minutes from the call clock, an English draft.
    let ended = ws.meeting("end", json!({"id": id})).await;
    let wrap = &ended["wrap"];
    let summary: Vec<&str> = (wrap["summary"].as_array().unwrap().iter())
        .map(|l| l.as_str().unwrap())
        .collect();
    assert_eq!(
        summary,
        [
            "0 min · Missed question",
            "0 min · ★ mark · What is the team like?",
            "0 min · todo: intro to Lee"
        ],
        "{wrap}"
    );
    let actions: Vec<&str> = (wrap["actions"].as_array().unwrap().iter())
        .map(|a| a["text"].as_str().unwrap())
        .collect();
    assert_eq!(actions, ["Send the portfolio link", "intro to Lee"]);
    assert_eq!(wrap["draft"]["subject"], "Thank you for your time, Kim");
    let body = wrap["draft"]["body"].as_str().unwrap();
    assert!(body.starts_with("Hi Kim,\n\nThank you"), "{body}");
    assert!(body.contains("- intro to Lee\n"), "{body}");
    assert_eq!(
        ws.meeting_err("set", json!({"id": id, "call_start": true}))
            .await,
        -32602,
        "ended"
    );
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_coding_meeting_takes_its_own_requirement_lines() {
    let (gw, mut ws) = meeting_ws("meeting-reqs").await;
    let lines = json!([
        "Read the input list",
        "  ",
        "Return\nthe pair",
        "Keep order"
    ]);
    let m = ws
        .meeting(
            "save",
            json!({"title": "Real test", "kind": "coding", "play": "real", "reqs_custom": lines}),
        )
        .await;
    let id = m["id"].clone();
    // Real with nothing approved: in prep the lines are the owner's to edit; once live, no lines,
    // only their count, and no problem title.
    assert_eq!(m["reqs_custom"].as_array().map(Vec::len), Some(3), "{m}");
    let live = ws.meeting("start", json!({"id": id})).await;
    assert_eq!(live["reqs_custom"], Value::Null, "{live}");
    assert_eq!(
        live["problem"],
        json!({"id": null, "title": null, "level": null, "minutes": null, "n_reqs": 3})
    );
    let on = ws
        .meeting("set", json!({"id": id, "aids": ["reqs"], "told": "yes"}))
        .await;
    let want = json!(["Read the input list", "Return the pair", "Keep order"]);
    assert_eq!((&on["reqs_custom"], &on["problem"]["reqs"]), (&want, &want));
    assert!(on["problem"]["text"].is_null() && on["problem"]["title"].is_null());
    let m = ws
        .meeting("set", json!({"id": id, "req": {"index": 2, "on": true}}))
        .await;
    assert_eq!(m["reqs_done"], json!([2]));
    assert_eq!(
        ws.meeting_err("set", json!({"id": id, "req": {"index": 3}}))
            .await,
        -32602
    );
    // Live, the lines can still change; a change clears the checks.
    let m = ws
        .meeting("save", json!({"id": id, "reqs_custom": ["One", "Two"]}))
        .await;
    assert_eq!(
        (&m["problem"]["n_reqs"], &m["reqs_done"]),
        (&json!(2), &json!([]))
    );
    let off = ws.meeting("set", json!({"id": id, "aids": []})).await;
    assert!(off["problem"]["reqs"].is_null() && off["reqs_custom"].is_null());
    assert_eq!(off["problem"]["n_reqs"], 2);
    // No problem and no lines: no problem at all; a built-in problem can be taken away.
    let p = ws
        .meeting(
            "save",
            json!({"title": "p", "kind": "coding", "problem_id": "pair"}),
        )
        .await;
    let p = ws
        .meeting("save", json!({"id": p["id"], "problem_id": ""}))
        .await;
    assert_eq!(
        (&p["problem"], &p["reqs_custom"]),
        (&Value::Null, &json!([]))
    );
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_meeting_resumes_within_thirty_minutes_of_its_end() {
    let (gw, mut ws) = meeting_ws("meeting-resume").await;
    let m = ws
        .meeting(
            "save",
            json!({"title": "Mock", "kind": "interview", "cards": [{"text": "Intro"}]}),
        )
        .await;
    let id = m["id"].clone();
    assert_eq!(
        ws.meeting_err("resume", json!({"id": id})).await,
        -32602,
        "not ended"
    );
    ws.meeting("set", json!({"id": id, "aids": ["left", "cards", "hints"]}))
        .await;
    ws.meeting("start", json!({"id": id})).await;
    ws.meeting("note", json!({"id": id, "text": "first"})).await;
    ws.meeting("end", json!({"id": id})).await;
    let edits = json!({"id": id, "summary": ["edited"], "step": 2});
    ws.meeting("wrap", edits).await;
    let back = ws.meeting("resume", json!({"id": id})).await;
    assert_eq!(
        (&back["phase"], &back["ended"], &back["show"]),
        (
            &json!("live"),
            &Value::Null,
            &json!(["left", "cards", "hints"])
        ),
        "a practice goes on as it was: {back}"
    );
    assert_eq!(back["notes"].as_array().unwrap().len(), 1);
    assert_eq!(
        back["wrap"]["summary"],
        json!(["edited"]),
        "the edits are kept"
    );
    assert_eq!(
        ws.meeting_err("resume", json!({"id": id})).await,
        -32602,
        "live already"
    );
    ws.meeting("note", json!({"id": id, "text": "second"}))
        .await;
    let ended = ws.meeting("end", json!({"id": id})).await;
    let summary = ended["wrap"]["summary"].as_array().unwrap();
    assert_eq!(summary.len(), 2, "{summary:?}");
    assert_eq!(summary[0], "edited");
    assert!(summary[1].as_str().unwrap().ends_with("min · second"));
    assert_eq!(ended["wrap"]["step"], 2);
    // Past the window it is refused.
    let db = rusqlite::Connection::open(gw.home.join("state.db")).unwrap();
    db.execute(
        "UPDATE meetings SET ended = ended - 1801 WHERE id = ?1",
        [id.as_i64().unwrap()],
    )
    .unwrap();
    assert_eq!(ws.meeting_err("resume", json!({"id": id})).await, -32602);
    assert_eq!(ws.meeting("get", json!({"id": id})).await["phase"], "wrap");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_real_coding_meetings_own_lines_survive_a_reopened_prep() {
    let (gw, mut ws) = meeting_ws("meeting-reqs-prep").await;
    let lines = json!(["Read the input", "Return the pair"]);
    let m = ws
        .meeting(
            "save",
            json!({"title": "Real", "kind": "coding", "reqs_custom": lines}),
        )
        .await;
    let id = m["id"].clone();
    let real = ws.meeting("set", json!({"id": id, "play": "real"})).await;
    // Reopened in prep, the lines are the owner's to see and edit.
    assert_eq!(real["reqs_custom"], lines, "{real}");
    let again = ws.meeting("get", json!({"id": id})).await;
    assert_eq!(again["reqs_custom"], lines);
    // A save of the prep that leaves the lines alone keeps them.
    let saved = ws
        .meeting(
            "save",
            json!({"id": id, "title": "Real test", "minutes": 60}),
        )
        .await;
    assert_eq!(saved["reqs_custom"], lines);
    let live = ws.meeting("start", json!({"id": id})).await;
    assert!(live["reqs_custom"].is_null(), "hidden once live: {live}");
    let on = ws
        .meeting("set", json!({"id": id, "aids": ["reqs"], "told": "yes"}))
        .await;
    assert_eq!(
        (&on["reqs_custom"], &on["problem"]["reqs"]),
        (&lines, &lines)
    );
    ws.meeting("set", json!({"id": id, "req": {"index": 1, "on": true}}))
        .await;
    let kept = ws
        .meeting("save", json!({"id": id, "title": "Renamed"}))
        .await;
    assert_eq!(
        (&kept["reqs_custom"], &kept["reqs_done"]),
        (&lines, &json!([1]))
    );
    // A problem cannot be picked once it has ended.
    ws.meeting("end", json!({"id": id})).await;
    assert_eq!(
        ws.meeting_err("save", json!({"id": id, "problem_id": "pair"}))
            .await,
        -32602
    );
    assert_eq!(
        ws.meeting_err("save", json!({"id": id, "problem_id": ""}))
            .await,
        -32602
    );
    // The problems come in the language asked for.
    let ko = ws.meeting("problems", json!({"lang": "ko"})).await;
    let en = ws.meeting("problems", json!({})).await;
    assert_eq!(ko["problems"][0]["title"], "합이 맞는 두 자리");
    assert_eq!(en["problems"][0]["title"], "Two places that add up");
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_resumed_meeting_keeps_its_clock_play_and_labels() {
    let (gw, mut ws) = meeting_ws("meeting-resume-more").await;
    let m = ws
        .meeting(
            "save",
            json!({"title": "Mock", "kind": "interview", "cards": [{"text": "Intro"}]}),
        )
        .await;
    let id = m["id"].clone();
    ws.meeting("set", json!({"id": id, "aids": ["left", "hints"]}))
        .await;
    ws.meeting("start", json!({"id": id})).await;
    ws.meeting("set", json!({"id": id, "call_start": true}))
        .await;
    let mark = ws.meeting("note", json!({"id": id})).await["note"].clone();
    let ended = ws.meeting("end", json!({"id": id})).await;
    assert_eq!(ended["wrap"]["summary"], json!(["0 min · ★ mark"]));
    assert!(ended["wrap"]["from"].is_null(), "not in the JSON");
    // The meeting ended ten minutes ago, after ten minutes of call.
    let db = rusqlite::Connection::open(gw.home.join("state.db")).unwrap();
    db.execute(
        "UPDATE meetings SET ended = ended - 600, call_at = call_at - 1200 WHERE id = ?1",
        [id.as_i64().unwrap()],
    )
    .unwrap();
    let before = ws.meeting("get", json!({"id": id})).await;
    let used = before["ended"].as_i64().unwrap() - before["call_at"].as_i64().unwrap();
    let back = ws.meeting("resume", json!({"id": id})).await;
    let now = back["call_at"].as_i64().unwrap() + used;
    let wall = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    assert!(
        (wall - now).abs() <= 5,
        "the clock goes on from {used} s: {back}"
    );
    assert_eq!(back["play"], "practice", "play unchanged");
    assert_eq!(back["kind"], "interview");
    // Another meeting's note cannot be relabelled from this one.
    let other = ws
        .meeting("save", json!({"title": "Other", "kind": "chat"}))
        .await;
    ws.meeting("start", json!({"id": other["id"]})).await;
    let theirs = ws.meeting("note", json!({"id": other["id"]})).await["note"]["id"].clone();
    assert_eq!(
        ws.meeting_err(
            "note",
            json!({"id": id, "note_id": theirs, "text": "Follow up"})
        )
        .await,
        -32000
    );
    // A mark labelled after the resume relabels its line at the next end.
    ws.meeting(
        "note",
        json!({"id": id, "note_id": mark["id"], "text": "Follow up"}),
    )
    .await;
    let again = ws.meeting("end", json!({"id": id})).await;
    assert_eq!(again["wrap"]["summary"], json!(["0 min · Follow up"]));
    // Labelled on the wrap-up itself, the line follows at once; an edited line stays.
    ws.meeting(
        "note",
        json!({"id": id, "note_id": mark["id"], "text": "Missed question"}),
    )
    .await;
    let got = ws.meeting("get", json!({"id": id})).await;
    assert_eq!(got["wrap"]["summary"], json!(["0 min · Missed question"]));
    ws.meeting("wrap", json!({"id": id, "summary": ["my words"]}))
        .await;
    ws.meeting(
        "note",
        json!({"id": id, "note_id": mark["id"], "text": "Follow up"}),
    )
    .await;
    let got = ws.meeting("get", json!({"id": id})).await;
    assert_eq!(got["wrap"]["summary"], json!(["my words"]));
    gw.shutdown().await;
}

// ---- a chat's follow-up mail ----

const MAIL_FROM: &str = "[mail]\nfrom = \"Me <me@x.org>\"\n";

/// A stand-in for himalaya in `home`: it keeps its arguments and the message, and ends as the
/// file `home/mail-fails` says, when there is one.
fn mailer(home: &Path) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = home.join("himalaya");
    let h = home.display();
    let script = format!(
        "#!/bin/sh\necho \"$@\" >> {h}/mail.args\ncat >> {h}/mail.eml\n\
         if [ -e {h}/mail-fails ]; then echo 'Error: SASL PLAIN failed: 535' >&2; exit 1; fi\n"
    );
    std::fs::write(&path, script).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

impl Ws {
    /// An ended chat whose follow-up is `to`, `subject` and `body`: its id.
    async fn ended_chat(&mut self, to: &str, subject: &str, body: &str) -> Value {
        let m = self
            .meeting("save", json!({"title": "Chat", "kind": "chat"}))
            .await;
        let id = m["id"].clone();
        self.meeting("start", json!({"id": id})).await;
        self.meeting("end", json!({"id": id})).await;
        let draft = json!({"to": to, "subject": subject, "body": body});
        self.meeting("wrap", json!({"id": id, "draft": draft}))
            .await;
        id
    }
}

/// What the page signs for a follow-up.
fn mail_op(id: &Value, to: &str, subject: &str, body: &str) -> Value {
    let hash = sha256(format!("{to}\n{subject}\n{body}").as_bytes());
    json!({"op": "mail", "id": id, "mail_sha256": data_encoding::HEXLOWER.encode(&hash)})
}

#[tokio::test(flavor = "multi_thread")]
async fn a_signed_follow_up_goes_out_once_exactly_as_signed() {
    let home = new_home("mail-send");
    let program = mailer(&home);
    let gw = start_in(&home, free_port(), MAIL_FROM, |c| c.mail_program = program);
    gw.up().await;
    let phone = Authenticator::new("phone-cred");
    let cookie = gw.enrol("phone", &phone).await;
    let mut ws = gw.ws(&cookie).await;
    let (to, subject, body) = ("kim@y.org", "감사했습니다", "Hi Kim,\nMAILQX7");
    let id = ws.ended_chat(to, subject, body).await;

    // The cookie alone sends nothing, nor does a signature for another text or meeting.
    let bare = ws.rpc("zephyr.meeting_send", json!({"id": id})).await;
    assert_eq!(bare["error"]["message"], "sign it with your passkey");
    let other = ws
        .rpc("zephyr.web_challenge", mail_op(&id, to, subject, "other"))
        .await;
    assert_eq!(
        other["error"]["message"],
        "the draft changed; look at it again"
    );
    let second = ws.ended_chat(to, subject, body).await;
    let signed = ws.sign(&phone, mail_op(&id, to, subject, body)).await;
    let crossed = with(signed, json!({"id": second}));
    let answer = ws.rpc("zephyr.meeting_send", crossed).await;
    assert_eq!(answer["error"]["code"], -32602, "{answer}");
    // A draft edited after it was signed for is not what was signed.
    let signed = ws.sign(&phone, mail_op(&id, to, subject, body)).await;
    ws.meeting("wrap", json!({"id": id, "draft": {"body": "edited"}}))
        .await;
    let answer = ws
        .rpc("zephyr.meeting_send", with(signed, json!({"id": id})))
        .await;
    assert_eq!(
        answer["error"]["message"],
        "the draft changed; look at it again"
    );
    ws.meeting("wrap", json!({"id": id, "draft": {"body": body}}))
        .await;
    assert!(!home.join("mail.eml").exists(), "nothing went yet");

    // himalaya fails: its reason is shown and the draft stays as it was, to send again.
    std::fs::write(home.join("mail-fails"), "").unwrap();
    let signed = ws.sign(&phone, mail_op(&id, to, subject, body)).await;
    let answer = ws
        .rpc("zephyr.meeting_send", with(signed, json!({"id": id})))
        .await;
    assert_eq!(answer["result"]["outcome"], "failed", "{answer}");
    assert_eq!(answer["result"]["why"], "himalaya: SASL PLAIN failed: 535");
    assert!(answer["result"]["meeting"]["wrap"]["mail"].is_null());
    std::fs::remove_file(home.join("mail-fails")).unwrap();
    std::fs::remove_file(home.join("mail.eml")).unwrap();

    let signed = ws.sign(&phone, mail_op(&id, to, subject, body)).await;
    let answer = ws
        .rpc("zephyr.meeting_send", with(signed, json!({"id": id})))
        .await;
    assert_eq!(answer["result"]["outcome"], "sent", "{answer}");
    let mail = &answer["result"]["meeting"]["wrap"]["mail"];
    assert_eq!((&mail["state"], &mail["to"]), (&json!("sent"), &json!(to)));
    let sent = std::fs::read_to_string(home.join("mail.eml")).unwrap();
    let (head, text) = sent.split_once("\r\n\r\n").unwrap();
    assert!(head.starts_with("From: \"Me\" <me@x.org>\r\nTo: kim@y.org\r\nSubject: =?UTF-8?B?"));
    let text = data_encoding::BASE64
        .decode(text.replace("\r\n", "").as_bytes())
        .unwrap();
    assert_eq!(text, b"Hi Kim,\r\nMAILQX7");
    let args = std::fs::read_to_string(home.join("mail.args")).unwrap();
    assert_eq!(args.lines().last(), Some("message send --no-save"));

    // It went: no second one, and the record of it does not change.
    let again = ws
        .rpc("zephyr.web_challenge", mail_op(&id, to, subject, body))
        .await;
    assert_eq!(again["error"]["message"], "it was already sent");
    let kept = ws
        .meeting("wrap", json!({"id": id, "draft": {"body": "rewritten"}}))
        .await;
    assert_eq!(kept["wrap"]["draft"]["body"], body);

    // §4.27: none of it is in the audit or any process row the agent could be told of.
    let audit = format!("{:?}", gw.store().audit_rows().unwrap());
    assert!(!audit.contains("QX7") && !audit.contains(to), "{audit}");
    assert_eq!(gw.ran(), vec![]);
    gw.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_follow_up_that_cannot_be_sent_is_refused_before_it_is_signed() {
    let (gw, _phone, mut ws) = signed_in("mail-off", "").await;
    let id = ws.ended_chat("kim@y.org", "s", "b").await;
    let answer = ws
        .rpc("zephyr.web_challenge", mail_op(&id, "kim@y.org", "s", "b"))
        .await;
    let why = answer["error"]["message"].as_str().unwrap();
    assert!(why.starts_with("mail is not set up"), "{answer}");
    gw.shutdown().await;

    let (gw, _phone, mut ws) = signed_in("mail-bad", MAIL_FROM).await;
    for (to, subject, body, why) in [
        (
            "a@y.org, b@y.org",
            "s",
            "b",
            "write one email address in To",
        ),
        ("", "s", "b", "write one email address in To"),
        ("a@y.org", "", "b", "the subject or the text is empty"),
    ] {
        let id = ws.ended_chat(to, subject, body).await;
        let answer = ws
            .rpc("zephyr.web_challenge", mail_op(&id, to, subject, body))
            .await;
        assert_eq!(answer["error"]["message"], why, "{to:?}");
    }
    let m = ws
        .meeting("save", json!({"title": "Prep", "kind": "chat"}))
        .await;
    let answer = ws
        .rpc("zephyr.web_challenge", mail_op(&m["id"], "", "", ""))
        .await;
    assert_eq!(
        answer["error"]["message"],
        "only an ended chat has a follow-up"
    );
    gw.shutdown().await;
}

// ---- the browser tests' server (qa/web-e2e) ----

/// Not a check of its own: the real router, web listener and fake child, with a passkey enrolled
/// through the test authenticator, for the browser tests in qa/web-e2e, whose runner starts it.
/// With `ZEPHYR_E2E_DIR` set it writes the session's `cookie` and then the web listener's `port`
/// there, and serves until a `done` file appears (two hours at most); without it, it returns at
/// once, so `cargo test -- --ignored` (the real-rpi check) passes over it.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "the server of qa/web-e2e; its runner sets ZEPHYR_E2E_DIR"]
async fn serve_for_e2e() {
    let Some(dir) = std::env::var_os("ZEPHYR_E2E_DIR").map(PathBuf::from) else {
        return;
    };
    // `ZEPHYR_E2E_MAIL` names a stand-in for himalaya, for a test that sends a follow-up.
    let mailer = std::env::var_os("ZEPHYR_E2E_MAIL").map(PathBuf::from);
    let model = FcmStub::start().await;
    let (home, hints) = (new_home("e2e"), model.origin.clone());
    let gw = start_in(&home, free_port(), MAIL_FROM, |c| {
        c.mail_program = mailer.unwrap_or("/nonexistent/himalaya".into());
        c.hints_api = hints;
    });
    gw.up().await;
    let cookie = gw.enrol("e2e", &Authenticator::new("e2e-cred")).await;
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("cookie"), cookie).unwrap();
    // The port last, written whole: the runner takes the server as ready once it reads one.
    std::fs::write(dir.join("port.tmp"), gw.port.to_string()).unwrap();
    std::fs::rename(dir.join("port.tmp"), dir.join("port")).unwrap();
    for _ in 0..14_400 {
        if dir.join("done").exists() {
            break;
        }
        // A test that adds a device of its own (the desktop HUD) asks for a code with a file.
        if std::fs::remove_file(dir.join("want-code")).is_ok() {
            let code = gw.enrol_code("hud").await;
            std::fs::write(dir.join("code"), code).unwrap();
        }
        // And one that wants hints from a model, the key for the stub in its vault.
        if std::fs::remove_file(dir.join("want-hints")).is_ok() {
            std::fs::write(home.join("vault.toml"), HINTS_VAULT).unwrap();
            std::fs::write(dir.join("hints"), "").unwrap();
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    gw.shutdown().await;
}
