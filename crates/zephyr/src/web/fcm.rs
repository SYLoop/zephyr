//! Firebase Cloud Messaging (HTTP v1) as a second push transport (DESIGN §4.3.3): the native
//! Android app subscribes as `fcm:<registration token>` with the same keys a browser gives, and
//! gets the same RFC 8291 body as a Web Push, base64 in a data message, so Google never sees
//! plaintext. Auth is the owner's Google service account, kept in the vault's `fcm` service.

use crate::config::Config;
use data_encoding::{BASE64, BASE64URL_NOPAD as B64};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;

/// FCM's data limit is 4096 bytes; base64 of an aes128gcm body (103 bytes over the plaintext)
/// at this size is under 3.9 KB.
pub const MAX_PLAINTEXT: usize = 2800;

/// The registration token of an `fcm:` endpoint: printable ASCII, no spaces, at most 4096.
pub fn token(endpoint: &str) -> Option<&str> {
    let t = endpoint.strip_prefix("fcm:")?;
    ((1..=4096).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_graphic())).then_some(t)
}

/// The service account's three fields. `Debug` shows none of them.
pub struct Account {
    project_id: String,
    client_email: String,
    private_key: String,
}

impl std::fmt::Debug for Account {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Account").finish_non_exhaustive()
    }
}

impl Drop for Account {
    fn drop(&mut self) {
        crate::vault::wipe_str(&mut self.private_key);
    }
}

impl Account {
    /// From the vault service's key: the service account JSON file, in standard base64 (a
    /// terminal prompt takes one line). The message says what is wrong, never a value.
    pub fn parse(saved: &str) -> Result<Account, &'static str> {
        let json = BASE64.decode(saved.as_bytes()).map_err(|_| "not base64")?;
        let v: Value = serde_json::from_slice(&json).map_err(|_| "not JSON")?;
        let field = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        let a = Account {
            project_id: field("project_id"),
            client_email: field("client_email"),
            private_key: field("private_key"),
        };
        // The project id goes into a URL path.
        let id = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
        if a.project_id.is_empty() || !a.project_id.chars().all(id) {
            return Err("project_id is missing or not a project id");
        }
        if a.client_email.is_empty() || !a.client_email.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("client_email is missing");
        }
        a.signer()?;
        Ok(a)
    }

    /// The saved `fcm` service, read from the vault now.
    pub fn load(cfg: &Config) -> Result<Account, &'static str> {
        let vault = crate::vault::Vault::load(&crate::vault::path(cfg)).map_err(|_| "no vault")?;
        let mut service = vault.service("fcm").ok_or("not set up")?;
        let parsed = Account::parse(&service.key);
        crate::vault::wipe_str(&mut service.key);
        parsed
    }

    fn signer(&self) -> Result<ring::signature::RsaKeyPair, &'static str> {
        let body: String = (self.private_key.lines())
            .filter(|l| !l.starts_with("-----"))
            .flat_map(|l| l.split_whitespace())
            .collect();
        let der = BASE64
            .decode(body.as_bytes())
            .map_err(|_| "private_key is not PEM")?;
        ring::signature::RsaKeyPair::from_pkcs8(&der)
            .map_err(|_| "private_key is not a PKCS#8 RSA key")
    }

    /// The OAuth2 grant: an RS256 JWT good for an hour.
    pub fn jwt(&self, audience: &str, now: i64) -> Result<String, &'static str> {
        let key = self.signer()?;
        let claims = json!({"iss": self.client_email,
            "scope": "https://www.googleapis.com/auth/firebase.messaging",
            "aud": audience, "iat": now, "exp": now + 3600});
        // {"alg":"RS256","typ":"JWT"}
        let signed = format!(
            "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.{}",
            B64.encode(claims.to_string().as_bytes())
        );
        let mut sig = vec![0; key.public().modulus_len()];
        let rng = ring::rand::SystemRandom::new();
        (key.sign(
            &ring::signature::RSA_PKCS1_SHA256,
            &rng,
            signed.as_bytes(),
            &mut sig,
        ))
        .map_err(|_| "signing failed")?;
        Ok(format!("{signed}.{}", B64.encode(&sig)))
    }
}

