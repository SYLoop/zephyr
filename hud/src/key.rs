//! The HUD as its own passkey (docs/hud.md): WKWebView has no passkeys for an app like this one, so
//! the core answers `navigator.credentials` for the web app's page (`page.js`), as the phone app
//! does for itself (`mobile/src/webauthn.ts`). The daemon checks the result like any passkey's
//! (`crates/zephyr/src/web/passkey.rs`): host, origin, challenge, user verification, a count that
//! grows, and an ES256 signature.
//!
//! On macOS the key is the Secure Enclave's and signs only after Touch ID or the login password
//! (`macos/enclave.swift`). Elsewhere, where the HUD is only developed and tested, it is a file.

use data_encoding::BASE64URL_NOPAD as B64;
use ring::digest::{digest, SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const UP: u8 = 0x01;
const UV: u8 = 0x04;
const AT: u8 = 0x40;
/// DER for "an EC public key on P-256, uncompressed", before the 65-byte point.
const SPKI_PREFIX: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

/// `hud-key.json`: which key answers for which server. `key` is the enclave's encrypted form.
#[derive(Serialize, Deserialize, Clone)]
struct Identity {
    host: String,
    id: String,
    user: String,
    count: u32,
    key: String,
}

/// What the page asked for: `navigator.credentials.create` or `.get`, binary fields as base64url.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub id: u64,
    kind: String,
    challenge: String,
    #[serde(default)]
    rp_id: String,
    #[serde(default)]
    user: String,
    /// `create`: keys the server has already; `get`: the ones it takes, any when empty.
    #[serde(default)]
    keys: Vec<String>,
}

pub struct Authenticator {
    path: PathBuf,
    /// One ceremony at a time, so the count is written before the next one reads it.
    busy: Mutex<()>,
}

fn sha256(data: &[u8]) -> Vec<u8> {
    digest(&SHA256, data).as_ref().to_vec()
}

/// The JSON a browser puts in clientDataJSON. The origin is the HUD's own server, never the page's
/// word for it.
fn client_data(kind: &str, challenge: &str, host: &str) -> Vec<u8> {
    // Written out, so the order is a browser's. Both values are checked to need no escaping.
    format!(r#"{{"type":"{kind}","challenge":"{challenge}","origin":"https://{host}"}}"#)
        .into_bytes()
}

fn auth_data(host: &str, flags: u8, count: u32) -> Vec<u8> {
    let mut out = sha256(host.as_bytes());
    out.push(flags);
    out.extend(count.to_be_bytes());
    out
}

/// The authenticator data of a registration: a zero AAGUID, the id and the key as COSE (EC2,
/// ES256, P-256, x, y).
fn attested(host: &str, id: &[u8], point: &[u8]) -> Vec<u8> {
    let mut out = auth_data(host, UP | UV | AT, 0);
    out.extend([0; 16]);
    out.extend((id.len() as u16).to_be_bytes());
    out.extend(id);
    out.extend([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]);
    out.extend(&point[1..33]);
    out.extend([0x22, 0x58, 0x20]);
    out.extend(&point[33..65]);
    out
}

impl Authenticator {
    pub fn new(dir: &Path) -> Self {
        Self {
            path: dir.join("hud-key.json"),
            busy: Mutex::new(()),
        }
    }

    fn load(&self, host: &str) -> Option<Identity> {
        let text = std::fs::read_to_string(&self.path).ok()?;
        serde_json::from_str(&text)
            .ok()
            .filter(|i: &Identity| i.host == host)
    }

    /// Written whole and readable by this user alone.
    fn save(&self, identity: &Identity) -> Result<(), String> {
        let write = || -> std::io::Result<()> {
            use std::io::Write;
            let tmp = self.path.with_extension("tmp");
            let _ = std::fs::remove_file(&tmp);
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            let mut file = options.open(&tmp)?;
            file.write_all(&serde_json::to_vec(identity)?)?;
            file.sync_all()?;
            std::fs::rename(&tmp, &self.path)
        };
        write().map_err(|e| format!("this HUD's key could not be saved: {e}"))
    }

    /// Answers `ask` for the page of `host`: what the page's promise resolves to, or why not. May
    /// wait for the owner's finger.
    pub fn answer(&self, host: &str, ask: &Ask) -> Result<Value, String> {
        let _one = self.busy.lock().unwrap_or_else(|e| e.into_inner());
        if B64.decode(ask.challenge.as_bytes()).map(|c| c.len()) != Ok(32) {
            return Err("the server's challenge is malformed".into());
        }
        if !ask.rp_id.is_empty() && ask.rp_id != host {
            return Err("that request is for another server".into());
        }
        match ask.kind.as_str() {
            "create" => self.create(host, ask),
            "get" => self.get(host, ask),
            _ => Err("not something this HUD signs".into()),
        }
    }

    fn create(&self, host: &str, ask: &Ask) -> Result<Value, String> {
        if (self.load(host)).is_some_and(|i| ask.keys.contains(&i.id)) {
            return Err("this HUD is already added; sign in instead".into());
        }
        let (key, point) = platform::create()?;
        // Enrolling says "user verified", so the owner is asked now, and a key that cannot sign
        // is found out before the server knows it.
        platform::sign(&key, b"zephyr hud", &format!("add this Mac to {host}"))?;
        let mut id = [0; 20];
        SystemRandom::new()
            .fill(&mut id)
            .map_err(|_| "no random numbers")?;
        let id = B64.encode(&id);
        self.save(&Identity {
            host: host.into(),
            id: id.clone(),
            user: ask.user.clone(),
            count: 0,
            key: B64.encode(&key),
        })?;
        Ok(registration(host, &ask.challenge, &id, &point))
    }

    fn get(&self, host: &str, ask: &Ask) -> Result<Value, String> {
        let mut identity = self
            .load(host)
            .ok_or("this HUD has no key for that server yet; add this device first")?;
        if !ask.keys.is_empty() && !ask.keys.contains(&identity.id) {
            return Err("this HUD signed in with another key; sign out and in again".into());
        }
        let key = B64
            .decode(identity.key.as_bytes())
            .map_err(|_| "this HUD's key file is damaged; add this device again")?;
        // Written before it is used: a number skipped is harmless, one used twice is refused.
        identity.count += 1;
        self.save(&identity)?;
        let (client, auth, message) = to_sign(host, &ask.challenge, identity.count);
        let reason = format!("sign in to or confirm on {host}");
        let signature = platform::sign(&key, &message, &reason)?;
        Ok(json!({
            "id": identity.id,
            "clientDataJSON": B64.encode(&client),
            "authenticatorData": B64.encode(&auth),
            "signature": B64.encode(&signature),
            "userHandle": identity.user,
        }))
    }
}

fn registration(host: &str, challenge: &str, id: &str, point: &[u8]) -> Value {
    let raw = B64.decode(id.as_bytes()).unwrap_or_default();
    json!({
        "id": id,
        "clientDataJSON": B64.encode(&client_data("webauthn.create", challenge, host)),
        "authenticatorData": B64.encode(&attested(host, &raw, point)),
        "publicKey": B64.encode(&[&SPKI_PREFIX[..], point].concat()),
        "alg": -7,
    })
}

/// The client data and the authenticator data of an assertion, and the bytes its key signs.
fn to_sign(host: &str, challenge: &str, count: u32) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
    let client = client_data("webauthn.get", challenge, host);
    let auth = auth_data(host, UP | UV, count);
    let message = [auth.as_slice(), &sha256(&client)].concat();
    (client, auth, message)
}

