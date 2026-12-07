//! Apple Push Notification service as the iOS app's push transport (DESIGN §4.3.3): the app
//! subscribes as `apns:<device token, hex>`, and the daemon posts to APNs itself over HTTP/2
//! with a token signed by the owner's APNs key, kept in the vault's `apns` service.
//!
//! The alert carries no content: a card's number or "a reply", never its text. Android decrypts
//! the sealed body on the phone; iOS would need a Notification Service Extension for that.
//! shortcut: content-free alerts; add an NSE that opens the RFC 8291 body to show the text.

use crate::config::Config;
use data_encoding::{BASE64, BASE64URL_NOPAD as B64};
use ring::signature::{EcdsaKeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde_json::{json, Value};
use std::sync::Mutex;

pub use super::fcm::Sent;

/// The device token of an `apns:` endpoint: hex, 32 to 100 bytes (Apple's are 32 today).
pub fn token(endpoint: &str) -> Option<&str> {
    let t = endpoint.strip_prefix("apns:")?;
    ((64..=200).contains(&t.len()) && t.len() % 2 == 0 && t.bytes().all(|b| b.is_ascii_hexdigit()))
        .then_some(t)
}

/// The owner's APNs auth key and where it may send. `Debug` shows none of it.
pub struct Key {
    team: String,
    key_id: String,
    /// The app's bundle id, APNs' `apns-topic`.
    pub topic: String,
    pkcs8: Vec<u8>,
}

impl std::fmt::Debug for Key {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Key").finish_non_exhaustive()
    }
}

impl Drop for Key {
    fn drop(&mut self) {
        self.pkcs8.fill(0);
    }
}

impl Key {
    /// From the vault service: `account` is `TEAMID.KEYID.BUNDLE.ID` (Apple's ids are ten
    /// capitals or digits) and the key is the `.p8` file in standard base64. The message says
    /// what is wrong, never a value.
    pub fn parse(account: &str, saved: &str) -> Result<Key, &'static str> {
        let ten = |s: &str| {
            s.len() == 10
                && s.bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        };
        let mut parts = account.splitn(3, '.');
        let (team, key_id, topic) = match (parts.next(), parts.next(), parts.next()) {
            (Some(t), Some(k), Some(b)) if ten(t) && ten(k) => (t, k, b),
            _ => return Err("--account is TEAMID.KEYID.BUNDLEID"),
        };
        let bundle = |c: char| c.is_ascii_alphanumeric() || c == '.' || c == '-';
        if topic.is_empty() || !topic.chars().all(bundle) {
            return Err("the bundle id in --account is not a bundle id");
        }
        let pem = BASE64.decode(saved.as_bytes()).map_err(|_| "not base64")?;
        let pem = String::from_utf8(pem).map_err(|_| "not a .p8 file")?;
        let body: String = (pem.lines())
            .filter(|l| !l.starts_with("-----"))
            .flat_map(|l| l.split_whitespace())
            .collect();
        let key = Key {
            team: team.into(),
            key_id: key_id.into(),
            topic: topic.into(),
            pkcs8: BASE64
                .decode(body.as_bytes())
                .map_err(|_| "not a .p8 file")?,
        };
        key.signer()?;
        Ok(key)
    }

    /// The saved `apns` service, read from the vault now.
    pub fn load(cfg: &Config) -> Result<Key, &'static str> {
        let vault = crate::vault::Vault::load(&crate::vault::path(cfg)).map_err(|_| "no vault")?;
        let mut service = vault.service("apns").ok_or("not set up")?;
        let parsed = Key::parse(&service.account, &service.key);
        crate::vault::wipe_str(&mut service.key);
        parsed
    }

    fn signer(&self) -> Result<EcdsaKeyPair, &'static str> {
        let rng = ring::rand::SystemRandom::new();
        EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &self.pkcs8, &rng)
            .map_err(|_| "the key is not an APNs (P-256) .p8 key")
    }

    /// APNs' provider token: ES256, `kid` the key id, `iss` the team, `iat` now.
    pub fn jwt(&self, now: i64) -> Result<String, &'static str> {
        let header = json!({"alg": "ES256", "kid": self.key_id});
        let claims = json!({"iss": self.team, "iat": now});
        let signed = format!(
            "{}.{}",
            B64.encode(header.to_string().as_bytes()),
            B64.encode(claims.to_string().as_bytes())
        );
        let rng = ring::rand::SystemRandom::new();
        let sig = (self.signer()?)
            .sign(&rng, signed.as_bytes())
            .map_err(|_| "signing failed")?;
        Ok(format!("{signed}.{}", B64.encode(sig.as_ref())))
    }
}