/// (token endpoint and account, access token, its refresh time): one mint an hour.
static CACHE: Mutex<Option<HashMap<String, (String, i64)>>> = Mutex::new(None);

/// An access token for the account: the cached one until 5 minutes before it expires.
async fn access(cfg: &Config, http: &reqwest::Client, a: &Account) -> Result<String, &'static str> {
    let now = crate::now();
    let who = format!("{}\n{}", cfg.fcm_oauth, a.client_email);
    let cached = (CACHE.lock().unwrap_or_else(|e| e.into_inner()))
        .as_ref()
        .and_then(|m| m.get(&who).cloned());
    if let Some((t, _)) = cached.filter(|(_, until)| *until > now) {
        return Ok(t);
    }
    let jwt = a.jwt(&cfg.fcm_oauth, now)?;
    let res = (http.post(&cfg.fcm_oauth))
        .form(&[
            ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
            ("assertion", &jwt),
        ])
        .send()
        .await
        .map_err(|_| "the token endpoint did not answer")?;
    if !res.status().is_success() {
        return Err("the token endpoint refused the service account");
    }
    let v: Value = res
        .json()
        .await
        .map_err(|_| "the token endpoint's answer is unreadable")?;
    let token = v["access_token"]
        .as_str()
        .ok_or("no access token")?
        .to_string();
    let life = v["expires_in"].as_i64().unwrap_or(0).min(3600);
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let map = cache.get_or_insert_default();
    // One entry per account in practice; the cap only bounds what a test process makes.
    if map.len() > 8 {
        map.clear();
    }
    map.insert(who, (token.clone(), now + life - 300));
    Ok(token)
}

/// `doctor`'s line, when an `fcm:` subscription exists or the service is saved: whether the
/// service account parses and Google gives it an access token. Presence only, never a value.
pub async fn doctor(cfg: &Config) -> Option<(String, bool)> {
    let subs = (crate::store::Store::open(&cfg.db_path()).ok())
        .and_then(|s| s.pushes().ok())
        .is_some_and(|p| p.iter().any(|s| token(&s.endpoint).is_some()));
    let account = Account::load(cfg);
    if !subs && matches!(account, Err("not set up")) {
        return None;
    }
    let minted = match &account {
        Ok(a) => {
            let http = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10));
            access(cfg, &http.build().unwrap_or_default(), a)
                .await
                .map(drop)
        }
        Err(why) => Err(*why),
    };
    Some(match minted {
        Ok(()) => (
            "FCM service account loads and Google gives it an access token".into(),
            true,
        ),
        Err(why) => (
            format!("FCM service account: {why} (zephyr vault add service fcm)"),
            false,
        ),
    })
}

/// What became of one message.
pub enum Sent {
    Ok,
    /// FCM no longer knows the token: drop the subscription.
    Gone,
    Failed(String),
}