/// The Secure Enclave, through `macos/enclave.swift`.
#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::{c_char, CString};

    extern "C" {
        #[cfg(test)]
        pub fn zephyr_enclave_available() -> i32;
        fn zephyr_enclave_create(
            blob: *mut u8,
            blob_len: *mut isize,
            point: *mut u8,
            point_len: *mut isize,
        ) -> i32;
        fn zephyr_enclave_sign(
            blob: *const u8,
            blob_len: isize,
            message: *const u8,
            message_len: isize,
            reason: *const c_char,
            signature: *mut u8,
            signature_len: *mut isize,
        ) -> i32;
    }

    fn check(code: i32) -> Result<(), String> {
        match code {
            0 => Ok(()),
            1 => Err("this Mac has no Secure Enclave, which holds the HUD's key".into()),
            2 => Err("cancelled".into()),
            n => Err(format!("the Secure Enclave refused ({n})")),
        }
    }

    pub fn create() -> Result<(Vec<u8>, Vec<u8>), String> {
        let (mut blob, mut point) = (vec![0; 1024], vec![0; 65]);
        let (mut blob_len, mut point_len) = (1024, 65);
        // SAFETY: each buffer is as long as the length beside it says, and Swift writes no more.
        check(unsafe {
            zephyr_enclave_create(
                blob.as_mut_ptr(),
                &mut blob_len,
                point.as_mut_ptr(),
                &mut point_len,
            )
        })?;
        blob.truncate(blob_len as usize);
        match point_len {
            65 => Ok((blob, point)),
            _ => Err("the Secure Enclave gave no P-256 key".into()),
        }
    }

    pub fn sign(key: &[u8], message: &[u8], reason: &str) -> Result<Vec<u8>, String> {
        let reason = CString::new(reason).map_err(|_| "bad reason")?;
        let (mut out, mut len) = (vec![0; 128], 128);
        // SAFETY: as above; the inputs outlive the call, which blocks until it is done with them.
        check(unsafe {
            zephyr_enclave_sign(
                key.as_ptr(),
                key.len() as isize,
                message.as_ptr(),
                message.len() as isize,
                reason.as_ptr(),
                out.as_mut_ptr(),
                &mut len,
            )
        })?;
        out.truncate(len as usize);
        Ok(out)
    }
}

