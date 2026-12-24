//! The owner's own mail (DESIGN §4.27): the follow-up of a coffee chat, which the owner reads on
//! the wrap-up screen, signs with a passkey and the daemon then hands to `himalaya`. It is not an
//! action of the agent's: it never passes the approvals gate, a session, a process log or the
//! audit, so the meeting's text stays where §4.27 keeps it.
//!
//! `himalaya` runs as the agent does, with the agent's own mail setup
//! (`~/.config/himalaya/config.toml`, the vault tokens granted to it, `network.allow` for the mail
//! server), so there is one mail account to set up. The message goes in on standard input.

use crate::config::Config;
use crate::meeting::Draft;
use data_encoding::BASE64;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;

/// How long a send may take before its outcome counts as unknown.
const WAIT: Duration = Duration::from_secs(45);
/// The most of himalaya's own words shown for a failure.
const WHY_MAX: usize = 200;

/// What became of a send.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Sent,
    /// himalaya said it failed, in its words.
    Failed(String),
    /// It did not finish in time: the server may have taken the message.
    Unsure,
}

/// Whether `s` is one plain address, `local@domain.tld`: nothing that could add a header or a
/// second recipient.
pub fn address(s: &str) -> bool {
    let plain = |c: char| c.is_ascii_graphic() && !"<>()[]\\,;:\"@".contains(c);
    s.len() <= 200
        && s.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty()
                && local.chars().all(plain)
                && domain.contains('.')
                && domain.split('.').all(|part| {
                    !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                })
        })
}

/// `[mail] from` read as a name and an address: `me@x.org` or `My Name <me@x.org>`.
pub fn sender(from: &str) -> Option<(String, String)> {
    let from = from.trim();
    let (name, addr) = match from.strip_suffix('>').and_then(|f| f.rsplit_once('<')) {
        Some((name, addr)) => (name.trim().trim_matches('"'), addr.trim()),
        None => ("", from),
    };
    (address(addr) && !name.contains(char::is_control)).then(|| (name.into(), addr.into()))
}

/// Why `d` cannot be sent as it stands, for the owner.
pub fn check(cfg: &Config, d: &Draft) -> Result<(), &'static str> {
    if cfg.mail.is_none() {
        return Err("mail is not set up: [mail] from in zephyr.toml (docs/web-app.md)");
    }
    if !address(&d.to) {
        return Err("write one email address in To");
    }
    if d.subject.trim().is_empty() || d.body.trim().is_empty() {
        return Err("the subject or the text is empty");
    }
    Ok(())
}

/// A header's words (RFC 2047): as they are when plain ASCII, else UTF-8 in base64, folded so
/// that no encoded word is over 75 characters and none splits a character.
fn words(text: &str) -> String {
    if text.chars().all(|c| c == ' ' || c.is_ascii_graphic()) && !text.contains("=?") {
        return text.into();
    }
    let mut parts = vec![String::new()];
    for c in text.chars().filter(|c| !c.is_control()) {
        if parts.last().is_some_and(|p| p.len() + c.len_utf8() > 45) {
            parts.push(String::new());
        }
        parts.last_mut().expect("never empty").push(c);
    }
    let encoded: Vec<String> = (parts.iter())
        .map(|p| format!("=?UTF-8?B?{}?=", BASE64.encode(p.as_bytes())))
        .collect();
    encoded.join("\r\n ")
}

/// The whole message (RFC 5322): UTF-8 text in base64, so any language and any line length goes
/// through any server.
pub fn message(from: &(String, String), d: &Draft, date: &str, id: &str) -> String {
    let (name, addr) = from;
    let domain = addr.rsplit('@').next().unwrap_or_default();
    let from = match (name.is_empty(), name.is_ascii()) {
        (true, _) => addr.clone(),
        (_, true) => {
            let name = name.replace(['\\', '"'], "");
            format!("\"{name}\" <{addr}>")
        }
        _ => format!("{} <{addr}>", words(name)),
    };
    let body = d.body.replace("\r\n", "\n").replace('\n', "\r\n");
    let body = BASE64.encode(body.as_bytes());
    let lines: Vec<&str> = (body.as_bytes().chunks(76))
        .map(|c| std::str::from_utf8(c).expect("base64 is ASCII"))
        .collect();
    format!(
        "From: {from}\r\nTo: {}\r\nSubject: {}\r\nDate: {date}\r\nMessage-ID: <{id}@{domain}>\r\n\
         MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\
         Content-Transfer-Encoding: base64\r\n\r\n{}\r\n",
        d.to,
        words(&d.subject),
        lines.join("\r\n")
    )
}

