//! The meeting helper, M0 (DESIGN §4.27): cue cards, story cards and coding practice beside a
//! video call, the owner's own notes, and a three-step wrap-up. No audio and no model: every
//! line it shows is the owner's own text or a built-in practice problem's.
//!
//! The rules live here, on the server, whatever the app shows:
//! - `assist` (the nudge → hint → answer ladder) only in practice, off by default; a meeting
//!   switched to real loses it, and no rung is given while it is off;
//! - `accom` (the proctor-approved accommodation aids) only in real mode, off by default; a
//!   meeting switched to practice loses it. It never gives a hint;
//! - `play` and `kind` are fixed once the meeting starts, so real cannot be made practice
//!   mid-meeting; the ladder answers only while live, and the end turns both switches off;
//! - meeting text stays in the meeting tables: nothing here writes the inbox, a session, the
//!   audit or a log line with it (a storage error is logged without it).
//!
//! `handle` is the one entry, answered on the router's loop with its `Store`.

use crate::store::Store;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// The JSON-RPC methods, all open to the web app (`attach::WEB_METHODS`).
pub const METHODS: &[&str] = &[
    "zephyr.meeting_list",
    "zephyr.meeting_get",
    "zephyr.meeting_save",
    "zephyr.meeting_problems",
    "zephyr.meeting_start",
    "zephyr.meeting_set",
    "zephyr.meeting_note",
    "zephyr.meeting_note_rm",
    "zephyr.meeting_ladder",
    "zephyr.meeting_end",
    "zephyr.meeting_wrap",
    "zephyr.meeting_delete",
];

/// Bad params and rule refusals.
pub const BAD: i64 = -32602;
/// No such meeting or note, or the store failed.
pub const MISSING: i64 = -32000;
/// A refusal: a JSON-RPC error code and a short English reason (the app shows its own words).
pub type Refusal = (i64, String);

pub const TITLE_MAX: usize = 80;
pub const PERSON_MAX: usize = 80;
pub const PURPOSE_MAX: usize = 200;
pub const CARD_MAX: usize = 200;
pub const CARDS_MAX: usize = 20;
/// Interview story cards.
pub const STORIES_MAX: usize = 8;
pub const NOTE_MAX: usize = 500;
pub const NOTES_MAX: usize = 300;
pub const MINUTES: std::ops::RangeInclusive<i64> = 5..=240;
/// `meeting_list` gives at most this many, newest first.
pub const LIST_MAX: i64 = 50;
/// A meeting goes this long after it was last active: its end, else its start, else when it
/// was made (`retention::sweep`).
pub const KEEP_SECS: i64 = 90 * 86_400;
/// A meeting live and started this recently is never swept.
pub const LIVE_GRACE_SECS: i64 = 86_400;
const SUMMARY_MAX: usize = 50;
/// A summary line: a note and its `N분 · ` prefix.
const LINE_MAX: usize = NOTE_MAX + 60;
const ACTION_MAX: usize = NOTE_MAX;
const ACTIONS_MAX: usize = 20;
const DUE_MAX: usize = 40;
const SUBJECT_MAX: usize = 200;
/// Room for the thank-you template and 20 actions at their limit.
const BODY_MAX: usize = 16_000;