/// (team and key, token, when to make a new one). Apple refuses a token over an hour old and
/// one replaced more often than every 20 minutes: 40 minutes sits between.
static CACHE: Mutex<Option<(String, String, i64)>> = Mutex::new(None);

fn bearer(k: &Key) -> Result<String, &'static str> {
    let now = crate::now();
    let who = format!("{}.{}", k.team, k.key_id);
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((w, t, until)) = cache.as_ref() {
        if *w == who && *until > now {
            return Ok(t.clone());
        }
    }
    let t = k.jwt(now)?;
    *cache = Some((who, t.clone(), now + 40 * 60));
    Ok(t)
}

/// The alert for a push payload ([`super::push::card`] or `reply`) and its collapse id (a
/// card's notification replaces itself, as its tag does in a browser). Only the card's number
/// and whether it is quick go to Apple; `body` is what expo-notifications hands the app as data.
pub fn alert(payload: &Value) -> (Value, String) {
    if payload["kind"] == "card" {
        let id = payload["id"].as_i64().unwrap_or(0);
        let quick = payload["quick"].as_bool().unwrap_or(false);
        let aps = json!({"alert": {"title": format!("zephyr: approve #{id}"),
            "body": "Open zephyr to see what it asks."}, "sound": "default",
            "category": if quick { "card-quick" } else { "card" }});
        let data = json!({"kind": "card", "id": id, "quick": quick});
        (json!({"aps": aps, "body": data}), format!("card-{id}"))
    } else {
        let aps = json!({"alert": {"title": "zephyr", "body": "New reply"}});
        (
            json!({"aps": aps, "body": {"kind": "reply"}}),
            "reply".into(),
        )
    }
}

/// `doctor`'s line, when an `apns:` subscription exists or the service is saved: whether the
/// key loads and signs. Apple is not asked; a refusal shows in the log at the next push.
pub async fn doctor(cfg: &Config) -> Option<(String, bool)> {
    let subs = (crate::store::Store::open(&cfg.db_path()).ok())
        .and_then(|s| s.pushes().ok())
        .is_some_and(|p| p.iter().any(|s| token(&s.endpoint).is_some()));
    let key = Key::load(cfg);
    if !subs && matches!(key, Err("not set up")) {
        return None;
    }
    Some(match key.and_then(|k| k.jwt(crate::now()).map(drop)) {
        Ok(()) => ("APNs key loads and signs".into(), true),
        Err(why) => (
            format!("APNs key: {why} (zephyr vault add service apns)"),
            false,
        ),
    })
}