/// A key in the HUD's own file, for development and tests: no enclave, and nobody is asked.
#[cfg(not(target_os = "macos"))]
mod platform {
    use ring::rand::SystemRandom;
    use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_ASN1_SIGNING as ALG};

    pub fn create() -> Result<(Vec<u8>, Vec<u8>), String> {
        let rng = SystemRandom::new();
        let key = EcdsaKeyPair::generate_pkcs8(&ALG, &rng).map_err(|e| e.to_string())?;
        let pair = EcdsaKeyPair::from_pkcs8(&ALG, key.as_ref(), &rng).map_err(|e| e.to_string())?;
        Ok((key.as_ref().to_vec(), pair.public_key().as_ref().to_vec()))
    }

    pub fn sign(key: &[u8], message: &[u8], _reason: &str) -> Result<Vec<u8>, String> {
        let rng = SystemRandom::new();
        let pair = EcdsaKeyPair::from_pkcs8(&ALG, key, &rng).map_err(|e| e.to_string())?;
        let signature = pair.sign(&rng, message).map_err(|e| e.to_string())?;
        Ok(signature.as_ref().to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The phone app's vectors, which the daemon's own tests check too: the same input gives the
    /// same bytes here.
    #[test]
    fn it_builds_what_the_phone_app_builds() {
        let text = include_str!("../../mobile/test/vectors/webauthn.json");
        let v: Value = serde_json::from_str(text).unwrap();
        let host = v["host"].as_str().unwrap();
        let text = |v: &Value| v.as_str().unwrap().to_string();
        let r = &v["registration"];
        let spki = B64
            .decode(text(&r["body"]["publicKey"]).as_bytes())
            .unwrap();
        let point = spki.strip_prefix(&SPKI_PREFIX[..]).unwrap();
        let made = registration(host, &text(&r["challenge"]), &text(&r["body"]["id"]), point);
        for field in [
            "id",
            "clientDataJSON",
            "authenticatorData",
            "publicKey",
            "alg",
        ] {
            assert_eq!(made[field], r["body"][field], "{field}");
        }
        let a = &v["assertion"];
        let count = a["counter"].as_u64().unwrap() as u32;
        let (client, auth, message) = to_sign(host, &text(&a["challenge"]), count);
        assert_eq!(B64.encode(&client), a["body"]["clientDataJSON"]);
        assert_eq!(B64.encode(&auth), a["body"]["authenticatorData"]);
        let signature = B64
            .decode(text(&a["body"]["signature"]).as_bytes())
            .unwrap();
        ring::signature::UnparsedPublicKey::new(&ring::signature::ECDSA_P256_SHA256_ASN1, point)
            .verify(&message, &signature)
            .expect("the phone's signature is over the same bytes");
    }

    fn ask(kind: &str, rp: &str, keys: &[&str]) -> Ask {
        serde_json::from_value(json!({"id": 1, "kind": kind, "rpId": rp, "user": "dXNlcg",
            "challenge": B64.encode(&[7; 32]), "keys": keys}))
        .unwrap()
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn a_key_signs_for_its_own_server_alone_and_its_count_grows() {
        let dir = std::env::temp_dir().join(format!("zephyr-hud-key-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let hud = Authenticator::new(&dir);
        let none = hud.answer("a.test", &ask("get", "a.test", &[]));
        assert!(none.unwrap_err().contains("no key"));
        let made = hud.answer("a.test", &ask("create", "a.test", &[])).unwrap();
        let id = made["id"].as_str().unwrap();
        let count = |v: &Value| {
            let auth = B64
                .decode(v["authenticatorData"].as_str().unwrap().as_bytes())
                .unwrap();
            u32::from_be_bytes(auth[33..37].try_into().unwrap())
        };
        // A new instance reads the count the last one wrote.
        for n in 1..=3 {
            let got = Authenticator::new(&dir)
                .answer("a.test", &ask("get", "a.test", &[id]))
                .unwrap();
            assert_eq!((count(&got), &got["userHandle"]), (n, &json!("dXNlcg")));
        }
        for (host, ask) in [
            ("b.test", ask("get", "b.test", &[])),
            ("a.test", ask("get", "b.test", &[])),
            ("a.test", ask("get", "a.test", &["b3RoZXI"])),
            ("a.test", ask("create", "a.test", &[id])),
            ("a.test", ask("steal", "a.test", &[])),
        ] {
            assert!(hud.answer(host, &ask).is_err());
        }
        let mut bad = ask("get", "a.test", &[]);
        bad.challenge = "x\",\"origin\":\"https://evil".into();
        assert!(hud.answer("a.test", &bad).is_err());
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(dir.join("hud-key.json")).unwrap();
        assert_eq!(mode.permissions().mode() & 0o777, 0o600);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// CI's Macs may have no enclave and nobody to touch a sensor: that the Swift code links, loads
    /// and answers is what can be checked there.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_enclave_code_loads_and_answers() {
        // SAFETY: it takes nothing and touches nothing.
        let code = unsafe { platform::zephyr_enclave_available() };
        assert!(code == 0 || code == 1, "{code}");
        if code == 1 {
            let hud = Authenticator::new(&std::env::temp_dir());
            let why = hud.answer("a.test", &ask("create", "a.test", &[]));
            assert!(why.unwrap_err().contains("no Secure Enclave"));
        }
    }
}