#[derive(Debug, Clone, PartialEq)]
pub struct Meeting {
    /// 0 until stored.
    pub id: i64,
    pub title: String,
    /// `chat` | `interview` | `coding`.
    pub kind: String,
    /// `practice` | `real`; `None` for chat.
    pub play: Option<String>,
    pub person: String,
    /// `ko` | `en` | `mix`.
    pub lang: String,
    pub purpose: String,
    /// `prep` | `live` | `wrap`.
    pub phase: String,
    pub minutes: i64,
    pub created: i64,
    pub started: Option<i64>,
    pub ended: Option<i64>,
    pub assist: bool,
    pub accom: bool,
    pub cur: i64,
    /// A built-in problem's id, coding only.
    pub problem: Option<String>,
    pub cards: Vec<Card>,
    /// Oldest first.
    pub notes: Vec<Note>,
    pub reqs_done: Vec<i64>,
    pub rungs: i64,
    pub wrap: Option<Wrap>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Card {
    /// 0 until stored.
    pub id: i64,
    pub text: String,
    /// `me` | `ai`.
    pub who: String,
    pub done: bool,
    /// A bold keyword inside `text`, or "".
    pub kw: String,
    /// A promise (약속): the wrap-up lists it as an action.
    pub todo: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Note {
    pub id: i64,
    pub at: i64,
    /// "" is a one-tap mark.
    pub text: String,
    /// The index of the card on screen when it was taken, if there were cards.
    pub card: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Wrap {
    pub summary: Vec<String>,
    pub actions: Vec<Action>,
    pub draft: Draft,
    pub step: i64,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Action {
    pub text: String,
    pub due: String,
    pub on: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Draft {
    pub to: String,
    pub subject: String,
    pub body: String,
}

/// A built-in practice problem: original Korean text, its requirements and a three-rung
/// ladder `(pre, kw, post)`, with the answer's code on the third.
pub struct Problem {
    pub id: &'static str,
    pub title: &'static str,
    pub level: &'static str,
    pub minutes: i64,
    pub text: &'static str,
    pub reqs: &'static [&'static str],
    pub ladder: [(&'static str, &'static str, &'static str); 3],
    pub code: &'static str,
}

pub const PROBLEMS: &[Problem] = &[
    Problem {
        id: "pair",
        title: "합이 맞는 두 자리",
        level: "쉬움",
        minutes: 30,
        text: "정수 목록 nums와 목표값 goal이 있어요. 두 값을 더해 goal이 되는 자리(인덱스) 두 개를 \
               작은 것부터 돌려주세요. 그런 짝은 딱 하나 있고, 한 자리를 두 번 쓸 수는 없어요.",
        reqs: &[
            "정수 목록 nums와 목표값 goal을 받는다",
            "더해서 goal이 되는 두 자리를 돌려준다",
            "작은 자리부터 돌려준다",
            "짝은 딱 하나 있다",
            "한 자리를 두 번 쓰지 않는다",
        ],
        ladder: [
            ("숫자 네 개짜리 예시를 ", "손으로", " 맞춰 보기"),
            ("지나온 값을 ", "값 → 자리 사전", "에 적어 두면 한 바퀴로 끝나요"),
            ("", "답 코드", " · 한 바퀴, O(n)"),
        ],
        code: "def pair(nums, goal):\n    seen = {}\n    for i, x in enumerate(nums):\n        \
               if goal - x in seen:\n            return [seen[goal - x], i]\n        seen[x] = i\n",
    },
    Problem {
        id: "brackets",
        title: "괄호 짝 맞추기",
        level: "쉬움",
        minutes: 30,
        text: "문자열 s에는 ( ) [ ] { } 여섯 글자만 있어요. 여는 괄호마다 같은 종류의 닫는 괄호가 \
               알맞은 순서로 나오면 true, 아니면 false를 돌려주세요. 빈 문자열은 true예요.",
        reqs: &[
            "괄호 여섯 글자로 된 문자열 s를 받는다",
            "같은 종류끼리 짝이 맞아야 한다",
            "나중에 연 괄호가 먼저 닫혀야 한다",
            "빈 문자열은 true다",
        ],
        ladder: [
            ("", "([)]", "가 왜 틀렸는지 말로 설명해 보기"),
            ("마지막에 연 괄호부터 닫히니 ", "스택", "에 쌓아 두기"),
            ("", "답 코드", " · 스택 하나, O(n)"),
        ],
        code: "def balanced(s):\n    match = {')': '(', ']': '[', '}': '{'}\n    stack = []\n    \
               for c in s:\n        if c in match:\n            if not stack or stack.pop() != match[c]:\n                \
               return False\n        else:\n            stack.append(c)\n    return not stack\n",
    },
    Problem {
        id: "window",
        title: "겹치는 글자 없는 가장 긴 구간",
        level: "보통",
        minutes: 45,
        text: "문자열 s가 주어져요. 같은 글자가 두 번 들어가지 않는 연속 구간 가운데 가장 긴 것의 \
               길이를 돌려주세요. s는 최대 10만 글자예요.",
        reqs: &[
            "문자열 s를 받는다",
            "구간은 이어져 있어야 한다",
            "구간 안에 같은 글자가 두 번 없어야 한다",
            "가장 긴 구간의 길이를 돌려준다",
            "s는 최대 10만 글자다",
        ],
        ladder: [
            ("\"abcabcbb\"에서 ", "구간을 직접", " 늘리고 줄여 보기"),
            ("왼쪽·오른쪽 ", "두 포인터", "와 글자마다 마지막 자리를 같이 쓰기"),
            ("", "답 코드", " · 슬라이딩 윈도, O(n)"),
        ],
        code: "def longest(s):\n    last = {}\n    left = best = 0\n    for right, c in enumerate(s):\n        \
               if last.get(c, -1) >= left:\n            left = last[c] + 1\n        last[c] = right\n        \
               best = max(best, right - left + 1)\n    return best\n",
    },
    Problem {
        id: "rooms",
        title: "회의실 몇 개",
        level: "보통",
        minutes: 45,
        text: "회의 목록이 [시작, 끝] 쌍으로 주어져요. 모든 회의를 겹치지 않게 열려면 회의실이 \
               최소 몇 개 필요한지 돌려주세요. 한 회의가 끝나는 시각에 다른 회의가 시작하면 같은 \
               방을 써도 돼요.",
        reqs: &[
            "[시작, 끝] 쌍의 목록을 받는다",
            "시간이 겹치는 회의는 다른 방을 쓴다",
            "끝나는 시각에 시작하는 회의는 같은 방을 써도 된다",
            "필요한 회의실의 최소 개수를 돌려준다",
        ],
        ladder: [
            ("회의 세 개를 ", "시간 줄 위에", " 그려 보기"),
            ("시작 순으로 보며 가장 먼저 끝나는 방을 ", "최소 힙", "으로 꺼내기"),
            ("", "답 코드", " · 정렬과 힙, O(n log n)"),
        ],
        code: "import heapq\n\ndef rooms(meetings):\n    ends = []\n    for start, end in sorted(meetings):\n        \
               if ends and ends[0] <= start:\n            heapq.heapreplace(ends, end)\n        else:\n            \
               heapq.heappush(ends, end)\n    return len(ends)\n",
    },
];

pub fn problem(id: &str) -> Option<&'static Problem> {
    PROBLEMS.iter().find(|p| p.id == id)
}

/// One rung of the ladder, as `meeting_ladder` answers it.
#[derive(Debug, Clone, PartialEq)]
pub struct Rung {
    pub rung: i64,
    pub pre: String,
    pub kw: String,
    pub post: String,
    pub code: String,
}

const RUNG_LABELS: [&str; 3] = ["살짝", "힌트", "답"];

impl Rung {
    fn json(&self) -> Value {
        json!({
            "rung": self.rung,
            "label": RUNG_LABELS[(self.rung - 1) as usize],
            "pre": self.pre, "kw": self.kw, "post": self.post, "code": self.code,
        })
    }
}

/// A coding problem's rung `n` (1..=3).
pub fn problem_rung(p: &Problem, n: i64) -> Rung {
    let (pre, kw, post) = p.ladder[(n - 1) as usize];
    Rung {
        rung: n,
        pre: pre.into(),
        kw: kw.into(),
        post: post.into(),
        code: if n == 3 { p.code.into() } else { String::new() },
    }
}

/// `text` split around its first `kw`: `(before, kw, after)`; all of it after when `kw` is
/// empty or not in it.
fn around(text: &str, kw: &str) -> (String, String, String) {
    match text.find(kw).filter(|_| !kw.is_empty()) {
        Some(at) => (text[..at].into(), kw.into(), text[at + kw.len()..].into()),
        None => (String::new(), String::new(), text.into()),
    }
}

/// The first clause of a card: up to its first comma.
fn first_clause(text: &str) -> &str {
    text.split([',', '，']).next().unwrap_or(text).trim()
}

/// An interview rung from the owner's story card: 1 a structure nudge, 2 the card's keyword
/// (or its first clause), 3 the whole card as an example answer.
pub fn story_rung(card: &Card, n: i64) -> Rung {
    let (pre, kw, post) = match n {
        1 => (
            String::new(),
            "결과부터".into(),
            " 한 문장으로 시작하기".into(),
        ),
        2 => {
            let clause = first_clause(&card.text);
            if card.kw.is_empty() || !clause.contains(card.kw.as_str()) {
                let kw = if card.kw.is_empty() { clause } else { &card.kw };
                (String::new(), kw.to_string(), String::new())
            } else {
                around(clause, &card.kw)
            }
        }
        _ => {
            let (before, kw, after) = around(&card.text, &card.kw);
            (format!("예시 답: {before}"), kw, after)
        }
    };
    Rung {
        rung: n,
        pre,
        kw,
        post,
        code: String::new(),
    }
}

/// What `meeting_end` fills the wrap-up with, without a model: the owner's notes, the actions
/// their cards and notes name, and for a chat a Korean thank-you draft.
pub fn prefill(m: &Meeting) -> Wrap {
    let base = m.started.unwrap_or(m.created);
    // Minutes are the floor of the seconds since the start, as the app's timer shows them. A
    // mark says which card was on screen, so it keeps its context.
    let summary = (m.notes.iter())
        .map(|n| {
            let min = ((n.at - base) / 60).max(0);
            let text = n.text.trim();
            if !text.is_empty() {
                return format!("{min}분 · {text}");
            }
            let card = (n.card)
                .and_then(|i| usize::try_from(i).ok())
                .and_then(|i| m.cards.get(i));
            match card {
                Some(c) => format!("{min}분 · ★ 표시 · {}", c.text),
                None => format!("{min}분 · ★ 표시"),
            }
        })
        .take(SUMMARY_MAX)
        .collect();
    let mut actions: Vec<Action> = vec![];
    let mut add = |text: &str| {
        let text = one_line(text);
        let text = text.as_str();
        if !text.is_empty() && !actions.iter().any(|a| a.text == text) {
            actions.push(Action {
                text: text.into(),
                due: String::new(),
                on: true,
            });
        }
    };
    for c in m.cards.iter().filter(|c| c.todo) {
        add(&c.text);
    }
    for n in &m.notes {
        let t = n.text.trim();
        let rest = ["할 일", "TODO", "todo", "→"]
            .iter()
            .find_map(|p| t.strip_prefix(p));
        if let Some(rest) = rest {
            add(rest.trim_start_matches([':', ' ', '-']));
        }
    }
    actions.truncate(ACTIONS_MAX);
    let draft = if m.kind == "chat" {
        let person = m.person.trim();
        let (hello, subject) = match person {
            "" => ("안녕하세요.".to_string(), "오늘 감사했습니다".to_string()),
            p => (
                format!("{p}님, 안녕하세요."),
                format!("{p}님, 오늘 감사했습니다"),
            ),
        };
        let mut body = format!("{hello}\n\n오늘 시간 내 주셔서 감사했습니다.\n");
        if !actions.is_empty() {
            body.push_str("\n이야기 나눈 대로 아래 일을 챙기겠습니다.\n");
            for a in &actions {
                body.push_str(&format!("- {}\n", a.text));
            }
        }
        body.push_str("\n다시 한번 감사드립니다.\n");
        Draft {
            to: String::new(),
            subject,
            body,
        }
    } else {
        Draft::default()
    };
    Wrap {
        summary,
        actions,
        draft,
        step: 1,
    }
}

/// Keeps the rules true after a change of kind or play: chat has no play and no aids, the
/// others default to practice; real loses `assist`, practice loses `accom`; only coding has a
/// problem.
pub fn normalize(m: &mut Meeting) {
    if m.kind == "chat" {
        m.play = None;
    } else if m.play.is_none() {
        m.play = Some("practice".into());
    }
    if m.play.as_deref() != Some("practice") {
        m.assist = false;
    }
    if m.play.as_deref() != Some("real") {
        m.accom = false;
    }
    if m.kind != "coding" && m.problem.is_some() {
        m.problem = None;
        m.reqs_done.clear();
    }
    let last = (m.cards.len() as i64 - 1).max(0);
    m.cur = m.cur.clamp(0, last);
}

impl Meeting {
    fn new(kind: &str, now: i64) -> Self {
        Self {
            id: 0,
            title: String::new(),
            kind: kind.into(),
            play: None,
            person: String::new(),
            lang: "ko".into(),
            purpose: String::new(),
            phase: "prep".into(),
            minutes: if kind == "chat" { 30 } else { 45 },
            created: now,
            started: None,
            ended: None,
            assist: false,
            accom: false,
            cur: 0,
            problem: None,
            cards: vec![],
            notes: vec![],
            reqs_done: vec![],
            rungs: 0,
            wrap: None,
        }
    }

    /// The `Meeting` object of the methods.
    pub fn json(&self) -> Value {
        // Rule 5: a real coding meeting without accom is timer only, so its problem goes out
        // without the text and the requirements.
        let timer_only = self.play.as_deref() == Some("real") && !self.accom;
        let problem = self.problem.as_deref().and_then(problem).map(|p| {
            // n_reqs always goes out, so the wrap can count checks against it.
            let mut v = json!({"id": p.id, "title": p.title, "level": p.level,
                               "minutes": p.minutes, "n_reqs": p.reqs.len()});
            if !timer_only {
                v["text"] = json!(p.text);
                v["reqs"] = json!(p.reqs);
            }
            v
        });
        let cards: Vec<Value> = (self.cards.iter())
            .map(|c| {
                json!({"id": c.id, "text": c.text, "who": c.who, "done": c.done, "kw": c.kw,
                       "todo": c.todo})
            })
            .collect();
        let notes: Vec<Value> = (self.notes.iter())
            .map(|n| json!({"id": n.id, "at": n.at, "text": n.text, "card": n.card}))
            .collect();
        json!({
            "id": self.id, "title": self.title, "kind": self.kind, "play": self.play,
            "person": self.person, "lang": self.lang, "purpose": self.purpose,
            "phase": self.phase, "minutes": self.minutes, "created": self.created,
            "started": self.started, "ended": self.ended, "assist": self.assist,
            "accom": self.accom, "cur": self.cur, "problem": problem, "cards": cards,
            "notes": notes, "reqs_done": self.reqs_done, "rungs": self.rungs, "wrap": self.wrap,
        })
    }

    /// The row `meeting_list` gives.
    pub fn brief(&self) -> Value {
        json!({
            "id": self.id, "title": self.title, "kind": self.kind, "play": self.play,
            "phase": self.phase, "person": self.person, "created": self.created,
            "started": self.started, "ended": self.ended,
        })
    }

    fn practice(&self) -> bool {
        self.kind != "chat" && self.play.as_deref() == Some("practice")
    }
}

fn bad(why: impl Into<String>) -> Refusal {
    (BAD, why.into())
}

fn gone(what: &str) -> Refusal {
    (MISSING, format!("no such {what}"))
}

/// A storage error, logged without any meeting text (rusqlite's errors carry none).
fn db(e: rusqlite::Error) -> Refusal {
    eprintln!("zephyr: meeting storage failed: {e}");
    (MISSING, "storage failed".into())
}

fn id_of(p: &Value, key: &str) -> Result<i64, Refusal> {
    p[key]
        .as_i64()
        .ok_or_else(|| bad(format!("{key} is required")))
}

/// `s` on one line: each run of control characters (CR, LF, tab, ...) and the spaces around
/// it becomes one space, and the ends are trimmed.
pub fn one_line(s: &str) -> String {
    (s.split(char::is_control).map(str::trim))
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// An optional one-line string of at most `max` characters (`one_line`); `null` or absent is
/// `None`.
fn text(p: &Value, key: &str, max: usize) -> Result<Option<String>, Refusal> {
    Ok(multiline(p, key, max)?.map(|s| one_line(&s)))
}

/// An optional string of at most `max` characters that keeps its line breaks, trimmed.
fn multiline(p: &Value, key: &str, max: usize) -> Result<Option<String>, Refusal> {
    match &p[key] {
        Value::Null => Ok(None),
        Value::String(s) if s.trim().chars().count() > max => {
            Err(bad(format!("{key} is over {max} characters")))
        }
        Value::String(s) => Ok(Some(s.trim().to_string())),
        _ => Err(bad(format!("{key} must be a string"))),
    }
}

fn flag(p: &Value, key: &str) -> Result<Option<bool>, Refusal> {
    match &p[key] {
        Value::Null => Ok(None),
        Value::Bool(b) => Ok(Some(*b)),
        _ => Err(bad(format!("{key} must be true or false"))),
    }
}

fn one_of(value: Option<String>, key: &str, allowed: &[&str]) -> Result<Option<String>, Refusal> {
    match value {
        Some(v) if !allowed.contains(&v.as_str()) => {
            Err(bad(format!("{key} must be one of {}", allowed.join(", "))))
        }
        v => Ok(v),
    }
}

fn load(store: &Store, id: i64) -> Result<Meeting, Refusal> {
    store
        .meeting(id)
        .map_err(db)?
        .ok_or_else(|| gone("meeting"))
}

fn save(store: &Store, mut m: Meeting) -> Result<Value, Refusal> {
    store.save_meeting(&mut m).map_err(db)?;
    Ok(m.json())
}

/// Answers one method. Meeting text never leaves this module but in the answer.
pub fn handle(store: &Store, method: &str, params: &Value) -> Result<Value, Refusal> {
    handle_at(store, method, params, crate::now())
}

pub fn handle_at(store: &Store, method: &str, p: &Value, now: i64) -> Result<Value, Refusal> {
    match method {
        "zephyr.meeting_list" => {
            let list = store.meetings(LIST_MAX).map_err(db)?;
            let counts = store.meeting_card_counts().map_err(db)?;
            let rows: Vec<Value> = (list.iter())
                .map(|m| {
                    let mut row = m.brief();
                    row["n_cards"] = json!(counts.get(&m.id).copied().unwrap_or(0));
                    row
                })
                .collect();
            Ok(json!({"meetings": rows}))
        }
        "zephyr.meeting_problems" => {
            let list: Vec<Value> = (PROBLEMS.iter())
                .map(|p| {
                    json!({"id": p.id, "title": p.title, "level": p.level,
                           "minutes": p.minutes, "text": p.text, "reqs": p.reqs})
                })
                .collect();
            Ok(json!({"problems": list}))
        }
        "zephyr.meeting_get" => Ok(load(store, id_of(p, "id")?)?.json()),
        "zephyr.meeting_save" => meeting_save(store, p, now),
        "zephyr.meeting_start" => {
            let mut m = load(store, id_of(p, "id")?)?;
            match m.phase.as_str() {
                "live" => return Ok(m.json()),
                "wrap" => return Err(bad("the meeting has ended")),
                _ => {}
            }
            m.phase = "live".into();
            m.started = Some(now);
            save(store, m)
        }
        "zephyr.meeting_set" => meeting_set(store, p),
        "zephyr.meeting_note" => {
            let m = load(store, id_of(p, "id")?)?;
            if m.phase == "prep" {
                return Err(bad("notes start once the meeting is live"));
            }
            let text = multiline(p, "text", NOTE_MAX)?.unwrap_or_default();
            if m.notes.len() >= NOTES_MAX {
                return Err(bad(format!("at most {NOTES_MAX} notes")));
            }
            // The card on screen: the one the app names, else `cur`, while live and with cards.
            let card = match &p["card"] {
                _ if m.phase != "live" || m.cards.is_empty() => None,
                Value::Null => Some(m.cur),
                v => match v.as_i64() {
                    Some(i) if (0..m.cards.len() as i64).contains(&i) => Some(i),
                    _ => return Err(bad("card is past the cards")),
                },
            };
            let id = store.add_meeting_note(m.id, now, &text, card).map_err(db)?;
            Ok(json!({"note": {"id": id, "at": now, "text": text, "card": card}}))
        }
        "zephyr.meeting_note_rm" => {
            let m = load(store, id_of(p, "id")?)?;
            let note = id_of(p, "note_id")?;
            match store.remove_meeting_note(m.id, note).map_err(db)? {
                true => Ok(json!({})),
                false => Err(gone("note")),
            }
        }
        "zephyr.meeting_ladder" => meeting_ladder(store, p),
        "zephyr.meeting_end" => {
            let mut m = load(store, id_of(p, "id")?)?;
            if m.phase == "wrap" {
                return Ok(m.json());
            }
            m.phase = "wrap".into();
            m.ended = Some(now);
            m.assist = false;
            m.accom = false;
            m.wrap = Some(prefill(&m));
            save(store, m)
        }
        "zephyr.meeting_wrap" => meeting_wrap(store, p),
        "zephyr.meeting_delete" => match store.remove_meeting(id_of(p, "id")?).map_err(db)? {
            true => Ok(json!({})),
            false => Err(gone("meeting")),
        },
        _ => Err((-32601, "method not found".into())),
    }
}

fn meeting_save(store: &Store, p: &Value, now: i64) -> Result<Value, Refusal> {
    let kind = one_of(
        text(p, "kind", 20)?,
        "kind",
        &["chat", "interview", "coding"],
    )?;
    let play = one_of(text(p, "play", 20)?, "play", &["practice", "real"])?;
    let lang = one_of(text(p, "lang", 10)?, "lang", &["ko", "en", "mix"])?;
    let title = text(p, "title", TITLE_MAX)?;
    let person = text(p, "person", PERSON_MAX)?;
    let purpose = text(p, "purpose", PURPOSE_MAX)?;
    let minutes = match &p["minutes"] {
        Value::Null => None,
        v => match v.as_i64().filter(|n| MINUTES.contains(n)) {
            Some(n) => Some(n),
            None => return Err(bad("minutes must be 5 to 240")),
        },
    };
    let problem_id = text(p, "problem_id", 40)?;
    if problem_id
        .as_deref()
        .is_some_and(|id| problem(id).is_none())
    {
        return Err(bad("no such problem"));
    }
    let mut m = match p["id"] {
        Value::Null => {
            let Some(kind) = kind.as_deref() else {
                return Err(bad("kind is required"));
            };
            if title.as_deref().is_none_or(str::is_empty) {
                return Err(bad("title is required"));
            }
            Meeting::new(kind, now)
        }
        ref v => {
            let id = v.as_i64().ok_or_else(|| bad("id must be a number"))?;
            let mut m = load(store, id)?;
            if let Some(kind) = &kind {
                if *kind != m.kind && m.phase != "prep" {
                    return Err(bad("kind is fixed once the meeting started"));
                }
                if *kind != m.kind {
                    m.kind = kind.clone();
                    m.play = None;
                }
            }
            m
        }
    };
    if let Some(title) = title {
        if title.is_empty() {
            return Err(bad("title is required"));
        }
        m.title = title;
    }
    if play.is_some() && m.kind != "chat" {
        if play != m.play && m.phase != "prep" {
            return Err(bad("play is fixed after start"));
        }
        m.play = play;
    }
    if let Some(lang) = lang {
        m.lang = lang;
    }
    if let Some(person) = person {
        m.person = person;
    }
    if let Some(purpose) = purpose {
        m.purpose = purpose;
    }
    if let Some(id) = problem_id {
        if m.kind != "coding" {
            return Err(bad("only a coding meeting has a problem"));
        }
        if m.problem.as_deref() != Some(id.as_str()) {
            m.problem = Some(id.clone());
            m.reqs_done.clear();
            m.rungs = 0;
            if minutes.is_none() && m.phase == "prep" {
                m.minutes = problem(&id).map_or(m.minutes, |p| p.minutes);
            }
        }
    }
    if let Some(n) = minutes {
        m.minutes = n;
    }
    if !p["cards"].is_null() {
        apply_cards(&mut m, &p["cards"])?;
    }
    let max = if m.kind == "interview" {
        STORIES_MAX
    } else {
        CARDS_MAX
    };
    if m.cards.len() > max {
        return Err(bad(format!("at most {max} cards")));
    }
    normalize(&mut m);
    save(store, m)
}

/// Replaces the cards with `given`: a card with an `id` is that card edited (its `done`
/// kept), one without is new. While live, every card must stay; after, none may change.
fn apply_cards(m: &mut Meeting, given: &Value) -> Result<(), Refusal> {
    if m.phase == "wrap" {
        return Err(bad("cards cannot change after the meeting ended"));
    }
    let Some(given) = given.as_array() else {
        return Err(bad("cards must be a list"));
    };
    if given.len() > CARDS_MAX {
        return Err(bad(format!("at most {CARDS_MAX} cards")));
    }
    let mut cards = vec![];
    for c in given {
        let body = text(c, "text", CARD_MAX)?.unwrap_or_default();
        if body.is_empty() {
            return Err(bad("a card needs text"));
        }
        let who = one_of(text_field(c, "who")?, "who", &["me", "ai"])?;
        let kw = text(c, "kw", CARD_MAX)?.unwrap_or_default();
        if !body.contains(kw.as_str()) {
            return Err(bad("kw must be part of the card's text"));
        }
        let todo = flag(c, "todo")?;
        let (id, done, was) = match &c["id"] {
            Value::Null => (0, false, false),
            v => {
                let id = v
                    .as_i64()
                    .ok_or_else(|| bad("a card's id must be a number"))?;
                let old = (m.cards.iter().find(|o| o.id == id)).ok_or_else(|| gone("card"))?;
                if cards.iter().any(|c: &Card| c.id == id) {
                    return Err(bad("a card is listed twice"));
                }
                (id, old.done, old.todo)
            }
        };
        cards.push(Card {
            id,
            text: body,
            who: who.unwrap_or_else(|| "me".into()),
            done,
            kw,
            todo: todo.unwrap_or(was),
        });
    }
    if m.phase == "live" && !(m.cards.iter()).all(|o| cards.iter().any(|c| c.id == o.id)) {
        return Err(bad("cards cannot be removed while live"));
    }
    m.cards = cards;
    Ok(())
}

fn text_field(c: &Value, key: &str) -> Result<Option<String>, Refusal> {
    text(c, key, 20)
}

fn meeting_set(store: &Store, p: &Value) -> Result<Value, Refusal> {
    let mut m = load(store, id_of(p, "id")?)?;
    if m.phase == "wrap" {
        return Err(bad("the meeting has ended"));
    }
    if let Some(play) = one_of(text(p, "play", 20)?, "play", &["practice", "real"])? {
        if m.kind == "chat" {
            return Err(bad("a chat has no practice or real mode"));
        }
        if m.play.as_deref() != Some(play.as_str()) && m.phase != "prep" {
            return Err(bad("play is fixed after start"));
        }
        m.play = Some(play);
    }
    // A change of play first, so its side effects (rules 1 and 2) apply before the switches.
    normalize(&mut m);
    if let Some(on) = flag(p, "assist")? {
        if on && !m.practice() {
            return Err(bad("assist is only for practice"));
        }
        m.assist = on;
    }
    if let Some(on) = flag(p, "accom")? {
        if on && m.play.as_deref() != Some("real") {
            return Err(bad("accom is only for real mode"));
        }
        m.accom = on;
    }
    if !p["cur"].is_null() {
        let cur = p["cur"]
            .as_i64()
            .ok_or_else(|| bad("cur must be a number"))?;
        if cur < 0 || (cur as usize >= m.cards.len() && cur != 0) {
            return Err(bad("cur is past the cards"));
        }
        m.cur = cur;
    }
    if !p["done"].is_null() {
        let card = id_of(&p["done"], "card_id")?;
        let on = flag(&p["done"], "on")?.unwrap_or(true);
        let c = (m.cards.iter_mut().find(|c| c.id == card)).ok_or_else(|| gone("card"))?;
        c.done = on;
    }
    if !p["req"].is_null() {
        let index = id_of(&p["req"], "index")?;
        let on = flag(&p["req"], "on")?.unwrap_or(true);
        let reqs = m
            .problem
            .as_deref()
            .and_then(problem)
            .map_or(0, |p| p.reqs.len());
        if index < 0 || index as usize >= reqs {
            return Err(bad("no such requirement"));
        }
        m.reqs_done.retain(|&i| i != index);
        if on {
            m.reqs_done.push(index);
            m.reqs_done.sort_unstable();
        }
    }
    save(store, m)
}

fn meeting_ladder(store: &Store, p: &Value) -> Result<Value, Refusal> {
    let mut m = load(store, id_of(p, "id")?)?;
    if m.phase != "live" {
        return Err(bad("the ladder is only open while live"));
    }
    if !(m.assist && m.practice()) {
        return Err(bad("assist is off"));
    }
    let n = id_of(p, "rung")?;
    if !(1..=3).contains(&n) {
        return Err(bad("rung must be 1, 2 or 3"));
    }
    let rung = if m.kind == "coding" {
        let pr =
            (m.problem.as_deref().and_then(problem)).ok_or_else(|| bad("no problem chosen"))?;
        problem_rung(pr, n)
    } else {
        let q = match &p["q"] {
            Value::Null => m.cur,
            v => v.as_i64().ok_or_else(|| bad("q must be a number"))?,
        };
        let card = (usize::try_from(q).ok().and_then(|q| m.cards.get(q)))
            .ok_or_else(|| bad("no story card there"))?;
        story_rung(card, n)
    };
    if n > m.rungs {
        m.rungs = n;
        store.save_meeting(&mut m).map_err(db)?;
    }
    Ok(rung.json())
}

fn meeting_wrap(store: &Store, p: &Value) -> Result<Value, Refusal> {
    let mut m = load(store, id_of(p, "id")?)?;
    if m.phase != "wrap" {
        return Err(bad("the meeting has not ended"));
    }
    let mut wrap = m.wrap.take().unwrap_or_default();
    if !p["summary"].is_null() {
        let lines = p["summary"]
            .as_array()
            .ok_or_else(|| bad("summary must be a list"))?;
        if lines.len() > SUMMARY_MAX {
            return Err(bad(format!("at most {SUMMARY_MAX} summary lines")));
        }
        wrap.summary = (lines.iter())
            .map(|l| {
                multiline(&json!({"line": l}), "line", LINE_MAX).map(Option::unwrap_or_default)
            })
            .collect::<Result<_, _>>()?;
    }
    if !p["actions"].is_null() {
        let list = p["actions"]
            .as_array()
            .ok_or_else(|| bad("actions must be a list"))?;
        if list.len() > ACTIONS_MAX {
            return Err(bad(format!("at most {ACTIONS_MAX} actions")));
        }
        let mut actions = vec![];
        for a in list {
            actions.push(Action {
                text: text(a, "text", ACTION_MAX)?.unwrap_or_default(),
                due: text(a, "due", DUE_MAX)?.unwrap_or_default(),
                on: flag(a, "on")?.unwrap_or(true),
            });
        }
        wrap.actions = actions;
    }
    if !p["draft"].is_null() {
        let d = &p["draft"];
        if !d.is_object() {
            return Err(bad("draft must be an object"));
        }
        if let Some(to) = text(d, "to", SUBJECT_MAX)? {
            wrap.draft.to = to;
        }
        if let Some(subject) = text(d, "subject", SUBJECT_MAX)? {
            wrap.draft.subject = subject;
        }
        // The body keeps its own spacing.
        match &d["body"] {
            Value::Null => {}
            Value::String(b) if b.chars().count() > BODY_MAX => {
                return Err(bad(format!("body is over {BODY_MAX} characters")))
            }
            Value::String(b) => wrap.draft.body = b.clone(),
            _ => return Err(bad("body must be a string")),
        }
    }
    if !p["step"].is_null() {
        wrap.step = (p["step"].as_i64().filter(|s| (1..=3).contains(s)))
            .ok_or_else(|| bad("step must be 1, 2 or 3"))?;
    }
    m.wrap = Some(wrap);
    save(store, m)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh store; `name` keeps tests started in the same millisecond apart.
    fn store_named(name: &str) -> Store {
        Store::open(&crate::test_dir(name).join("state.db")).unwrap()
    }

    fn store() -> Store {
        store_named("meeting")
    }

    fn call(s: &Store, method: &str, p: Value) -> Result<Value, Refusal> {
        handle_at(s, &format!("zephyr.meeting_{method}"), &p, 1_000)
    }

    fn card(text: &str, kw: &str) -> Card {
        Card {
            id: 1,
            text: text.into(),
            who: "me".into(),
            done: false,
            kw: kw.into(),
            todo: false,
        }
    }

    #[test]
    fn every_method_is_open_on_web() {
        for m in METHODS {
            assert!(crate::attach::WEB_METHODS.contains(m), "{m}");
        }
    }

    #[test]
    fn the_problems_are_complete() {
        assert!(PROBLEMS.len() >= 3);
        for p in PROBLEMS {
            assert!(!p.title.is_empty() && !p.text.is_empty() && p.reqs.len() >= 3);
            assert!(MINUTES.contains(&p.minutes));
            for (pre, kw, post) in p.ladder {
                assert!(!kw.is_empty(), "{}", p.id);
                assert!(!(pre.is_empty() && post.is_empty()), "{}", p.id);
            }
            assert!(problem_rung(p, 2).code.is_empty());
            assert!(problem_rung(p, 3).code.contains("def "), "{}", p.id);
        }
    }

    #[test]
    fn story_rungs_come_from_the_card() {
        let c = card("어려웠던 프로젝트: 결제 장애, 3일 만에 복구", "결제 장애");
        let one = story_rung(&c, 1);
        assert_eq!(one.kw, "결과부터");
        let two = story_rung(&c, 2);
        assert_eq!(
            (two.pre.as_str(), two.kw.as_str(), two.post.as_str()),
            ("어려웠던 프로젝트: ", "결제 장애", "")
        );
        let three = story_rung(&c, 3);
        assert_eq!(three.pre, "예시 답: 어려웠던 프로젝트: ");
        assert_eq!(three.kw, "결제 장애");
        assert_eq!(three.post, ", 3일 만에 복구");
        // No keyword: the first clause, then the whole card.
        let plain = card("팀 리드 경험, 다섯 명", "");
        assert_eq!(story_rung(&plain, 2).kw, "팀 리드 경험");
        let three = story_rung(&plain, 3);
        assert_eq!(
            (three.kw.as_str(), three.post.as_str()),
            ("", "팀 리드 경험, 다섯 명")
        );
        // A keyword past the first clause is shown alone.
        let late = card("갈등: 배포 일정, 먼저 듣기", "먼저 듣기");
        assert_eq!(story_rung(&late, 2).kw, "먼저 듣기");
    }

    #[test]
    fn normalize_keeps_the_rules() {
        let mut m = Meeting::new("interview", 0);
        normalize(&mut m);
        assert_eq!(m.play.as_deref(), Some("practice"));
        m.assist = true;
        m.play = Some("real".into());
        normalize(&mut m);
        assert!(!m.assist, "real turns assist off");
        m.accom = true;
        m.play = Some("practice".into());
        normalize(&mut m);
        assert!(!m.accom, "practice turns accom off");
        m.kind = "chat".into();
        m.assist = true;
        normalize(&mut m);
        assert_eq!((m.play.clone(), m.assist, m.accom), (None, false, false));
        m.kind = "interview".into();
        m.problem = Some("pair".into());
        m.cur = 5;
        normalize(&mut m);
        assert_eq!((m.problem.clone(), m.cur), (None, 0));
    }

    #[test]
    fn prefill_uses_notes_and_cards_only() {
        let mut m = Meeting::new("chat", 0);
        m.person = "김OO".into();
        m.started = Some(600);
        let promise = Card {
            todo: true,
            ..card("포트폴리오 링크 보내기", "")
        };
        // Only a card marked 약속 is an action, whatever its words.
        m.cards = vec![card("근황: 다시 연락드릴게요", ""), promise];
        let note = |at, text: &str, card| Note {
            id: 1,
            at,
            text: text.into(),
            card,
        };
        m.notes = vec![
            note(660, "채용 공고 다음 달", Some(0)),
            note(719, "", Some(1)),
            note(720, "", None),
            note(900, "할 일: 이력서 고치기", Some(1)),
            note(960, "→ 다음 주 다시 연락", None),
        ];
        let w = prefill(&m);
        assert_eq!(
            w.summary,
            [
                "1분 · 채용 공고 다음 달",
                "1분 · ★ 표시 · 포트폴리오 링크 보내기",
                "2분 · ★ 표시",
                "5분 · 할 일: 이력서 고치기",
                "6분 · → 다음 주 다시 연락"
            ]
        );
        let actions: Vec<&str> = w.actions.iter().map(|a| a.text.as_str()).collect();
        assert_eq!(
            actions,
            [
                "포트폴리오 링크 보내기",
                "이력서 고치기",
                "다음 주 다시 연락"
            ]
        );
        assert!(w.actions.iter().all(|a| a.on));
        assert_eq!(w.draft.subject, "김OO님, 오늘 감사했습니다");
        assert!(w.draft.to.is_empty());
        assert!(w.draft.body.starts_with("김OO님, 안녕하세요."));
        assert!(w.draft.body.contains("- 이력서 고치기\n"));
        assert_eq!(w.step, 1);
        m.kind = "interview".into();
        assert_eq!(prefill(&m).draft, Draft::default());
    }

    #[test]
    fn the_handle_applies_rules_and_limits() {
        let s = store();
        let m = call(
            &s,
            "save",
            json!({"title": "t", "kind": "coding", "problem_id": "pair"}),
        )
        .unwrap();
        let id = m["id"].as_i64().unwrap();
        assert_eq!(
            (&m["play"], &m["minutes"]),
            (&json!("practice"), &json!(30))
        );
        assert_eq!(m["problem"]["reqs"].as_array().unwrap().len(), 5);
        let refused = |r: Result<Value, Refusal>| r.unwrap_err().0;
        assert_eq!(
            refused(call(&s, "ladder", json!({"id": id, "rung": 1}))),
            BAD
        );
        assert_eq!(
            refused(call(&s, "set", json!({"id": id, "accom": true}))),
            BAD
        );
        call(&s, "set", json!({"id": id, "assist": true})).unwrap();
        assert_eq!(
            refused(call(&s, "ladder", json!({"id": id, "rung": 1}))),
            BAD,
            "no rung before the start"
        );
        call(&s, "start", json!({"id": id})).unwrap();
        let r = call(&s, "ladder", json!({"id": id, "rung": 3})).unwrap();
        assert_eq!(r["label"], "답");
        assert!(r["code"].as_str().unwrap().contains("seen"));
        // Play is fixed once live, by either method; the same play is no change.
        for (method, p) in [
            ("set", json!({"id": id, "play": "real"})),
            ("save", json!({"id": id, "play": "real"})),
        ] {
            assert_eq!(refused(call(&s, method, p)), BAD, "{method}");
        }
        call(&s, "set", json!({"id": id, "play": "practice"})).unwrap();
        // A failed call changes nothing.
        let m = call(&s, "get", json!({"id": id})).unwrap();
        assert_eq!(
            (&m["play"], &m["assist"], &m["rungs"]),
            (&json!("practice"), &json!(true), &json!(3))
        );
        // The end turns the switches off and closes the ladder and `set`.
        let m = call(&s, "end", json!({"id": id})).unwrap();
        assert_eq!((&m["assist"], &m["accom"]), (&json!(false), &json!(false)));
        assert_eq!(
            refused(call(&s, "ladder", json!({"id": id, "rung": 1}))),
            BAD
        );
        assert_eq!(refused(call(&s, "set", json!({"id": id, "cur": 0}))), BAD);
        assert_eq!(
            refused(call(
                &s,
                "save",
                json!({"title": "x".repeat(81), "kind": "chat"})
            )),
            BAD
        );
        assert_eq!(refused(call(&s, "get", json!({"id": 99}))), MISSING);
        assert_eq!(
            handle_at(&s, "zephyr.meeting_nope", &json!({}), 0)
                .unwrap_err()
                .0,
            -32601
        );
    }

    #[test]
    fn whatever_prefill_gives_meeting_wrap_takes() {
        let s = store_named("meeting-prefill");
        let at = |method: &str, p: Value, now: i64| {
            handle_at(&s, &format!("zephyr.meeting_{method}"), &p, now).unwrap()
        };
        let cards: Vec<Value> = (0..CARDS_MAX)
            .map(|i| {
                // Half of them name an action, so notes give the other half.
                let head = format!("{i:02} {} ", if i % 2 == 0 { "연락" } else { "근황" });
                json!({"text": format!("{head}{}", "가".repeat(CARD_MAX - head.chars().count()))})
            })
            .collect();
        let m = at(
            "save",
            json!({"title": "t", "kind": "chat", "person": "가".repeat(PERSON_MAX), "cards": cards}),
            0,
        );
        let id = m["id"].as_i64().unwrap();
        at("start", json!({"id": id}), 0);
        for i in 0..NOTES_MAX {
            let head = format!("할 일: {i:03}\n");
            let note = format!("{head}{}", "나".repeat(NOTE_MAX - head.chars().count()));
            // Late notes, so the minutes in the prefix run to six digits.
            at("note", json!({"id": id, "text": note}), 80 * 86_400);
        }
        let wrap = at("end", json!({"id": id}), 80 * 86_400)["wrap"].clone();
        assert_eq!(wrap["summary"].as_array().unwrap().len(), SUMMARY_MAX);
        assert_eq!(wrap["actions"].as_array().unwrap().len(), ACTIONS_MAX);
        assert!(wrap["summary"][0].as_str().unwrap().chars().count() > NOTE_MAX);
        let mut edits = wrap.clone();
        edits["id"] = json!(id);
        let saved = at("wrap", edits, 80 * 86_400);
        assert_eq!(saved["wrap"], wrap, "taken as it was given");
    }

    #[test]
    fn a_deleted_meetings_ids_are_never_used_again() {
        let s = store_named("meeting-ids");
        let made = || {
            let p = json!({"title": "t", "kind": "chat", "cards": [{"text": "c"}]});
            let m = call(&s, "save", p).unwrap();
            let id = m["id"].as_i64().unwrap();
            call(&s, "start", json!({"id": id})).unwrap();
            let note = call(&s, "note", json!({"id": id, "text": "n"})).unwrap();
            (
                id,
                m["cards"][0]["id"].as_i64().unwrap(),
                note["note"]["id"].as_i64().unwrap(),
            )
        };
        let first = made();
        call(&s, "delete", json!({"id": first.0})).unwrap();
        let second = made();
        assert!(
            second.0 > first.0 && second.1 > first.1 && second.2 > first.2,
            "{first:?} {second:?}"
        );
    }

    #[test]
    fn one_line_drops_control_characters() {
        assert_eq!(one_line(" a\r\nb \t c\u{7}d "), "a b c d");
        assert_eq!(one_line("\n\n"), "");
    }
}
