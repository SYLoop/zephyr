//! The account pool (DESIGN §4.9): which `[[account]]` the child runs on, when one is
//! rate-limited, and the per-account dirs rpi reads its credentials from.

use crate::config::{Account, Config};
use crate::store::{Cooldown, Store};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Cooldowns when the error names no reset time: 15 min, 1 h, then 4 h.
const BACKOFF: [i64; 3] = [15 * 60, 60 * 60, 4 * 60 * 60];

/// How long an account rests after a provider error: fixed, its backoff level untouched. The
/// next turn on it after that is the probe.
const PROVIDER_REST: i64 = 2 * 60;

/// The `until` of an account out of credit: it rests until the owner sends
/// `/account ready NAME` (or a turn on it completes), not until a time.
pub const TOPPED_UP: i64 = i64::MAX;

/// When a rest ends, as the owner reads it.
pub fn until(at: i64) -> String {
    match at {
        TOPPED_UP => "it is topped up (/account ready NAME)".into(),
        at => iso(at),
    }
}

/// Why a turn failed, as far as the pool is concerned (DESIGN §4.9).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Failure {
    /// A rate limit or quota, with the reset time the providers' marker carries.
    RateLimit(Option<i64>),
    /// The provider was overloaded, answered 5xx, or could not be reached.
    Provider,
    /// The account is out of credit: it rests until the owner tops it up and says so.
    Credit,
    /// The account's sign-in was refused: the owner signs it in again.
    Auth,
    Other,
}

impl Failure {
    /// Whether the pool moves to the next account.
    pub fn fails_over(self) -> bool {
        matches!(
            self,
            Failure::RateLimit(_) | Failure::Provider | Failure::Credit
        )
    }

    /// The reset time to cool the account down with: the marker's, or the end of a provider
    /// error's rest.
    pub fn resets_at(self, now: i64) -> Option<i64> {
        match self {
            Failure::RateLimit(resets) => resets,
            Failure::Provider => Some(now + PROVIDER_REST),
            Failure::Credit => Some(TOPPED_UP),
            Failure::Auth | Failure::Other => None,
        }
    }
}

/// Classifies a failed turn's error, case-insensitively. When it carries rpi's HTTP status
/// (`http error 503: ...`) that status alone decides, since a 400's text can name a message index
/// such as `messages.503`; else a status code counts only as a whole word.
pub fn classify(error: &str) -> Failure {
    let lower = error.to_ascii_lowercase();
    let has = |phrases: &[&str]| phrases.iter().any(|p| lower.contains(p));
    // Out of credit: a 402, or the providers' own words on a 400 or 429 (Anthropic answers 400,
    // OpenAI's `insufficient_quota` 429). Never on a 401 or 403, which are not about credit.
    let status = http_status(&lower);
    if status == Some("402")
        || matches!(status, None | Some("400" | "429"))
            && has(&[
                "credit balance is too low",
                "insufficient_quota",
                "insufficient credits",
                "insufficient balance",
                "requires more credits",
            ])
    {
        return Failure::Credit;
    }
    if let Some(resets) = rate_limit(error) {
        return Failure::RateLimit(resets);
    }
    // 429 is a rate limit above; 408 is rpi's stream idle timeout.
    match http_status(&lower) {
        Some("401") => return Failure::Auth,
        Some(s) if s == "408" || s.starts_with('5') => return Failure::Provider,
        Some(_) => return Failure::Other,
        None => {}
    }
    if names(&lower, &["401"])
        || has(&[
            "unauthorized",
            "authentication",
            "api key",
            "api_key",
            "api-key",
            "token has expired",
            "token expired",
            "invalid_grant",
        ])
    {
        Failure::Auth
    } else if names(&lower, &["500", "502", "503", "504", "529"])
        || has(&[
            "overloaded",
            "server error",
            "server had an error",
            "bad gateway",
            "service unavailable",
            "gateway timeout",
            "upstream connect",
            "connection error",
            "connection reset",
            "connection refused",
            "econnreset",
            "econnrefused",
            "socket hang up",
            "fetch failed",
            "network error",
            "request timed out",
            // rpi 0.24's own: an unreachable endpoint, and a stream cut mid-reply.
            "http transport error",
            "error reading sse body",
            "stream ended before",
        ])
    {
        Failure::Provider
    } else {
        Failure::Other
    }
}