/// Posts `body` (an aes128gcm message) to one registration token. Errors name no token and no
/// payload.
pub async fn deliver(
    cfg: &Config,
    http: &reqwest::Client,
    a: &Account,
    token: &str,
    body: &[u8],
    ttl: u32,
) -> Sent {
    let access = match access(cfg, http, a).await {
        Ok(t) => t,
        Err(why) => return Sent::Failed(why.into()),
    };
    let message = json!({"message": {"token": token, "data": {"z": BASE64.encode(body)},
        "android": {"priority": "high", "ttl": format!("{ttl}s")}}});
    let url = format!("{}/v1/projects/{}/messages:send", cfg.fcm_api, a.project_id);
    let res = match http
        .post(url)
        .bearer_auth(&access)
        .json(&message)
        .send()
        .await
    {
        Ok(res) => res,
        Err(e) if e.is_timeout() => return Sent::Failed("timed out".into()),
        Err(_) => return Sent::Failed("did not connect".into()),
    };
    let code = res.status().as_u16();
    if code == 401 {
        *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
    if (200..300).contains(&code) {
        return Sent::Ok;
    }
    let err: Value = res.json().await.unwrap_or_default();
    let status = err["error"]["status"].as_str().unwrap_or_default();
    let unregistered = err["error"]["details"]
        .as_array()
        .is_some_and(|d| d.iter().any(|d| d["errorCode"] == "UNREGISTERED"));
    // Only a token FCM says is gone is dropped: a 400 INVALID_ARGUMENT can be our own payload,
    // and dropping on it would silently unsubscribe every phone.
    if unregistered || code == 404 {
        Sent::Gone
    } else {
        Sent::Failed(format!("refused: {code} {status}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{UnparsedPublicKey, RSA_PKCS1_2048_8192_SHA256};

    /// A test-only key (tests/fixtures/fcm-test-key.pem): it signs for nothing real.
    const PEM: &str = include_str!("../../tests/fixtures/fcm-test-key.pem");
    const PUBLIC: &[u8] = include_bytes!("../../tests/fixtures/fcm-test-key.pub.der");

    pub fn saved() -> String {
        let sa = json!({"type": "service_account", "project_id": "demo-1", "private_key": PEM,
            "client_email": "z@demo-1.iam.gserviceaccount.com"});
        BASE64.encode(sa.to_string().as_bytes())
    }

    #[test]
    fn tokens_are_printable_and_capped() {
        assert_eq!(token("fcm:abc:APA91b-_x"), Some("abc:APA91b-_x"));
        for bad in [
            "fcm:",
            "fcm:a b",
            "fcm:a\nb",
            "fcm:é",
            "https://x/fcm:a",
            "FCM:a",
        ] {
            assert_eq!(token(bad), None, "{bad}");
        }
        assert!(token(&format!("fcm:{}", "a".repeat(4096))).is_some());
        assert!(token(&format!("fcm:{}", "a".repeat(4097))).is_none());
        // Web Push's own endpoint list is untouched: an fcm: token is no URL it accepts.
        assert!(super::super::push::allowed_endpoint("fcm:abc", &[]).is_none());
    }

    #[test]
    fn the_jwt_verifies_under_the_public_key_and_names_the_grant() {
        let a = Account::parse(&saved()).unwrap();
        let jwt = a.jwt("https://oauth2.googleapis.com/token", 1_000).unwrap();
        let (signed, sig) = jwt.rsplit_once('.').unwrap();
        UnparsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA256, PUBLIC)
            .verify(signed.as_bytes(), &B64.decode(sig.as_bytes()).unwrap())
            .expect("an RS256 signature");
        let (head, claims) = signed.split_once('.').unwrap();
        let head: Value = serde_json::from_slice(&B64.decode(head.as_bytes()).unwrap()).unwrap();
        assert_eq!(head, json!({"alg": "RS256", "typ": "JWT"}));
        let claims: Value =
            serde_json::from_slice(&B64.decode(claims.as_bytes()).unwrap()).unwrap();
        assert_eq!(
            claims,
            json!({"iss": "z@demo-1.iam.gserviceaccount.com", "iat": 1000, "exp": 4600,
                "scope": "https://www.googleapis.com/auth/firebase.messaging",
                "aud": "https://oauth2.googleapis.com/token"})
        );
    }

    #[test]
    fn a_bad_service_account_is_refused_without_its_value() {
        for bad in [
            "%%%",
            &BASE64.encode(b"nope"),
            &BASE64.encode(br#"{"project_id":"a/b"}"#),
        ] {
            assert!(Account::parse(bad).is_err());
        }
        let a = Account::parse(&saved()).unwrap();
        assert!(!format!("{a:?}").contains("demo"));
    }

    #[test]
    fn the_vault_takes_an_fcm_service_only_as_a_google_account_json() {
        let svc = |provider: &str, key: &str| crate::vault::Service {
            name: "fcm".into(),
            provider: provider.into(),
            key: key.into(),
            ..Default::default()
        };
        let mut v = crate::vault::Vault::parse("").unwrap();
        assert!(v.put_service(svc("google", &saved())).is_ok());
        assert!(v.put_service(svc("telnyx", &saved())).is_err());
        assert!(v.put_service(svc("google", "bm9wZQ==")).is_err());
        assert!(v.list().contains("service fcm: google; a key is saved"));
    }
}