/// Posts one alert. A development build's token is only good on Apple's sandbox, which the
/// app cannot tell from inside, so a production `BadDeviceToken` is tried there once; a token
/// both refuse is dropped, as is one APNs says is unregistered (410). Errors name no token.
pub async fn deliver(
    cfg: &Config,
    http: &reqwest::Client,
    k: &Key,
    token: &str,
    payload: &Value,
    urgency: &str,
    ttl: u32,
) -> Sent {
    let jwt = match bearer(k) {
        Ok(t) => t,
        Err(why) => return Sent::Failed(why.into()),
    };
    let (body, collapse) = alert(payload);
    let mut bad = 0;
    for api in [&cfg.apns_api, &cfg.apns_sandbox_api] {
        let res = (http.post(format!("{api}/3/device/{token}")))
            .bearer_auth(&jwt)
            .header("apns-topic", &k.topic)
            .header("apns-push-type", "alert")
            .header("apns-priority", if urgency == "high" { "10" } else { "5" })
            .header(
                "apns-expiration",
                (crate::now() + i64::from(ttl)).to_string(),
            )
            .header("apns-collapse-id", &collapse)
            .json(&body)
            .send()
            .await;
        let res = match res {
            Ok(res) => res,
            Err(e) if e.is_timeout() => return Sent::Failed("timed out".into()),
            Err(_) => return Sent::Failed("did not connect".into()),
        };
        let code = res.status().as_u16();
        if (200..300).contains(&code) {
            return Sent::Ok;
        }
        let reason: Value = res.json().await.unwrap_or_default();
        let reason = reason["reason"].as_str().unwrap_or_default().to_string();
        if code == 403 {
            *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
        match (code, reason.as_str()) {
            (410, _) => return Sent::Gone,
            (400, "BadDeviceToken") => bad += 1,
            // Only the reason Apple gives, which is one of its fixed words.
            _ => {
                let reason: String = reason
                    .chars()
                    .filter(char::is_ascii_alphanumeric)
                    .take(40)
                    .collect();
                return Sent::Failed(format!("refused: {code} {reason}"));
            }
        }
    }
    if bad == 2 {
        Sent::Gone
    } else {
        Sent::Failed("refused".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A test-only key (tests/fixtures/apns-test-key.p8): it signs for nothing real.
    const P8: &str = include_str!("../../tests/fixtures/apns-test-key.p8");
    const ACCOUNT: &str = "ABCDE12345.KEY0000001.io.github.yansigit.zephyr";

    #[test]
    fn tokens_are_hex_of_a_sane_length() {
        let t = "ab".repeat(32);
        assert_eq!(token(&format!("apns:{t}")), Some(t.as_str()));
        for bad in [
            "apns:",
            "apns:abc",
            &format!("apns:{}g", "a".repeat(63)),
            &format!("fcm:{t}"),
        ] {
            assert_eq!(token(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_key_parses_signs_and_says_what_is_wrong() {
        let saved = BASE64.encode(P8.as_bytes());
        let k = Key::parse(ACCOUNT, &saved).unwrap();
        assert_eq!(k.topic, "io.github.yansigit.zephyr");
        let jwt = k.jwt(1_700_000_000).unwrap();
        let parts: Vec<_> = jwt.split('.').collect();
        let header: Value =
            serde_json::from_slice(&B64.decode(parts[0].as_bytes()).unwrap()).unwrap();
        let claims: Value =
            serde_json::from_slice(&B64.decode(parts[1].as_bytes()).unwrap()).unwrap();
        assert_eq!(header, json!({"alg": "ES256", "kid": "KEY0000001"}));
        assert_eq!(claims, json!({"iss": "ABCDE12345", "iat": 1_700_000_000}));
        use ring::signature::KeyPair;
        let public = k.signer().unwrap().public_key().as_ref().to_vec();
        let v = ring::signature::UnparsedPublicKey::new(
            &ring::signature::ECDSA_P256_SHA256_FIXED,
            public,
        );
        v.verify(
            format!("{}.{}", parts[0], parts[1]).as_bytes(),
            &B64.decode(parts[2].as_bytes()).unwrap(),
        )
        .unwrap();
        assert!(!format!("{k:?}").contains("ABCDE"), "Debug hides the key");
        assert_eq!(
            Key::parse("ABCDE12345.KEY0000001", &saved).unwrap_err(),
            "--account is TEAMID.KEYID.BUNDLEID"
        );
        assert_eq!(
            Key::parse("abcde12345.KEY0000001.x", &saved).unwrap_err(),
            "--account is TEAMID.KEYID.BUNDLEID"
        );
        assert_eq!(Key::parse(ACCOUNT, "@@").unwrap_err(), "not base64");
        let rsa = BASE64.encode(include_bytes!("../../tests/fixtures/fcm-test-key.pem"));
        assert_eq!(
            Key::parse(ACCOUNT, &rsa).unwrap_err(),
            "the key is not an APNs (P-256) .p8 key"
        );
    }

    #[test]
    fn the_alert_carries_the_number_and_never_the_text() {
        let (body, collapse) = alert(&super::super::push::card(7, "send money to a@x.org", true));
        assert_eq!(collapse, "card-7");
        assert!(!body.to_string().contains("a@x.org"));
        assert_eq!(
            body["body"],
            json!({"kind": "card", "id": 7, "quick": true})
        );
        assert_eq!(body["aps"]["category"], "card-quick");
        let (body, collapse) = alert(&super::super::push::reply("secret plans"));
        assert_eq!(collapse, "reply");
        assert!(!body.to_string().contains("secret"));
    }
}