/// The status of rpi's `http error NNN: ...`, as three digits.
fn http_status(lower: &str) -> Option<&str> {
    let rest = lower.split_once("http error ")?.1;
    let end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    (end == 3).then(|| &rest[..3])
}

/// Whether the error's status is one of `codes`: rpi's status when it names one, else any
/// whole word of the text.
fn names(lower: &str, codes: &[&str]) -> bool {
    match http_status(lower) {
        Some(s) => codes.contains(&s),
        None => lower
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|w| codes.contains(&w)),
    }
}

/// What a turn that failed on `account`'s sign-in tells the owner to run.
pub fn relogin(account: &Account) -> String {
    format!(
        "; sign in again with `zephyr login {} --account {}`",
        account.provider(),
        account.name
    )
}

/// Whether a failed turn's error is a rate limit. `Some(resets_at)` when it is; `resets_at`
/// comes from the providers' `rate_limited; resets_at=<unix>` marker, else a text match.
fn rate_limit(error: &str) -> Option<Option<i64>> {
    let lower = error.to_ascii_lowercase();
    if lower.contains("rate_limited;") {
        let resets = lower
            .split("resets_at=")
            .nth(1)
            .and_then(|r| r.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok());
        return Some(resets);
    }
    // `\b429\b|rate.?limit|usage limit|quota|too many requests`, case-insensitive; 429 only as a
    // whole token, so "204290 tokens" or task #1429 is not one.
    let rate_limit = lower.match_indices("rate").any(|(i, _)| {
        let rest = &lower[i + 4..];
        rest.starts_with("limit")
            || rest
                .chars()
                .next()
                .is_some_and(|c| rest[c.len_utf8()..].starts_with("limit"))
    });
    let hit = rate_limit
        || names(&lower, &["429"])
        || ["usage limit", "quota", "too many requests"]
            .iter()
            .any(|p| lower.contains(p));
    hit.then_some(None)
}

/// Marks `account` cooling down and returns when it ends. A reset time in the past counts
/// as none, so a failed account never comes straight back within the same turn.
pub fn cool_down(
    store: &Store,
    account: &str,
    error: &str,
    resets_at: Option<i64>,
    now: i64,
) -> rusqlite::Result<i64> {
    let level = store.cooldowns()?.get(account).map_or(0, |c| c.level);
    let reason: String = error.chars().take(200).collect();
    let c = match resets_at.filter(|&t| t > now) {
        Some(until) => Cooldown {
            until,
            reason,
            level,
        },
        None => Cooldown {
            until: now + BACKOFF[(level as usize).min(BACKOFF.len() - 1)],
            reason,
            level: level + 1,
        },
    };
    store.set_cooldown(account, &c)?;
    Ok(c.until)
}

/// The first account not cooling down, or the earliest reset when every one is.
pub fn pick<'a>(
    accounts: &'a [Account],
    cooling: &HashMap<String, Cooldown>,
    now: i64,
) -> Result<&'a Account, i64> {
    let until = |a: &Account| cooling.get(&a.name).map_or(0, |c| c.until);
    accounts
        .iter()
        .find(|a| until(a) <= now)
        .ok_or_else(|| accounts.iter().map(until).min().unwrap_or(now))
}

/// Creates the account's dir (owner-only: it holds `auth.json`) with links to the shared
/// `models.json` and `settings.json`, and returns it as an absolute path, as rpi requires.
pub fn prepare(cfg: &Config, account: &Account) -> anyhow::Result<PathBuf> {
    use std::os::unix::fs::DirBuilderExt;
    let _fs = crate::agent::fs();
    let shared = crate::auth_keeper::agent_dir(cfg);
    let dir = std::path::absolute(cfg.account_dir(account))?;
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)?;
    limit_retries(&shared.join("settings.json"))?;
    for f in ["models.json", "settings.json"] {
        let (src, link) = (shared.join(f), dir.join(f));
        if src.exists() && link.symlink_metadata().is_err() {
            std::os::unix::fs::symlink(&src, &link)?;
        }
    }
    Ok(dir)
}