/// Sends `d` with himalaya, once. The caller has the owner's signature for exactly this draft.
pub async fn send(cfg: &Config, d: &Draft) -> Outcome {
    let failed = |why: &str| Outcome::Failed(why.into());
    if let Err(why) = check(cfg, d) {
        return failed(why);
    }
    let Some(from) = cfg.mail.as_ref().and_then(|m| sender(&m.from)) else {
        return failed("[mail] from is not an address");
    };
    let date = jiff::fmt::rfc2822::to_string(
        &jiff::Zoned::now()
            .with_time_zone(crate::scheduler::zone(cfg).unwrap_or(jiff::tz::TimeZone::UTC)),
    )
    .unwrap_or_default();
    let id = data_encoding::HEXLOWER.encode(&crate::web::random::<16>());
    let text = message(&from, d, &date, &id);
    let env = match crate::vault::program_env(cfg, "himalaya") {
        Ok(env) => env,
        Err(why) => return failed(&why),
    };
    let mut cmd = std::process::Command::new(&cfg.mail_program);
    crate::agent::cmd(&mut cmd);
    // No copy in a Sent folder: a copy that fails would make a mail that went look like one that
    // did not. The meeting keeps what was sent.
    cmd.args(["message", "send", "--no-save"])
        .envs(env)
        .env("HOME", &cfg.home)
        .env_remove("RUST_LOG")
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = match tokio::process::Command::from(cmd)
        .kill_on_drop(true)
        .spawn()
    {
        Ok(child) => child,
        Err(e) => return failed(&format!("himalaya did not start: {e}")),
    };
    let mut stdin = child.stdin.take().expect("piped");
    let run = async {
        // Refused before it read everything: its exit and its words say why.
        let _ = stdin.write_all(text.as_bytes()).await;
        drop(stdin);
        child.wait_with_output().await
    };
    match tokio::time::timeout(WAIT, run).await {
        Err(_) => Outcome::Unsure,
        Ok(Err(_)) => Outcome::Unsure,
        Ok(Ok(out)) if out.status.success() => Outcome::Sent,
        Ok(Ok(out)) => Outcome::Failed(why(&String::from_utf8_lossy(&out.stderr))),
    }
}

/// himalaya's first line of what went wrong, short and printable.
fn why(stderr: &str) -> String {
    let line = (stderr.lines().map(str::trim))
        .find(|l| !l.is_empty())
        .unwrap_or("no reason given");
    let line: String = (line.trim_start_matches("Error: ").chars())
        .filter(|c| !c.is_control())
        .take(WHY_MAX)
        .collect();
    format!("himalaya: {line}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(to: &str, subject: &str, body: &str) -> Draft {
        Draft {
            to: to.into(),
            subject: subject.into(),
            body: body.into(),
        }
    }

    #[test]
    fn only_one_plain_address_is_a_recipient() {
        for ok in [
            "a@x.org",
            "first.last+tag@mail.example.co.uk",
            "o'neil@x-y.io",
        ] {
            assert!(address(ok), "{ok}");
        }
        for bad in [
            "",
            "a",
            "@x.org",
            "a@x",
            "a@.org",
            "a@x.org, b@y.org",
            "a@x.org b@y.org",
            "A <a@x.org>",
            "a@x.org\nBcc: b@y.org",
            "a@b@x.org",
            "a@x.org;b@y.org",
            "김@x.org",
        ] {
            assert!(!address(bad), "{bad:?}");
        }
        assert_eq!(sender("me@x.org"), Some(("".into(), "me@x.org".into())));
        assert_eq!(
            sender("SB Yoon <me@x.org>"),
            Some(("SB Yoon".into(), "me@x.org".into()))
        );
        assert_eq!(sender("SB Yoon"), None);
        assert_eq!(sender("a\nBcc: x <me@x.org>"), None);
    }

    #[test]
    fn a_message_is_one_text_part_with_every_header_on_its_own_line() {
        let from = ("SB \"Y\"".to_string(), "me@x.org".to_string());
        let d = draft("a@y.org", "Thank you", "Hi,\nline two\r\nbye");
        let m = message(&from, &d, "Thu, 24 Dec 2026 10:00:00 -0700", "id1");
        let (head, body) = m.split_once("\r\n\r\n").unwrap();
        assert_eq!(
            head.split("\r\n").collect::<Vec<_>>(),
            [
                "From: \"SB Y\" <me@x.org>",
                "To: a@y.org",
                "Subject: Thank you",
                "Date: Thu, 24 Dec 2026 10:00:00 -0700",
                "Message-ID: <id1@x.org>",
                "MIME-Version: 1.0",
                "Content-Type: text/plain; charset=utf-8",
                "Content-Transfer-Encoding: base64",
            ]
        );
        let body = BASE64.decode(body.replace("\r\n", "").as_bytes()).unwrap();
        assert_eq!(body, b"Hi,\r\nline two\r\nbye");
    }

    #[test]
    fn korean_headers_are_encoded_words_that_fit_and_hold_whole_characters() {
        let subject = "민수님, 오늘 시간 내 주셔서 정말 감사했습니다. 다음 주에 다시 연락드릴게요";
        let coded = words(subject);
        let mut back = Vec::new();
        for word in coded.split("\r\n ") {
            assert!(word.len() <= 75, "{word}");
            let b64 = word
                .strip_prefix("=?UTF-8?B?")
                .and_then(|w| w.strip_suffix("?="))
                .unwrap();
            let part = BASE64.decode(b64.as_bytes()).unwrap();
            assert!(std::str::from_utf8(&part).is_ok(), "a character was split");
            back.extend(part);
        }
        assert_eq!(String::from_utf8(back).unwrap(), subject);
        assert_eq!(words("plain"), "plain");
        assert!(words("a\r\nBcc: b@y.org").starts_with("=?UTF-8?B?"));
        assert!(!words("a\r\nBcc: b@y.org").contains("Bcc"));
    }

    #[test]
    fn a_failure_is_one_short_line() {
        assert_eq!(
            why("\nError: SASL PLAIN failed: 535\n\nSuggestions:\n - x"),
            "himalaya: SASL PLAIN failed: 535"
        );
        assert_eq!(why(""), "himalaya: no reason given");
        assert!(why(&"x".repeat(900)).len() < 230);
    }
}