/// rpi 0.12.0 retries an error whose text says `429`, `rate limit` or `too many requests` up to
/// 10 times with backoff (`retry.maxRetries`, `rpi-harness` `is_retryable_assistant_error`).
/// The pool caps that at one retry, so failover starts within seconds.
fn limit_retries(path: &Path) -> anyhow::Result<()> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "{}".into(),
        Err(e) => return Err(e.into()),
    };
    let mut v = match serde_json::from_str::<Value>(&text) {
        Ok(v) if v.is_object() && (v["retry"].is_null() || v["retry"].is_object()) => v,
        _ => {
            eprintln!(
                "zephyr: {} is not plain JSON; rpi's retries are left as they are",
                path.display()
            );
            return Ok(());
        }
    };
    if v["retry"]["maxRetries"].as_u64().is_some_and(|n| n <= 1) {
        return Ok(());
    }
    v["retry"]["maxRetries"] = 1.into();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.zephyr-tmp");
    let text = serde_json::to_string_pretty(&v)?;
    crate::host::conf::replace_durably(path, &tmp, text.as_bytes())?;
    Ok(())
}

/// Whether the account's `auth.json` has an entry for its provider. Only keys are read.
fn logged_in(dir: &Path, provider: &str) -> bool {
    let _fs = crate::agent::fs();
    std::fs::read_to_string(dir.join("auth.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<HashMap<String, serde::de::IgnoredAny>>(&t).ok())
        .is_some_and(|m| m.contains_key(provider))
}

/// `2026-10-28T12:00:00Z`.
pub fn iso(secs: i64) -> String {
    jiff::Timestamp::from_second(secs).map_or(secs.to_string(), |t| t.to_string())
}

/// `ready`, `cooling` (with its cooldown) or `needs login`.
pub fn state<'a>(
    cfg: &Config,
    cooling: &'a HashMap<String, Cooldown>,
    a: &Account,
    now: i64,
) -> (&'static str, Option<&'a Cooldown>) {
    match cooling.get(&a.name) {
        Some(c) if c.until == TOPPED_UP => ("out of credit", Some(c)),
        Some(c) if c.until > now => ("cooling", Some(c)),
        _ if !logged_in(&cfg.account_dir(a), a.provider()) => ("needs login", None),
        _ => ("ready", None),
    }
}

/// One line per account for `zephyr status`: ready, cooling, or needs login, and today's usage.
pub fn status(cfg: &Config, store: &Store, now: i64) -> anyhow::Result<Vec<String>> {
    let cooling = store.cooldowns()?;
    let day = store.today()?;
    cfg.accounts
        .iter()
        .map(|a| {
            let state = match state(cfg, &cooling, a, now) {
                (_, Some(c)) if c.until == TOPPED_UP => format!(
                    "out of credit until you top it up and send /account ready {} ({})",
                    a.name, c.reason
                ),
                (_, Some(c)) => format!("cooling until {} ({})", iso(c.until), c.reason),
                (state, None) => state.into(),
            };
            let (tokens, cost) = store.account_spend(&day, &a.name)?;
            let uncounted = match no_cost(cfg, (tokens, cost)) {
                true => "; its provider reports no cost, so daily_cost_usd does not count it",
                false => "",
            };
            Ok(format!(
                "account {} ({}): {state}; today {tokens} tokens, ${cost:.4}{uncounted}",
                a.name, a.model
            ))
        })
        .collect()
}

/// Whether `[budget] daily_cost_usd` is set and misses an account's usage today: tokens, but no
/// cost, since its provider reports none (zephyr's Cursor provider, for one). Also the day's
/// whole spend, when there is no `[[account]]`.
pub fn no_cost(cfg: &Config, (tokens, cost): (i64, f64)) -> bool {
    cfg.budget
        .as_ref()
        .is_some_and(|b| b.daily_cost_usd.is_some())
        && tokens > 0
        && cost == 0.0
}

/// The accounts `daily_cost_usd` does not count today, for `doctor`.
pub fn uncounted(cfg: &Config, store: &Store) -> rusqlite::Result<Vec<String>> {
    let day = store.today()?;
    let mut names = Vec::new();
    for a in &cfg.accounts {
        if no_cost(cfg, store.account_spend(&day, &a.name)?) {
            names.push(a.name.clone());
        }
    }
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_marker_carries_the_reset_and_the_text_fallback_does_not() {
        assert_eq!(
            rate_limit("rate_limited; resets_at=1793250433"),
            Some(Some(1793250433))
        );
        assert_eq!(
            rate_limit("codex: rate_limited; resets_at=17x"),
            Some(Some(17))
        );
        assert_eq!(rate_limit("rate_limited; weekly cap"), Some(None));
        for text in [
            "http error 429: slow down",
            "Rate limit reached",
            "rate-limit exceeded",
            "RATELIMIT",
            "You have hit your usage limit",
            "insufficient_quota",
            "Too Many Requests",
            "HTTP 429",
            "status=429",
        ] {
            assert_eq!(rate_limit(text), Some(None), "{text}");
        }
        for text in [
            "invalid request",
            "rate of change",
            "limit reached",
            "500 server error",
            "prompt is too long: 204290 tokens",
            "task #1429 failed: boom",
            "error 4290",
        ] {
            assert_eq!(rate_limit(text), None, "{text}");
        }
    }

    #[test]
    fn provider_errors_fail_over_and_sign_in_errors_do_not() {
        assert_eq!(classify("HTTP 429"), Failure::RateLimit(None));
        assert_eq!(
            classify("rate_limited; resets_at=17"),
            Failure::RateLimit(Some(17))
        );
        for text in [
            "529 overloaded_error: Overloaded",
            "503 Service Unavailable",
            "500 server error",
            r#"500 {"type":"api_error","message":"Internal server error"}"#,
            "502 Bad Gateway",
            "upstream connect error or disconnect/reset before headers",
            "Connection error.",
            "read ECONNRESET",
            "fetch failed",
            // The pinned rpi's own texts (rpi-ai 0.24.1 `AiError`'s Display).
            r#"http error 529: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#,
            "http error 503: Service Unavailable",
            "http error: http transport error: error sending request for url (https://api.anthropic.com/v1/messages)",
            "http error 408: stream idle timeout: no response bytes received; retry the request or increase --stream-idle-timeout",
            "sse error: error reading sse body: error decoding response body",
            "sse error: Anthropic stream ended before message_stop",
        ] {
            assert_eq!(classify(text), Failure::Provider, "{text}");
        }
        // rpi's status decides: a 400 naming a message index is the run's own failure.
        for text in [
            r#"http error 400: {"type":"error","error":{"type":"invalid_request_error","message":"messages.503.content.1: unexpected `tool_use_id` found in `tool_result` blocks"}}"#,
            "http error 400: messages.401.content.0: bad",
            "http error 400: messages.429.content.0: bad",
        ] {
            assert_eq!(classify(text), Failure::Other, "{text}");
        }
        assert_eq!(
            classify(r#"http error 401: {"error":{"type":"authentication_error"}}"#),
            Failure::Auth
        );
        assert_eq!(
            classify("http error 429: slow down"),
            Failure::RateLimit(None)
        );
        for text in [
            "401 authentication_error: invalid x-api-key",
            "Incorrect API key provided",
            "Unauthorized",
            "OAuth token has expired",
        ] {
            assert_eq!(classify(text), Failure::Auth, "{text}");
        }
        for text in [
            "invalid request: bad tool schema",
            "prompt is too long: 204290 tokens",
            "task #1429 failed: boom",
            "max_tokens: 5000 > 4096",
            "stalled: no progress for 600s",
        ] {
            assert_eq!(classify(text), Failure::Other, "{text}");
        }
        // Out of credit fails over and rests until topped up; a 401 or 403 is never credit.
        for text in [
            r#"http error 400: {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}"#,
            r#"http error 429: {"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota","code":"insufficient_quota"}}"#,
            r#"http error 402: {"error":{"message":"Insufficient credits"}}"#,
            "Insufficient Balance",
        ] {
            assert_eq!(classify(text), Failure::Credit, "{text}");
        }
        assert_eq!(
            classify("http error 403: your credit balance is too low"),
            Failure::Other
        );
        assert_eq!(classify("http error 403: Forbidden"), Failure::Other);
        assert!(Failure::Credit.fails_over());
        assert_eq!(Failure::Credit.resets_at(1000), Some(TOPPED_UP));
        assert!(Failure::RateLimit(None).fails_over() && Failure::Provider.fails_over());
        assert!(!Failure::Auth.fails_over() && !Failure::Other.fails_over());
        // A fixed rest, which `cool_down` takes as a reset time: the backoff level stays.
        assert_eq!(Failure::Provider.resets_at(1000), Some(1000 + 2 * 60));
        assert_eq!(Failure::RateLimit(Some(5)).resets_at(1000), Some(5));
    }

    #[test]
    fn backoff_climbs_and_a_reset_time_wins() {
        let dir = crate::test_dir("pool-backoff");
        let store = Store::open(&dir.join("state.db")).unwrap();
        let mut waits = Vec::new();
        for _ in 0..4 {
            waits.push(cool_down(&store, "a", "429", None, 1000).unwrap() - 1000);
        }
        assert_eq!(waits, [15 * 60, 60 * 60, 4 * 60 * 60, 4 * 60 * 60]);
        assert_eq!(cool_down(&store, "a", "x", Some(5000), 1000).unwrap(), 5000);
        assert_eq!(
            store.cooldowns().unwrap()["a"].level,
            4,
            "a reset time keeps the level"
        );
        assert_eq!(
            cool_down(&store, "b", "x", Some(999), 1000).unwrap(),
            1000 + 15 * 60
        );
        store.clear_cooldown("a").unwrap();
        assert_eq!(cool_down(&store, "a", "x", None, 0).unwrap(), 15 * 60);
    }

    #[test]
    fn picks_the_first_ready_account_or_the_earliest_reset() {
        let accounts: Vec<Account> = ["a", "b"]
            .map(|n| Account {
                name: n.into(),
                model: "p/m".into(),
            })
            .into();
        let cool = |pairs: &[(&str, i64)]| -> HashMap<String, Cooldown> {
            pairs
                .iter()
                .map(|(n, until)| {
                    let c = Cooldown {
                        until: *until,
                        reason: String::new(),
                        level: 0,
                    };
                    (n.to_string(), c)
                })
                .collect()
        };
        assert_eq!(pick(&accounts, &cool(&[]), 10).unwrap().name, "a");
        assert_eq!(pick(&accounts, &cool(&[("a", 20)]), 10).unwrap().name, "b");
        assert_eq!(pick(&accounts, &cool(&[("a", 10)]), 10).unwrap().name, "a");
        assert_eq!(
            pick(&accounts, &cool(&[("a", 30), ("b", 20)]), 10).unwrap_err(),
            20
        );
        // An account out of credit never comes back by itself: the other's reset is the wait.
        let topped = cool(&[("a", TOPPED_UP), ("b", 20)]);
        assert_eq!(pick(&accounts, &topped, 1 << 40).unwrap().name, "b");
        assert_eq!(pick(&accounts, &topped, 10).unwrap_err(), 20);
        let both = cool(&[("a", TOPPED_UP), ("b", TOPPED_UP)]);
        assert_eq!(pick(&accounts, &both, 1 << 40).unwrap_err(), TOPPED_UP);
    }

    #[test]
    fn status_shows_ready_cooling_and_needs_login_without_reading_secrets() {
        let home = crate::test_dir("pool-status");
        let cfg: Config = toml::from_str(&format!(
            "rpi = 'r'\nhome = {home:?}\n[[account]]\nname = 'a'\nmodel = 'anthropic/m'\n[[account]]\nname = 'b'\nmodel = 'openai-codex/m'\n[[account]]\nname = 'c'\nmodel = 'cursor/m'\n"
        ))
        .unwrap();
        for (name, provider) in [("a", "anthropic"), ("b", "openai-codex")] {
            let dir = cfg.account_dir(
                &cfg.accounts
                    .iter()
                    .find(|a| a.name == name)
                    .unwrap()
                    .clone(),
            );
            std::fs::create_dir_all(&dir).unwrap();
            let auth = format!(r#"{{"{provider}": {{"type": "oauth", "access": "SECRET"}}}}"#);
            std::fs::write(dir.join("auth.json"), auth).unwrap();
        }
        let store = Store::open(&cfg.db_path()).unwrap();
        cool_down(&store, "b", "rate_limited", Some(2_000_000_000), 0).unwrap();
        store.add_account_spend("a", (12, 0.5)).unwrap();
        let lines = status(&cfg, &store, 1000).unwrap();
        assert_eq!(
            lines,
            [
                "account a (anthropic/m): ready; today 12 tokens, $0.5000",
                "account b (openai-codex/m): cooling until 2033-05-18T03:33:20Z (rate_limited); today 0 tokens, $0.0000",
                "account c (cursor/m): needs login; today 0 tokens, $0.0000",
            ]
        );
        // Tokens with no cost: under a cost limit, the line says the limit misses them.
        store.add_account_spend("c", (30, 0.0)).unwrap();
        assert!(uncounted(&cfg, &store).unwrap().is_empty());
        let mut cfg = cfg;
        cfg.budget = Some(toml::from_str("daily_cost_usd = 5").unwrap());
        assert_eq!(
            status(&cfg, &store, 1000).unwrap()[2],
            "account c (cursor/m): needs login; today 30 tokens, $0.0000; its provider reports no cost, so daily_cost_usd does not count it"
        );
        assert_eq!(uncounted(&cfg, &store).unwrap(), ["c"]);
        // Out of credit rests until the owner says it is topped up.
        let low = "http error 400: credit balance is too low";
        cool_down(&store, "a", low, Failure::Credit.resets_at(1000), 1000).unwrap();
        assert_eq!(
            status(&cfg, &store, 1000).unwrap()[0],
            format!("account a (anthropic/m): out of credit until you top it up and send /account ready a ({low}); today 12 tokens, $0.5000")
        );
        assert_eq!(
            state(&cfg, &store.cooldowns().unwrap(), &cfg.accounts[0], 1 << 40).0,
            "out of credit"
        );
    }

    #[test]
    fn prepare_links_the_shared_files_and_caps_retries() {
        let root = crate::test_dir("pool-prepare");
        let agent = root.join("agent");
        std::fs::create_dir_all(&agent).unwrap();
        std::fs::write(agent.join("models.json"), "{}").unwrap();
        let cfg: Config = toml::from_str(&format!(
            "rpi = 'r'\nhome = {:?}\nagent_dir = {agent:?}\n[[account]]\nname = 'a'\nmodel = 'p/m'\n",
            root.join("home")
        ))
        .unwrap();
        let dir = prepare(&cfg, &cfg.accounts[0]).unwrap();
        assert_eq!(dir, root.join("home/accounts/a"));
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777,
            0o700
        );
        // No settings.json yet: one is written with the cap, then linked.
        let settings: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("settings.json")).unwrap())
                .unwrap();
        assert_eq!(settings, serde_json::json!({"retry": {"maxRetries": 1}}));
        assert_eq!(
            std::fs::read_link(dir.join("models.json")).unwrap(),
            agent.join("models.json")
        );
        // Idempotent, and a file with comments is left alone.
        prepare(&cfg, &cfg.accounts[0]).unwrap();
        std::fs::write(agent.join("settings.json"), "// mine\n{}").unwrap();
        prepare(&cfg, &cfg.accounts[0]).unwrap();
        assert_eq!(
            std::fs::read_to_string(agent.join("settings.json")).unwrap(),
            "// mine\n{}"
        );
    }
}
