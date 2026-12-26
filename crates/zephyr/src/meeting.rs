//! The meeting helper, M0 (DESIGN §4.27): cue cards, story cards and coding practice beside a
//! video call, the owner's own notes, and a three-step wrap-up. No audio and no model: every
//! line it shows is the owner's own text or a built-in practice problem's.
//!
//! The rules live here, on the server, whatever the app shows:
//! - every feature of an interview or a coding test is a switch of the meeting's own (`aids`), and
//!   what is off neither shows nor goes out once it runs, in practice too;
//! - the ones the other side is told about first (`told_first`: whatever a model makes, and in a
//!   coding test every aid, the clock included) wait in a real one until the owner says they said
//!   yes (`told`). They are off when a meeting is made real, a new one of them asks again, and the
//!   end forgets the yes;
//! - `play` and `kind` are fixed once the meeting starts, so real cannot be made practice
//!   mid-meeting; the ladder answers only while live;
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
    "zephyr.meeting_ask",
    "zephyr.meeting_coach",
    "zephyr.meeting_end",
    "zephyr.meeting_wrap",
    "zephyr.meeting_delete",
    "zephyr.meeting_resume",
];

/// The daemon's own steps around sending a follow-up (`attach`, once the owner signed it). Not in
/// `METHODS`: no client can ask for them.
pub const MAIL_BEGIN: &str = "mail_begin";
pub const MAIL_END: &str = "mail_end";
/// The same around a hint from a model (`attach::meeting_hint`): whether it may be given and what
/// it is made from, then its answer.
pub const HINT_BEGIN: &str = "hint_begin";
pub const HINT_END: &str = "hint_end";
/// A pasted error, and the step a line of syntax is for.
pub const ERROR_MAX: usize = 4000;
/// A send still marked `sending` after this long was cut off (the daemon stopped): its outcome is
/// unknown.
const MAIL_STALE: i64 = 120;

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
/// A coding meeting's own requirement lines, in place of a built-in problem's.
pub const REQS_MAX: usize = 12;
pub const REQ_MAX: usize = 200;
/// `meeting_resume` takes a meeting back to live this long after its end.
pub const RESUME_SECS: i64 = 30 * 60;
/// A card's tags: a question they may ask (with the owner's short answer), one of the owner's own,
/// the words a chat ends with, what to do when the mind goes blank in an interview, and for a
/// coding test a sentence to say while writing and a check before handing in.
pub const TAGS: &[&str] = &["they_ask", "my_q", "close", "if_blank", "say", "check"];
/// What an interview can show: the time left, a notice near the end, the time on this answer, the
/// steps of an answer, the owner's cards, their questions, their line for a blank mind; and made by
/// a model, the story that fits a question and the hints.
pub const TALK_AIDS: &[&str] = &[
    "left", "notice", "talk", "order", "cards", "qs", "blank", "um", "loud", "face", "pick",
    "hints", "content",
];
/// The coach's: they hear and see the owner alone. On in a practice, off in a real one until the
/// owner turns them on.
const COACH: &[&str] = &["um", "loud", "face"];
/// What a coding test can show: the time left, break reminders, where I was, my own steps and
/// words, the requirements, the problem a sentence at a time with its example, my checks before
/// handing in; and made by a model, the plan.
pub const CODE_AIDS: &[&str] = &[
    "left", "breaks", "place", "steps", "reqs", "reading", "checks", "plan",
];
/// The switches a new meeting starts with: an interview's are the owner's own notes, a coding
/// practice has all but the plan.
const TALK_FIRST: &[&str] = &["left", "notice", "order", "cards", "qs", "blank"];
const CODE_FIRST: &[&str] = &[
    "left", "breaks", "place", "steps", "reqs", "reading", "checks",
];
/// The steps of an answer: Situation, Task, Action, Result, Takeaway; of a short one: Answer,
/// Reason, Next.
const STEPS: usize = 5;
/// The most short lines a step holds, and the length of one and of its keywords.
const STEP_LINES: usize = 3;
const STEP_LINE_MAX: usize = 80;
const STEP_KEYS_MAX: usize = 100;
/// A story's name, and what questions it is good for.
const NAME_MAX: usize = 60;
/// The answers a model reads after an interview, and the longest of each.
const ANSWERS: usize = 20;
const ANSWER_TEXT: usize = 6000;
const FITS_MAX: usize = 80;
/// The stages of a coding meeting, as the desktop HUD goes through them.
pub const STAGES: &[&str] = &["Read", "Example", "Plan", "Code", "Test"];
/// Stage changes kept a meeting; later ones are dropped.
const STAGES_MAX: usize = 200;
/// How many open promises of the last talk with someone go out with the next (`last_with`).
const PAST_MAX: usize = 3;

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
    /// When it is planned to begin, if the owner said.
    pub plan_at: Option<i64>,
    /// When the owner pressed "call started"; the clock counts from it, else from `started`.
    pub call_at: Option<i64>,
    /// The switches that are on (`CODE_AIDS`, `TALK_AIDS`); a chat has none.
    pub aids: Vec<String>,
    /// Of a real meeting, what the other side said to the ones they are told about first: `yes`,
    /// `ask` (the owner will ask as it starts), or nothing yet.
    pub told: Option<String>,
    /// What the coach made of an interview, once it is over: numbers alone.
    pub coach: Option<crate::coach::Coach>,
    /// Whether the desktop app may listen how long the owner talks (its level alone; nothing is
    /// kept). Never in a real coding test.
    pub mic: bool,
    pub cur: i64,
    /// A built-in problem's id, coding only.
    pub problem: Option<String>,
    pub cards: Vec<Card>,
    /// Oldest first.
    pub notes: Vec<Note>,
    pub reqs_done: Vec<i64>,
    /// Coding: the owner's own requirement lines, used when there is no built-in problem.
    pub reqs_custom: Vec<String>,
    pub rungs: i64,
    /// Coding: the stages gone through and when each began, oldest first (`STAGES`), so the look
    /// back can say where the time went.
    pub stages: Vec<(String, i64)>,
    /// Coding practice: what a model said of the owner's own problem and their last error.
    pub hints: Hints,
    pub wrap: Option<Wrap>,
    /// The highest note id the wrap-up was filled from, so an end after `meeting_resume` adds
    /// only the notes taken since. Not in the JSON.
    pub wrap_note: i64,
}

/// A line with one bold part, as the screens draw it.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Bold {
    pub pre: String,
    pub kw: String,
    pub post: String,
}

impl Bold {
    /// `line` with `kw` bold; nothing bold when it is not in it.
    pub fn around(line: &str, kw: &str) -> Self {
        let (pre, kw, post) = around(line, kw);
        Self { pre, kw, post }
    }

    pub fn text(&self) -> String {
        [self.pre.as_str(), &self.kw, &self.post].concat()
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct OwnMethod {
    pub name: String,
    pub cost: String,
    pub why: String,
}

/// The five rungs for a coding problem of the owner's own, made at once from its requirement
/// lines `from` and kept, so each is the same however often it is opened.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Own {
    pub from: Vec<String>,
    pub nudge: Bold,
    pub methods: Vec<OwnMethod>,
    pub steps: Vec<Bold>,
    pub code: String,
    pub skeleton: String,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Hints {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own: Option<Own>,
    /// When the last pasted error was explained, and the line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<(i64, Bold)>,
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
    /// One of `TAGS`, or none.
    pub tag: Option<String>,
    /// A story's name, and the questions it is good for; "" on other cards.
    pub name: String,
    pub fits: String,
    /// What to say at each step of the answer, written by the owner; empty where nothing is yet.
    pub steps: Vec<Step>,
}

/// One step of a story: up to three short lines, and its keywords with commas between.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Step {
    #[serde(default)]
    pub lines: Vec<String>,
    #[serde(default)]
    pub keys: String,
}

impl Card {
    /// All of a story as one text, for a hint to be made from and held against.
    fn story(&self) -> String {
        let said: Vec<String> = (self.steps.iter())
            .map(|s| {
                let mut all = s.lines.clone();
                all.push(s.keys.clone());
                all.retain(|l| !l.is_empty());
                all.join(". ")
            })
            .filter(|s| !s.is_empty())
            .collect();
        match said.is_empty() {
            true => self.text.clone(),
            false => said.join(" / "),
        }
    }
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
    /// What the other side promised: shown before the next talk with them.
    #[serde(default)]
    pub theirs: String,
    /// The owner is done with it; until then the list says what is left.
    #[serde(default)]
    pub done: bool,
    /// The note each summary line was made from (0: a line of the owner's own), so a mark
    /// labelled after a resume relabels its line. Not in the JSON.
    #[serde(default)]
    pub from: Vec<i64>,
    /// The follow-up as it was last handed to himalaya, if it was (`crate::mail`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mail: Option<Mailed>,
}

/// What became of the follow-up: `state` is `sending`, `sent` or `unsure` (it did not finish, so
/// it may have gone). A send that failed leaves nothing here.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Mailed {
    pub state: String,
    pub at: i64,
    pub to: String,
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
    /// The same problem in English (original wording), for a meeting whose `lang` is not `ko`.
    pub en: Words,
}

/// A problem's words in one language.
#[derive(Clone, Copy)]
pub struct Words {
    pub title: &'static str,
    pub level: &'static str,
    pub text: &'static str,
    pub reqs: &'static [&'static str],
    pub ladder: [(&'static str, &'static str, &'static str); 3],
}

impl Problem {
    /// Its words: English when `en`, else the Korean.
    pub fn words(&self, en: bool) -> Words {
        if en {
            self.en
        } else {
            Words {
                title: self.title,
                level: self.level,
                text: self.text,
                reqs: self.reqs,
                ladder: self.ladder,
            }
        }
    }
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
        en: Words {
            title: "Two places that add up",
            level: "Easy",
            text: "You get a list of integers nums and a target goal. Return the two places \
                   (indices) whose values add up to goal, smaller one first. Exactly one such \
                   pair exists, and a place cannot be used twice.",
            reqs: &[
                "Take a list of integers nums and a target goal",
                "Return the two places whose values add up to goal",
                "Return the smaller place first",
                "Exactly one pair exists",
                "Never use one place twice",
            ],
            ladder: [
                ("Work out a four-number example ", "by hand", " first"),
                ("Write each value you pass into a ", "value → place map", ", and one pass is enough"),
                ("", "Answer code", " · one pass, O(n)"),
            ],
        },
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
        en: Words {
            title: "Matching brackets",
            level: "Easy",
            text: "A string s holds only the six characters ( ) [ ] { }. Return true if every \
                   opening bracket is closed by one of the same kind in the right order, else \
                   false. An empty string is true.",
            reqs: &[
                "Take a string s made of the six bracket characters",
                "Brackets must pair with their own kind",
                "The last bracket opened must close first",
                "An empty string is true",
            ],
            ladder: [
                ("Explain out loud why ", "([)]", " is wrong"),
                ("The last one opened closes first, so keep them on a ", "stack", ""),
                ("", "Answer code", " · one stack, O(n)"),
            ],
        },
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
        en: Words {
            title: "Longest stretch without a repeated character",
            level: "Medium",
            text: "You get a string s. Among its unbroken stretches with no character in them \
                   twice, return the length of the longest. s has at most 100,000 characters.",
            reqs: &[
                "Take a string s",
                "A stretch must be unbroken",
                "No character appears twice in a stretch",
                "Return the length of the longest stretch",
                "s has at most 100,000 characters",
            ],
            ladder: [
                ("In \"abcabcbb\", ", "grow and shrink a stretch", " by hand"),
                ("Use ", "two pointers", ", left and right, with each character's last place"),
                ("", "Answer code", " · sliding window, O(n)"),
            ],
        },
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
        en: Words {
            title: "How many rooms",
            level: "Medium",
            text: "You get a list of meetings as [start, end] pairs. Return the fewest rooms \
                   needed to hold every meeting without overlap. A meeting that starts exactly \
                   when another ends may use the same room.",
            reqs: &[
                "Take a list of [start, end] pairs",
                "Meetings that overlap in time use different rooms",
                "A meeting starting when another ends may share its room",
                "Return the fewest rooms needed",
            ],
            ladder: [
                ("Draw three meetings ", "on a timeline", ""),
                ("Go in start order and take the room that frees first from a ", "min-heap", ""),
                ("", "Answer code", " · sort and heap, O(n log n)"),
            ],
        },
    },
];

pub fn problem(id: &str) -> Option<&'static Problem> {
    PROBLEMS.iter().find(|p| p.id == id)
}

/// One rung of the ladder, as `meeting_ladder` answers it.
#[derive(Debug, Clone, PartialEq)]
pub struct Rung {
    pub rung: i64,
    /// What the screens call it: its place among its ladder's labels.
    pub label: &'static str,
    pub pre: String,
    pub kw: String,
    pub post: String,
    pub code: String,
    /// Coding, rung 2: the methods to choose from, the one that fits first.
    pub methods: Vec<crate::guides::Method>,
    /// Coding, rung 3: the pseudocode, step by step.
    pub steps: Vec<crate::guides::Line>,
}

const RUNG_LABELS: [&str; 3] = ["살짝", "힌트", "답"];
const RUNG_LABELS_EN: [&str; 3] = ["Nudge", "Hint", "Answer"];
/// A coding problem's ladder goes in smaller steps: which way, then its steps, then the code with
/// blanks, then the answer.
const CODE_LABELS: [&str; 5] = ["살짝", "방법", "수도코드", "코드 뼈대", "답"];
const CODE_LABELS_EN: [&str; 5] = ["Nudge", "Method", "Steps", "Skeleton", "Answer"];
/// How many rungs a coding meeting's ladder has, and an interview's.
pub const CODE_RUNGS: i64 = CODE_LABELS.len() as i64;
pub const STORY_RUNGS: i64 = RUNG_LABELS.len() as i64;

/// Whether a meeting in `lang` speaks English: every language but `ko` (`mix` included).
pub fn english(lang: &str) -> bool {
    lang != "ko"
}

impl Rung {
    fn json(&self) -> Value {
        let methods: Vec<Value> = (self.methods.iter())
            .map(|m| json!({"name": m.name, "cost": m.cost, "why": m.why}))
            .collect();
        let steps: Vec<Value> = (self.steps.iter())
            .map(|(pre, kw, post)| json!({"pre": pre, "kw": kw, "post": post}))
            .collect();
        json!({
            "rung": self.rung, "label": self.label,
            "pre": self.pre, "kw": self.kw, "post": self.post, "code": self.code,
            "methods": methods, "steps": steps,
        })
    }
}

/// A coding problem's rung `n` (1..=5), in English when `en`: a nudge, two methods, the
/// pseudocode, the code with blanks, the answer (`crate::guides` holds the middle ones).
pub fn problem_rung(p: &Problem, n: i64, en: bool) -> Rung {
    let ladder = p.words(en).ladder;
    let guide = crate::guides::guide(p.id);
    let words = guide.words(en);
    let (line, code) = match n {
        1 => (ladder[0], String::new()),
        2 => (ladder[1], String::new()),
        3 => (words.steps[0], String::new()),
        4 if en => (("Fill the ", "blanks", ""), guide.skeleton(p.code)),
        4 => (("", "빈칸", "만 채우기"), guide.skeleton(p.code)),
        _ => (ladder[2], p.code.to_string()),
    };
    let labels = if en { CODE_LABELS_EN } else { CODE_LABELS };
    Rung {
        rung: n,
        label: labels[(n - 1) as usize],
        pre: line.0.into(),
        kw: line.1.into(),
        post: line.2.into(),
        code,
        methods: if n == 2 {
            words.methods.to_vec()
        } else {
            vec![]
        },
        steps: if n == 3 { words.steps.to_vec() } else { vec![] },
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
/// (or its first clause), 3 the whole card as an example answer. `en`: the daemon's words in
/// English.
pub fn story_rung(card: &Card, n: i64, en: bool) -> Rung {
    let (pre, kw, post) = match n {
        1 if en => (
            "Start with ".to_string(),
            "the result".into(),
            ", in one sentence".into(),
        ),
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
            let label = if en {
                "Example answer: "
            } else {
                "예시 답: "
            };
            (format!("{label}{before}"), kw, after)
        }
    };
    let labels = if en { RUNG_LABELS_EN } else { RUNG_LABELS };
    Rung {
        rung: n,
        label: labels[(n - 1) as usize],
        pre,
        kw,
        post,
        code: String::new(),
        methods: vec![],
        steps: vec![],
    }
}

/// Adds `text` (made one line) to `actions` unless it is empty or already there.
fn add_action(actions: &mut Vec<Action>, text: &str) {
    let text = one_line(text);
    if !text.is_empty() && !actions.iter().any(|a| a.text == text) {
        actions.push(Action {
            text,
            due: String::new(),
            on: true,
        });
    }
}

/// A summary line's words after its `N min · ` head: the note's text, or for a mark the mark
/// (and the card it was on).
fn note_body(m: &Meeting, n: &Note) -> String {
    let mark = if english(&m.lang) {
        "★ mark"
    } else {
        "★ 표시"
    };
    let card = (n.card)
        .and_then(|i| usize::try_from(i).ok())
        .and_then(|i| m.cards.get(i));
    match (n.text.trim(), card) {
        ("", Some(c)) if !c.name.is_empty() => format!("{mark} · {}", c.name),
        ("", Some(c)) => format!("{mark} · {}", c.text),
        ("", None) => mark.to_string(),
        (text, _) => text.to_string(),
    }
}

/// The action a note names: its text after `할 일`, `TODO` or `→`.
fn note_action(n: &Note) -> Option<String> {
    let text = n.text.trim();
    (["할 일", "TODO", "todo", "→"].iter())
        .find_map(|p| text.strip_prefix(p))
        .map(|rest| rest.trim_start_matches([':', ' ', '-']).to_string())
}

/// The summary lines (each with its note's id) and the action texts of the notes after note
/// id `after`.
fn from_notes(m: &Meeting, after: i64) -> (Vec<(i64, String)>, Vec<String>) {
    let base = m.clock();
    let en = english(&m.lang);
    let mut lines = vec![];
    let mut actions = vec![];
    for n in m.notes.iter().filter(|n| n.id > after) {
        // Minutes are the floor of the seconds since the clock's start, as the app's timer
        // shows them. A mark on a card keeps its context.
        let min = ((n.at - base) / 60).max(0);
        let head = if en {
            format!("{min} min · ")
        } else {
            format!("{min}분 · ")
        };
        lines.push((n.id, format!("{head}{}", note_body(m, n))));
        actions.extend(note_action(n));
    }
    lines.truncate(SUMMARY_MAX);
    (lines, actions)
}

/// The words after a summary line's `N min · ` / `N분 · ` head, if it has one.
fn after_head(line: &str) -> Option<(&str, &str)> {
    let (time, _) = line.split_once(" · ")?;
    let digits = time
        .strip_suffix(" min")
        .or_else(|| time.strip_suffix('분'))?;
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let at = time.len() + " · ".len();
    Some((&line[..at], &line[at..]))
}

/// Each summary line made from a note whose text changed since (a mark labelled after a
/// resume) takes the note's new words, its time kept; a line the owner edited is no longer
/// tied to a note and stays. Returns the actions the changed notes name.
fn relabel(m: &Meeting, w: &mut Wrap) -> Vec<String> {
    let mut actions = vec![];
    if w.from.len() != w.summary.len() {
        return actions;
    }
    for (line, id) in w.summary.iter_mut().zip(&w.from) {
        let Some(n) = m.notes.iter().find(|n| *id > 0 && n.id == *id) else {
            continue;
        };
        let body = note_body(m, n);
        if let Some((head, old)) = after_head(line) {
            if old != body {
                *line = format!("{head}{body}");
                actions.extend(note_action(n));
            }
        }
    }
    actions
}

/// What `meeting_end` fills the wrap-up with, without a model: the owner's notes, the actions
/// their cards and notes name, and for a chat a thank-you draft in the meeting's language.
pub fn prefill(m: &Meeting) -> Wrap {
    let (lines, named) = from_notes(m, 0);
    let (from, summary) = lines.into_iter().unzip();
    let mut actions: Vec<Action> = vec![];
    for c in m.cards.iter().filter(|c| c.todo) {
        add_action(&mut actions, &c.text);
    }
    for a in &named {
        add_action(&mut actions, a);
    }
    actions.truncate(ACTIONS_MAX);
    let draft = if m.kind == "chat" {
        // The name alone: how the owner knows them is a note of their own.
        let name = m.person.split(" · ").next().unwrap_or_default().trim();
        draft(name, &actions, english(&m.lang))
    } else {
        Draft::default()
    };
    Wrap {
        summary,
        actions,
        draft,
        step: 1,
        from,
        ..Wrap::default()
    }
}

/// The wrap-up of a meeting ended again after `meeting_resume`: the owner's edits kept, the
/// lines of marks labelled since relabelled, and the notes taken since the last fill added to
/// the summary and the actions.
pub fn refill(m: &Meeting, mut w: Wrap) -> Wrap {
    let mut named = relabel(m, &mut w);
    if w.from.len() != w.summary.len() {
        w.from = vec![0; w.summary.len()];
    }
    let (lines, more) = from_notes(m, m.wrap_note);
    named.extend(more);
    for (id, line) in lines {
        w.from.push(id);
        w.summary.push(line);
    }
    w.summary.truncate(SUMMARY_MAX);
    w.from.truncate(SUMMARY_MAX);
    for a in &named {
        add_action(&mut w.actions, a);
    }
    w.actions.truncate(ACTIONS_MAX);
    w
}

/// A chat's follow-up: thanks and the actions, to nobody yet.
fn draft(person: &str, actions: &[Action], en: bool) -> Draft {
    let (hello, subject, thanks, list, bye) = if en {
        (
            match person {
                "" => "Hi,".to_string(),
                p => format!("Hi {p},"),
            },
            match person {
                "" => "Thank you for your time".to_string(),
                p => format!("Thank you for your time, {p}"),
            },
            "Thank you for taking the time to talk with me today.",
            "As we discussed, I will follow up on:",
            "Thanks again,",
        )
    } else {
        (
            match person {
                "" => "안녕하세요.".to_string(),
                p => format!("{p}님, 안녕하세요."),
            },
            match person {
                "" => "오늘 감사했습니다".to_string(),
                p => format!("{p}님, 오늘 감사했습니다"),
            },
            "오늘 시간 내 주셔서 감사했습니다.",
            "이야기 나눈 대로 아래 일을 챙기겠습니다.",
            "다시 한번 감사드립니다.",
        )
    };
    let mut body = format!("{hello}\n\n{thanks}\n");
    if !actions.is_empty() {
        body.push_str(&format!("\n{list}\n"));
        for a in actions {
            body.push_str(&format!("- {}\n", a.text));
        }
    }
    body.push_str(&format!("\n{bye}\n"));
    Draft {
        to: String::new(),
        subject,
        body,
    }
}

/// Keeps the rules true after a change of kind or play: chat has no play and no aids, the
/// others default to practice and to their first switches; only coding has a
/// problem.
pub fn normalize(m: &mut Meeting) {
    if m.kind == "chat" {
        m.play = None;
    } else if m.play.is_none() {
        m.play = Some("practice".into());
    }
    if !mic_allowed(m) {
        m.mic = false;
    }
    let known = aids_of(&m.kind);
    m.aids.retain(|a| known.contains(&a.as_str()));
    // Nobody is told of anything in a practice, nor when none of it is on.
    if m.play.as_deref() != Some("real") || !m.aids.iter().any(|a| told_first(&m.kind, a)) {
        m.told = None;
    }
    if m.kind != "coding" && (m.problem.is_some() || !m.reqs_custom.is_empty()) {
        m.problem = None;
        m.reqs_custom.clear();
        m.reqs_done.clear();
    }
    let last = (m.cards.len() as i64 - 1).max(0);
    m.cur = m.cur.clamp(0, last);
}

fn mic_allowed(m: &Meeting) -> bool {
    m.kind != "coding" || m.play.as_deref() != Some("real")
}

/// Every switch a meeting of this kind has.
fn aids_of(kind: &str) -> &'static [&'static str] {
    match kind {
        "coding" => CODE_AIDS,
        "interview" => TALK_AIDS,
        _ => &[],
    }
}

/// Whether the other side is told about this one before it may show in a real meeting.
fn told_first(kind: &str, aid: &str) -> bool {
    kind == "coding" || ["pick", "hints", "content"].contains(&aid)
}

/// The switches as `play` begins with them: a real one with none the other side is told about.
fn first_aids(kind: &str, play: Option<&str>) -> Vec<String> {
    let all = match kind {
        "coding" => CODE_FIRST,
        "interview" => TALK_FIRST,
        _ => &[],
    };
    (all.iter())
        .filter(|a| play != Some("real") || !told_first(kind, a))
        .chain(
            COACH
                .iter()
                .filter(|_| kind == "interview" && play != Some("real")),
        )
        .map(|a| a.to_string())
        .collect()
}

impl Meeting {
    fn new(kind: &str, now: i64) -> Self {
        Self {
            id: 0,
            title: String::new(),
            kind: kind.into(),
            play: None,
            person: String::new(),
            // All sessions are in English unless the owner picks Korean.
            lang: "en".into(),
            purpose: String::new(),
            phase: "prep".into(),
            minutes: if kind == "chat" { 30 } else { 45 },
            created: now,
            started: None,
            ended: None,
            plan_at: None,
            call_at: None,
            aids: first_aids(kind, None),
            told: None,
            coach: None,
            mic: false,
            cur: 0,
            problem: None,
            cards: vec![],
            notes: vec![],
            reqs_done: vec![],
            reqs_custom: vec![],
            rungs: 0,
            stages: vec![],
            hints: Hints::default(),
            wrap: None,
            wrap_note: 0,
        }
    }

    /// When the meeting's clock starts: the call, else the meeting's start, else its making.
    pub fn clock(&self) -> i64 {
        self.call_at.or(self.started).unwrap_or(self.created)
    }

    /// The requirements checked off with `meeting_set {req}`: the built-in problem's, else the
    /// owner's own lines (coding).
    pub fn reqs(&self) -> Vec<&str> {
        match self.problem.as_deref().and_then(problem) {
            Some(p) => p.words(english(&self.lang)).reqs.to_vec(),
            None => self.reqs_custom.iter().map(String::as_str).collect(),
        }
    }

    /// The `Meeting` object of the methods.
    pub fn json(&self) -> Value {
        self.json_for(self.phase == "live")
    }

    /// The same, `running` as a live screen may have it: of a real meeting nothing that was not
    /// approved, before it starts too (the HUD reads a planned one).
    pub fn json_for(&self, running: bool) -> Value {
        // Rule 5: of a real coding meeting only what was approved goes out: with nothing ticked,
        // the time alone. The owner's own lines stay theirs to edit in prep; from the start they
        // are hidden the same way.
        // While it runs, only of the switches that are on and may show; the owner's window has it
        // all to write in before, and what was theirs after.
        let real_code = self.play.as_deref() == Some("real") && self.kind == "coding";
        let may = |aid: &str| match self.kind.as_str() {
            "chat" => true,
            _ if running || real_code => self.shows(aid),
            _ => true,
        };
        let over = self.phase == "wrap";
        let hide_own = !may("reqs") && (running || over);
        let hidden = |c: &Card| match (self.kind.as_str(), c.tag.as_deref()) {
            ("interview", Some("my_q")) => !may("qs"),
            ("interview", Some("if_blank")) => !may("blank"),
            ("interview", _) => !may("cards"),
            (_, Some("check")) => !may("checks"),
            _ => !may("steps"),
        };
        let problem = match self.problem.as_deref().and_then(problem) {
            Some(p) => {
                let w = p.words(english(&self.lang));
                // n_reqs always goes out, so the wrap can count checks against it.
                let mut v = json!({"id": p.id, "title": w.title, "level": w.level,
                                   "minutes": p.minutes, "n_reqs": w.reqs.len()});
                if may("reading") {
                    let (given, gives) = crate::guides::guide(p.id).example;
                    v["text"] = json!(w.text);
                    v["example"] = json!([given, gives]);
                }
                if may("reqs") {
                    v["reqs"] = json!(w.reqs);
                }
                Some(v)
            }
            // No built-in problem: the owner's lines, with no title or text of their own.
            None if !self.reqs_custom.is_empty() => {
                let mut v = json!({"id": null, "title": null, "level": null, "minutes": null,
                                   "n_reqs": self.reqs_custom.len()});
                if !hide_own {
                    v["reqs"] = json!(self.reqs_custom);
                } else if running && may("reading") {
                    // To be read one at a time, not a list to check off.
                    v["lines"] = json!(self.reqs_custom);
                }
                Some(v)
            }
            None => None,
        };
        let reqs_custom = if hide_own {
            Value::Null
        } else {
            json!(self.reqs_custom)
        };
        // `i`: its place among them all, which `cur`, a note's card and a hint's `q` go by.
        let cards: Vec<Value> = (self.cards.iter().enumerate())
            .filter(|(_, c)| !running || self.kind == "chat" || !hidden(c))
            .map(|(i, c)| {
                json!({"id": c.id, "i": i, "text": c.text, "who": c.who, "done": c.done,
                       "kw": c.kw, "todo": c.todo, "tag": c.tag, "name": c.name, "fits": c.fits,
                       "steps": c.steps})
            })
            .collect();
        let wrap = self.wrap.as_ref().map(|w| {
            let mut v = json!(w);
            if let Some(o) = v.as_object_mut() {
                o.remove("from");
            }
            v
        });
        // Notes belong to "where I was", a question typed in an interview to the cards.
        let shown = |n: &Note| match (running, self.kind.as_str(), n.text.is_empty()) {
            (true, "coding", _) => may("place"),
            (true, "interview", false) => may("cards"),
            _ => true,
        };
        let timed = !running || ["left", "notice"].iter().any(|a| may(a));
        let show: Vec<&str> = (aids_of(&self.kind).iter().copied())
            .filter(|a| self.shows(a))
            .collect();
        let notes: Vec<Value> = (self.notes.iter())
            .filter(|n| shown(n))
            .map(|n| json!({"id": n.id, "at": n.at, "text": n.text, "card": n.card}))
            .collect();
        let stages: Vec<Value> = (self.stages.iter())
            .filter(|_| !running || may("place"))
            .map(|(stage, at)| json!({"stage": stage, "at": at}))
            .collect();
        json!({
            "id": self.id, "title": self.title, "kind": self.kind, "play": self.play,
            "person": self.person, "lang": self.lang, "purpose": self.purpose,
            "phase": self.phase, "minutes": timed.then_some(self.minutes), "created": self.created,
            "started": self.started, "ended": self.ended, "call_at": self.call_at,
            "plan_at": self.plan_at,
            "aids": self.aids, "told": self.told, "show": show, "mic": self.mic, "cur": self.cur,
            "problem": problem,
            "cards": cards, "notes": notes,
            "reqs_done": if running && !may("reqs") { &[][..] } else { &self.reqs_done[..] },
            "reqs_custom": reqs_custom, "rungs": self.rungs, "stages": stages, "wrap": wrap,
            "error": self.hinted().then_some(self.hints.error.as_ref()).flatten()
                .map(|(at, l)| json!({"at": at, "pre": l.pre, "kw": l.kw, "post": l.post})),
        })
    }

    /// The row `meeting_list` gives.
    pub fn brief(&self) -> Value {
        json!({
            "id": self.id, "title": self.title, "kind": self.kind, "play": self.play,
            "phase": self.phase, "person": self.person, "created": self.created,
            "started": self.started, "ended": self.ended, "plan_at": self.plan_at,
            "minutes": self.minutes, "purpose": self.purpose, "problem": self.problem,
            // What is left to do after it, for the list.
            "wrap": self.wrap.as_ref().map(|w| json!({
                "done": w.done, "written": w.step > 1, "to": !w.draft.to.trim().is_empty(),
                "promises": w.actions.iter().filter(|a| a.on && !a.text.trim().is_empty()).count(),
                "sent": w.mail.as_ref().is_some_and(|s| s.state == "sent"),
            })),
        })
    }

    /// Whether a switch may show: it is on, and in a real meeting the other side said yes to it if
    /// they are told about it first.
    fn shows(&self, aid: &str) -> bool {
        self.aids.iter().any(|a| a == aid)
            && (self.play.as_deref() != Some("real")
                || !told_first(&self.kind, aid)
                || self.told.as_deref() == Some("yes"))
    }

    /// Whether a hint may be given now: while it runs, with the switch for it showing.
    fn hinted(&self) -> bool {
        let of = match self.kind.as_str() {
            "coding" => "plan",
            _ => "hints",
        };
        self.phase == "live" && self.shows(of)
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
    answer(store, &m)
}

/// The meeting as every method gives it: its own object, and until it is over what the last talk
/// left open.
fn answer(store: &Store, m: &Meeting) -> Result<Value, Refusal> {
    let mut v = m.json();
    if m.phase != "wrap" {
        let last = last_with(store, m)?;
        v["promised"] = json!(last.0);
        v["owed"] = json!(last.1);
    } else if let Some(c) = &m.coach {
        // Next to the owner's own practices. Before the app's numbers come it is only expected.
        let past = store
            .coached(m.id, crate::coach::LATEST as i64)
            .map_err(db)?;
        v["coach"] = json!({"view": crate::coach::view(c, &past)});
    }
    Ok(v)
}

/// What the last talk with the person of chat `m` left open: what the owner promised (the actions
/// its wrap-up kept on), and what they did.
fn last_with(store: &Store, m: &Meeting) -> Result<(Vec<String>, String), Refusal> {
    // "Dana Kim · ex-teammate": how the owner knows them is not the name.
    let name = |m: &Meeting| {
        let who = m.person.split(" · ").next().unwrap_or_default();
        who.trim().to_lowercase()
    };
    if m.kind != "chat" || name(m).is_empty() {
        return Ok((vec![], String::new()));
    }
    let all = store.meetings(LIST_MAX).map_err(db)?;
    let last = (all.into_iter())
        .filter(|o| o.id != m.id && o.kind == "chat" && o.phase == "wrap" && name(o) == name(m))
        .max_by_key(|o| o.ended);
    let wrap = last.and_then(|o| o.wrap).unwrap_or_default();
    let mine = (wrap.actions.into_iter())
        .filter(|a| a.on && !a.text.trim().is_empty())
        .map(|a| a.text)
        .take(PAST_MAX)
        .collect();
    Ok((mine, wrap.theirs))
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
            // In the language asked for, English by default as a new meeting is.
            let lang = one_of(text(p, "lang", 10)?, "lang", &["ko", "en", "mix"])?;
            let en = english(lang.as_deref().unwrap_or("en"));
            let list: Vec<Value> = (PROBLEMS.iter())
                .map(|p| {
                    let w = p.words(en);
                    json!({"id": p.id, "title": w.title, "level": w.level,
                           "minutes": p.minutes, "text": w.text, "reqs": w.reqs})
                })
                .collect();
            Ok(json!({"problems": list}))
        }
        "zephyr.meeting_get" => {
            let m = load(store, id_of(p, "id")?)?;
            // The HUD's page says so, and gets no more than it may show.
            let hud = p["view"] == "hud" && m.phase == "prep";
            let mut v = answer(store, &m)?;
            if hud {
                for (key, value) in m.json_for(true).as_object().into_iter().flatten() {
                    v[key] = value.clone();
                }
            }
            Ok(v)
        }
        "zephyr.meeting_save" => meeting_save(store, p, now),
        "zephyr.meeting_start" => {
            let mut m = load(store, id_of(p, "id")?)?;
            match m.phase.as_str() {
                "live" => return answer(store, &m),
                "wrap" => return Err(bad("the meeting has ended")),
                _ => {}
            }
            m.phase = "live".into();
            m.started = Some(now);
            save(store, m)
        }
        "zephyr.meeting_set" => meeting_set(store, p, now),
        "zephyr.meeting_note" => {
            let m = load(store, id_of(p, "id")?)?;
            if m.phase == "prep" {
                return Err(bad("notes start once the meeting is live"));
            }
            let text = multiline(p, "text", NOTE_MAX)?.unwrap_or_default();
            // With `note_id`: that note's text changed (a mark given a label), its time and
            // card kept.
            if !p["note_id"].is_null() {
                let id = id_of(p, "note_id")?;
                let mut m = m;
                let at = (m.notes.iter().position(|n| n.id == id)).ok_or_else(|| gone("note"))?;
                store.set_meeting_note(m.id, id, &text).map_err(db)?;
                m.notes[at].text = text;
                let note = m.notes[at].clone();
                // Labelled on the wrap-up: its summary line follows at once.
                if m.phase == "wrap" {
                    if let Some(mut w) = m.wrap.take() {
                        for a in relabel(&m, &mut w) {
                            add_action(&mut w.actions, &a);
                        }
                        w.actions.truncate(ACTIONS_MAX);
                        m.wrap = Some(w);
                        store.save_meeting(&mut m).map_err(db)?;
                    }
                }
                return Ok(
                    json!({"note": {"id": note.id, "at": note.at, "text": note.text,
                                          "card": note.card}}),
                );
            }
            if m.notes.len() >= NOTES_MAX {
                return Err(bad(format!("at most {NOTES_MAX} notes")));
            }
            // The card on screen: the one the app names, else `cur` for a typed note, while
            // live and with cards. A mark is the time alone unless the app names a card.
            let card = match &p["card"] {
                _ if m.phase != "live" || m.cards.is_empty() => None,
                Value::Null if text.is_empty() => None,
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
        HINT_BEGIN => hint_begin(store, p, now),
        HINT_END => hint_end(store, p, now),
        "zephyr.meeting_end" => {
            let mut m = load(store, id_of(p, "id")?)?;
            if m.phase == "wrap" {
                return Ok(m.json());
            }
            m.phase = "wrap".into();
            m.ended = Some(now);
            // The desktop app brings its numbers in a moment (`meeting_coach`).
            let hears = ["um", "content"].iter().any(|a| m.shows(a));
            m.coach = (m.kind == "interview" && hears).then(|| crate::coach::Coach {
                look: m.shows("content"),
                ..Default::default()
            });
            // A yes is for this meeting as it was: gone back to, the owner asks again.
            let kind = m.kind.clone();
            m.aids
                .retain(|a| m.play.as_deref() != Some("real") || !told_first(&kind, a));
            m.told = None;
            m.mic = false;
            m.wrap = Some(match m.wrap.take() {
                Some(w) => refill(&m, w),
                None => prefill(&m),
            });
            m.wrap_note = m.notes.iter().map(|n| n.id).max().unwrap_or(m.wrap_note);
            save(store, m)
        }
        "zephyr.meeting_resume" => {
            let mut m = load(store, id_of(p, "id")?)?;
            if m.phase != "wrap" {
                return Err(bad("the meeting has not ended"));
            }
            if m.ended.is_none_or(|e| now - e > RESUME_SECS) {
                return Err(bad("the meeting ended over 30 minutes ago"));
            }
            // Notes, cards and the wrap-up's edits stay; the switches stay off until the owner
            // turns them on again.
            // The clock pauses for the gap: it goes on from the time used before the end.
            let gap = now - m.ended.unwrap_or(now);
            if let Some(at) = m.call_at.as_mut() {
                *at += gap;
            } else if let Some(at) = m.started.as_mut() {
                *at += gap;
            }
            for (_, at) in &mut m.stages {
                *at += gap;
            }
            m.phase = "live".into();
            m.ended = None;
            // A yes is for this meeting as it was: gone back to, the owner asks again.
            let kind = m.kind.clone();
            m.aids
                .retain(|a| m.play.as_deref() != Some("real") || !told_first(&kind, a));
            m.told = None;
            m.mic = false;
            save(store, m)
        }
        "zephyr.meeting_wrap" => meeting_wrap(store, p),
        MAIL_BEGIN => mail_begin(store, p, now),
        MAIL_END => mail_end(store, p),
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
    // `""` takes the problem away: a coding meeting needs none.
    if problem_id
        .as_deref()
        .is_some_and(|id| !id.is_empty() && problem(id).is_none())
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
                    m.aids = first_aids(kind, None);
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
        let was = std::mem::replace(&mut m.play, play).or(Some("practice".into()));
        replay(&mut m, was);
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
        if m.phase == "wrap" {
            return Err(bad("the problem cannot change after the meeting ended"));
        }
        if id.is_empty() {
            if m.problem.take().is_some() {
                m.reqs_done.clear();
                m.rungs = 0;
            }
        } else if m.problem.as_deref() != Some(id.as_str()) {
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
    // `0` takes the time away.
    match &p["plan_at"] {
        Value::Null => {}
        v => match v.as_i64().filter(|t| *t >= 0) {
            Some(t) => m.plan_at = Some(t).filter(|t| *t > 0),
            None => return Err(bad("plan_at must be a time")),
        },
    }
    if !p["cards"].is_null() {
        apply_cards(&mut m, &p["cards"])?;
    }
    if !p["reqs_custom"].is_null() {
        let lines = reqs_custom(&p["reqs_custom"])?;
        if m.kind != "coding" {
            return Err(bad("only a coding meeting has requirements"));
        }
        if m.phase == "wrap" {
            return Err(bad("requirements cannot change after the meeting ended"));
        }
        if lines != m.reqs_custom {
            if m.problem.is_none() {
                m.reqs_done.clear();
            }
            m.reqs_custom = lines;
        }
    }
    let max = if m.kind == "interview" {
        STORIES_MAX
    } else {
        CARDS_MAX
    };
    // Stories are the cards of an interview with no tag; the questions and the rest go beside them.
    let count = match m.kind.as_str() {
        "interview" => (m.cards.iter().filter(|c| c.tag.is_none())).count(),
        _ => m.cards.len(),
    };
    if count > max {
        return Err(bad(format!("at most {max} cards")));
    }
    normalize(&mut m);
    save(store, m)
}

/// The owner's requirement lines: a list of at most `REQS_MAX` one-line strings of at most
/// `REQ_MAX` characters; empty lines are dropped.
fn reqs_custom(v: &Value) -> Result<Vec<String>, Refusal> {
    let list = v
        .as_array()
        .ok_or_else(|| bad("reqs_custom must be a list"))?;
    let mut lines = vec![];
    for l in list {
        if let Some(l) = text(&json!({"req": l}), "req", REQ_MAX)?.filter(|l| !l.is_empty()) {
            lines.push(l);
        }
    }
    if lines.len() > REQS_MAX {
        return Err(bad(format!("at most {REQS_MAX} requirements")));
    }
    Ok(lines)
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
        // `tag` left out keeps the card's; `null` clears it.
        let tag = match c.get("tag") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(Value::String(t)) if TAGS.contains(&t.as_str()) => Some(Some(t.clone())),
            Some(_) => {
                return Err(bad(format!(
                    "tag must be null or one of {}",
                    TAGS.join(", ")
                )))
            }
        };
        let name = text(c, "name", NAME_MAX)?;
        let fits = text(c, "fits", FITS_MAX)?;
        let old = match &c["id"] {
            Value::Null => None,
            v => {
                let id = v
                    .as_i64()
                    .ok_or_else(|| bad("a card's id must be a number"))?;
                let old = (m.cards.iter().find(|o| o.id == id)).ok_or_else(|| gone("card"))?;
                if cards.iter().any(|c: &Card| c.id == id) {
                    return Err(bad("a card is listed twice"));
                }
                Some(old.clone())
            }
        };
        // What is left out stays as it was.
        let was = |of: fn(Card) -> String| old.clone().map(of).unwrap_or_default();
        cards.push(Card {
            id: old.as_ref().map_or(0, |o| o.id),
            text: body,
            who: who.unwrap_or_else(|| "me".into()),
            done: old.as_ref().is_some_and(|o| o.done),
            kw,
            todo: todo.unwrap_or(old.as_ref().is_some_and(|o| o.todo)),
            tag: tag.unwrap_or(old.as_ref().and_then(|o| o.tag.clone())),
            steps: match &c["steps"] {
                Value::Null => old.as_ref().map(|o| o.steps.clone()).unwrap_or_default(),
                v => steps_of(v)?,
            },
            name: name.unwrap_or_else(|| was(|o| o.name)),
            fits: fits.unwrap_or_else(|| was(|o| o.fits)),
        });
    }
    if m.phase == "live" && !(m.cards.iter()).all(|o| cards.iter().any(|c| c.id == o.id)) {
        return Err(bad("cards cannot be removed while live"));
    }
    m.cards = cards;
    Ok(())
}

/// A story's steps as they are sent: at most five, each of at most three lines.
fn steps_of(v: &Value) -> Result<Vec<Step>, Refusal> {
    let list = v.as_array().ok_or_else(|| bad("steps must be a list"))?;
    if list.len() > STEPS {
        return Err(bad(format!("at most {STEPS} steps")));
    }
    let mut all = vec![];
    for s in list {
        let mut lines = vec![];
        for l in s["lines"].as_array().into_iter().flatten() {
            lines.extend(
                text(&json!({"line": l}), "line", STEP_LINE_MAX)?.filter(|l| !l.is_empty()),
            );
        }
        if lines.len() > STEP_LINES {
            return Err(bad(format!("at most {STEP_LINES} lines a step")));
        }
        let keys = text(s, "keys", STEP_KEYS_MAX)?.unwrap_or_default();
        all.push(Step { lines, keys });
    }
    // Nothing written at all is no steps.
    let empty = all.iter().all(|s| *s == Step::default());
    Ok(if empty { vec![] } else { all })
}

fn text_field(c: &Value, key: &str) -> Result<Option<String>, Refusal> {
    text(c, key, 20)
}

/// After a change of play: made real, nothing the other side is told about is on; made practice,
/// what a real coding test had off is back.
fn replay(m: &mut Meeting, was: Option<String>) {
    if was.is_none() || was == m.play {
        return;
    }
    let kind = m.kind.clone();
    m.told = None;
    match m.play.as_deref() {
        Some("real") => {
            (m.aids).retain(|a| !told_first(&kind, a) && !COACH.contains(&a.as_str()));
        }
        play => {
            let first = first_aids(&kind, play);
            let new = |a: &String| kind == "coding" || COACH.contains(&a.as_str());
            m.aids.extend(first.into_iter().filter(new));
        }
    }
}

fn meeting_set(store: &Store, p: &Value, now: i64) -> Result<Value, Refusal> {
    let mut m = load(store, id_of(p, "id")?)?;
    if m.phase == "wrap" {
        return Err(bad("the meeting has ended"));
    }
    let was = m.play.clone();
    if let Some(play) = one_of(text(p, "play", 20)?, "play", &["practice", "real"])? {
        if m.kind == "chat" {
            return Err(bad("a chat has no practice or real mode"));
        }
        if m.play.as_deref() != Some(play.as_str()) && m.phase != "prep" {
            return Err(bad("play is fixed after start"));
        }
        m.play = Some(play);
    }
    // A change of play first, so its side effects apply before the switches.
    replay(&mut m, was);
    normalize(&mut m);
    if let Some(on) = flag(p, "mic")? {
        if on && !mic_allowed(&m) {
            return Err(bad("the microphone is never on in a real coding test"));
        }
        m.mic = on;
    }
    // Every one that is on, by name. One more of those the other side is told about asks again.
    if !p["aids"].is_null() {
        let given = p["aids"]
            .as_array()
            .ok_or_else(|| bad("aids must be a list"))?;
        let known = aids_of(&m.kind);
        if !given.is_empty() && known.is_empty() {
            return Err(bad("a chat has no aids"));
        }
        if (given.iter()).any(|a| !a.as_str().is_some_and(|a| known.contains(&a))) {
            return Err(bad(format!("aids must be of {}", known.join(", "))));
        }
        let on: Vec<String> = (known.iter())
            .filter(|k| given.iter().any(|a| a == *k))
            .map(|k| k.to_string())
            .collect();
        if on
            .iter()
            .any(|a| told_first(&m.kind, a) && !m.aids.contains(a))
        {
            m.told = None;
        }
        m.aids = on;
        normalize(&mut m);
    }
    if let Some(told) = one_of(text(p, "told", 10)?, "told", &["yes", "ask", ""])? {
        let any = m.aids.iter().any(|a| told_first(&m.kind, a));
        if !told.is_empty() && (!any || m.play.as_deref() != Some("real")) {
            return Err(bad("there is nothing to tell them about"));
        }
        m.told = Some(told).filter(|t| !t.is_empty());
    }
    match flag(p, "call_start")? {
        None => {}
        Some(true) if m.phase == "live" => m.call_at = Some(now),
        Some(true) => return Err(bad("the call clock starts once the meeting is live")),
        Some(false) => return Err(bad("call_start must be true")),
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
    if let Some(stage) = one_of(text(p, "stage", 20)?, "stage", STAGES)? {
        if m.kind != "coding" || m.phase != "live" {
            return Err(bad("only a live coding meeting has stages"));
        }
        let same = m.stages.last().is_some_and(|(last, _)| *last == stage);
        if !same && m.stages.len() < STAGES_MAX {
            m.stages.push((stage, now));
        }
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
        if index < 0 || index as usize >= m.reqs().len() {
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

/// The first half of a hint: `{now, ask}`. `now` is what is given without a model, if anything;
/// `ask` is what to ask one, if it has more to say (`hints::Ask`). The rules are the ladder's.
/// The numbers the desktop app made of an interview that just ended, once; and, with the switch
/// **AI checks my answer** on, its answers' text for a model to read, which is kept nowhere.
fn coach_begin(store: &Store, mut m: Meeting, q: &Value, now: i64) -> Result<Value, Refusal> {
    let fresh = m.phase == "wrap" && m.ended.is_some_and(|e| now - e <= crate::coach::LATE);
    let Some(c) = (m.coach.as_mut()).filter(|c| fresh && c.heard.is_none()) else {
        return Err(bad("the coach was not on, or has its numbers"));
    };
    let number = |key: &str, max: f64| match q[key].as_f64() {
        Some(n) if (0.0..=max).contains(&n) => Ok(n),
        _ => Err(bad(format!("{key} must be a number up to {max}"))),
    };
    c.heard = Some(crate::coach::Heard {
        words: number("words", 100_000.0)? as i64,
        fillers: number("fillers", 100_000.0)? as i64,
        talk: number("talk", 86_400.0)?,
        answers: number("answers", 1_000.0)? as i64,
        longest: number("longest", 86_400.0)?,
    });
    let look = std::mem::take(&mut c.look);
    store.save_meeting(&mut m).map_err(db)?;
    let mut answers: Vec<String> = vec![];
    for t in q["texts"].as_array().into_iter().flatten().take(ANSWERS) {
        answers.extend(text(&json!({"text": t}), "text", ANSWER_TEXT)?.filter(|t| !t.is_empty()));
    }
    let ask = (look && !answers.is_empty()).then_some(crate::hints::Ask::Answers { answers });
    Ok(json!({"now": answer(store, &m)?, "ask": ask}))
}

fn hint_begin(store: &Store, p: &Value, now: i64) -> Result<Value, Refusal> {
    use crate::hints::Ask;
    let q = &p["params"];
    let m = load(store, id_of(q, "id")?)?;
    let en = english(&m.lang);
    if p["method"] == "zephyr.meeting_coach" {
        return coach_begin(store, m, q, now);
    }
    if p["method"] == "zephyr.meeting_ladder" {
        // The owner's own problem has no rungs but a model's.
        if m.kind == "coding" && m.problem.is_none() && !m.reqs_custom.is_empty() {
            allowed(&m)?;
            let n = rung_of(q, CODE_RUNGS)?;
            if (m.hints.own.as_ref()).is_some_and(|o| o.from == m.reqs_custom) {
                return Ok(json!({"now": own_rung(store, m, n)?, "ask": null}));
            }
            let lines = m.reqs_custom;
            return Ok(json!({"now": null, "ask": Ask::Ladder { lines, en }}));
        }
        let now = meeting_ladder(store, q)?;
        let ask = (m.kind == "interview").then(|| {
            let at = q["q"].as_i64().unwrap_or(m.cur);
            let card = usize::try_from(at).ok().and_then(|i| m.cards.get(i));
            card.map(|c| Ask::Story {
                rung: now["rung"].as_i64().unwrap_or(1),
                card: c.story(),
                en,
            })
        });
        return Ok(json!({"now": now, "ask": ask.flatten()}));
    }
    let want = one_of(text(q, "want", 20)?, "want", &["syntax", "error", "pick"])?;
    // Which of the owner's stories fits what was asked.
    if want.as_deref() == Some("pick") {
        if m.phase != "live" || m.kind != "interview" || !m.shows("pick") {
            return Err(bad("the pick is off"));
        }
        let cards: Vec<(usize, String)> = (m.cards.iter().enumerate())
            .filter(|(_, c)| c.tag.is_none() && !c.todo)
            .map(|(i, c)| (i, format!("{} ({}): {}", c.name, c.fits, c.story())))
            .collect();
        let question = multiline(q, "text", NOTE_MAX)?.unwrap_or_default();
        if question.is_empty() || cards.is_empty() {
            return Err(bad("a question and a story are required"));
        }
        return Ok(json!({"now": null, "ask": Ask::Pick { question, cards }}));
    }
    allowed(&m)?;
    if m.kind != "coding" {
        return Err(bad("only a coding test is asked about"));
    }
    let said = |max| {
        let said = multiline(q, "text", max)?.unwrap_or_default();
        match said.is_empty() {
            true => Err(bad("text is required")),
            false => Ok(said),
        }
    };
    let ask = match want.as_deref() {
        Some("syntax") => Ask::Syntax {
            step: one_line(&said(CARD_MAX)?),
        },
        Some(_) => Ask::Error {
            text: said(ERROR_MAX)?,
            en,
        },
        None => return Err(bad("want is required")),
    };
    Ok(json!({"now": null, "ask": ask}))
}

/// The second half: `{id, ask, now, rung, said}`, the model's checked answer. The rules are read
/// again, as the meeting may have ended while it was asked.
fn hint_end(store: &Store, p: &Value, now: i64) -> Result<Value, Refusal> {
    let mut m = load(store, id_of(p, "id")?)?;
    if p["ask"]["want"] == "pick" {
        return match m.phase == "live" && m.shows("pick") {
            true => Ok(p["said"].clone()),
            false => Err(bad("the pick is off")),
        };
    }
    let odd = |_| bad("the hint could not be read");
    if p["ask"]["want"] == "answers" {
        if let Some(c) = m.coach.as_mut() {
            c.read = Some(serde_json::from_value(p["said"].clone()).map_err(odd)?);
        }
        return save(store, m);
    }
    allowed(&m)?;
    match p["ask"]["want"].as_str() {
        Some("ladder") => {
            m.hints.own = Some(serde_json::from_value(p["said"].clone()).map_err(odd)?);
            own_rung(store, m, rung_of(p, CODE_RUNGS)?)
        }
        want => {
            let line: Bold = serde_json::from_value(p["said"].clone()).map_err(odd)?;
            let mut v = match p["now"].is_object() {
                true => p["now"].clone(),
                false => json!({}),
            };
            (v["pre"], v["kw"], v["post"]) = (json!(line.pre), json!(line.kw), json!(line.post));
            v["ai"] = json!(true);
            if want == Some("error") {
                m.hints.error = Some((now, line));
                store.save_meeting(&mut m).map_err(db)?;
            }
            Ok(v)
        }
    }
}

/// Hints only while it runs, with the switch for them showing.
fn allowed(m: &Meeting) -> Result<(), Refusal> {
    if m.phase != "live" {
        return Err(bad("the ladder is only open while live"));
    }
    match m.hinted() {
        true => Ok(()),
        false => Err(bad("hints are off")),
    }
}

fn rung_of(p: &Value, last: i64) -> Result<i64, Refusal> {
    match id_of(p, "rung")? {
        n if (1..=last).contains(&n) => Ok(n),
        _ => Err(bad(format!("rung must be 1 to {last}"))),
    }
}

/// Rung `n` of what was made for the owner's own problem, in the shape of a built-in one's.
fn own_rung(store: &Store, mut m: Meeting, n: i64) -> Result<Value, Refusal> {
    let en = english(&m.lang);
    let own = (m.hints.own.as_ref()).ok_or_else(|| bad("no problem chosen"))?;
    let plain = |s: &str| Bold::around(s, "");
    let line = match n {
        1 => own.nudge.clone(),
        2 => plain(own.methods.first().map_or("", |m| m.name.as_str())),
        3 => own.steps.first().cloned().unwrap_or_default(),
        4 if en => Bold::around("Fill the blanks", "blanks"),
        4 => Bold::around("빈칸만 채우기", "빈칸"),
        _ => plain(if en { "Answer code" } else { "답 코드" }),
    };
    let labels = if en { CODE_LABELS_EN } else { CODE_LABELS };
    let v = json!({
        "rung": n, "label": labels[(n - 1) as usize], "ai": true,
        "pre": line.pre, "kw": line.kw, "post": line.post,
        "code": match n { 4 => own.skeleton.as_str(), 5 => own.code.as_str(), _ => "" },
        "methods": if n == 2 { json!(own.methods) } else { json!([]) },
        "steps": if n == 3 { json!(own.steps) } else { json!([]) },
    });
    m.rungs = m.rungs.max(n);
    store.save_meeting(&mut m).map_err(db)?;
    Ok(v)
}

fn meeting_ladder(store: &Store, p: &Value) -> Result<Value, Refusal> {
    let mut m = load(store, id_of(p, "id")?)?;
    allowed(&m)?;
    let n = id_of(p, "rung")?;
    let last = match m.kind == "coding" {
        true => CODE_RUNGS,
        false => STORY_RUNGS,
    };
    if !(1..=last).contains(&n) {
        return Err(bad(format!("rung must be 1 to {last}")));
    }
    let rung = if m.kind == "coding" {
        let pr =
            (m.problem.as_deref().and_then(problem)).ok_or_else(|| bad("no problem chosen"))?;
        problem_rung(pr, n, english(&m.lang))
    } else {
        let q = match &p["q"] {
            Value::Null => m.cur,
            v => v.as_i64().ok_or_else(|| bad("q must be a number"))?,
        };
        let card = (usize::try_from(q).ok().and_then(|q| m.cards.get(q)))
            .ok_or_else(|| bad("no story card there"))?;
        let card = Card {
            text: card.story(),
            ..card.clone()
        };
        story_rung(&card, n, english(&m.lang))
    };
    if n > m.rungs {
        m.rungs = n;
        store.save_meeting(&mut m).map_err(db)?;
    }
    Ok(rung.json())
}

/// What a signature for a follow-up commits to, as the page computes it: SHA-256 of the
/// recipient, the subject and the text on lines of their own (the first two hold no line break).
pub fn mail_digest(d: &Draft) -> [u8; 32] {
    crate::web::passkey::sha256(format!("{}\n{}\n{}", d.to, d.subject, d.body).as_bytes())
}

/// The follow-up of ended chat `id`, if it may be sent now: not while it is being sent, nor once
/// it went. One whose outcome is unknown may be, by a new signature.
pub fn mailable(store: &Store, id: i64, now: i64) -> Result<Draft, Refusal> {
    let m = load(store, id)?;
    let Some(w) = m.wrap.filter(|_| m.phase == "wrap" && m.kind == "chat") else {
        return Err(bad("only an ended chat has a follow-up"));
    };
    match w.mail {
        Some(s) if s.state == "sent" => Err(bad("it was already sent")),
        Some(s) if s.state == "sending" && now - s.at < MAIL_STALE => Err(bad("it is being sent")),
        _ => Ok(w.draft),
    }
}

/// Marks the follow-up as being sent, before anything goes, so that two signatures or a restart
/// never send it twice unasked. `{id, digest}`; the answer is the draft.
fn mail_begin(store: &Store, p: &Value, now: i64) -> Result<Value, Refusal> {
    let id = id_of(p, "id")?;
    let draft = mailable(store, id, now)?;
    if p["digest"] != data_encoding::HEXLOWER.encode(&mail_digest(&draft)) {
        return Err(bad("the draft changed; look at it again"));
    }
    set_mail(
        store,
        id,
        Some(Mailed {
            state: "sending".into(),
            at: now,
            to: draft.to.clone(),
        }),
    )?;
    Ok(json!(draft))
}

/// `{id, state: "sent" | "unsure" | "failed"}`: what became of it. The answer is the meeting.
fn mail_end(store: &Store, p: &Value) -> Result<Value, Refusal> {
    let id = id_of(p, "id")?;
    let mail = load(store, id)?.wrap.and_then(|w| w.mail);
    let mail = mail.filter(|_| p["state"] != "failed").map(|s| Mailed {
        state: p["state"].as_str().unwrap_or("unsure").into(),
        ..s
    });
    set_mail(store, id, mail)
}

fn set_mail(store: &Store, id: i64, mail: Option<Mailed>) -> Result<Value, Refusal> {
    let mut m = load(store, id)?;
    if let Some(w) = m.wrap.as_mut() {
        w.mail = mail;
    }
    save(store, m)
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
        let summary: Vec<String> = (lines.iter())
            .map(|l| {
                multiline(&json!({"line": l}), "line", LINE_MAX).map(Option::unwrap_or_default)
            })
            .collect::<Result<_, _>>()?;
        // A line kept word for word keeps its note; an edited or new one is the owner's.
        let mut old: Vec<(String, i64)> = if wrap.from.len() == wrap.summary.len() {
            wrap.summary.drain(..).zip(wrap.from.drain(..)).collect()
        } else {
            vec![]
        };
        wrap.from = (summary.iter())
            .map(|l| match old.iter().position(|(t, _)| t == l) {
                Some(i) => old.remove(i).1,
                None => 0,
            })
            .collect();
        wrap.summary = summary;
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
    // Once it is on its way or went, the draft is the record of what was sent.
    let gone = (wrap.mail.as_ref()).is_some_and(|s| s.state != "unsure");
    if !p["draft"].is_null() && !gone {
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
    if let Some(theirs) = text(p, "theirs", ACTION_MAX)? {
        wrap.theirs = theirs;
    }
    if let Some(done) = flag(p, "done")? {
        wrap.done = done;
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
            tag: None,
            name: String::new(),
            fits: String::new(),
            steps: vec![],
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
            assert!(MINUTES.contains(&p.minutes));
            for en in [false, true] {
                let w = p.words(en);
                assert!(!w.title.is_empty() && !w.text.is_empty() && w.reqs.len() >= 3);
                assert_eq!(w.reqs.len(), p.reqs.len(), "{}", p.id);
                for (pre, kw, post) in w.ladder {
                    assert!(!kw.is_empty(), "{}", p.id);
                    assert!(!(pre.is_empty() && post.is_empty()), "{}", p.id);
                }
                // Nothing of the answer before its rung: the skeleton holds blanks.
                for n in 1..=3 {
                    assert!(problem_rung(p, n, en).code.is_empty());
                }
                assert_eq!(problem_rung(p, 2, en).methods.len(), 2);
                assert_eq!(problem_rung(p, 3, en).steps.len(), 5);
                let bare = problem_rung(p, 4, en).code;
                assert!(bare.contains(crate::guides::BLANK) && bare.contains("def "));
                assert_eq!(problem_rung(p, 5, en).code, p.code);
            }
        }
    }

    #[test]
    fn an_english_meetings_problem_and_ladder_have_no_hangul() {
        let hangul = |v: &Value| {
            v.to_string().chars().any(|c| {
                ('\u{AC00}'..='\u{D7A3}').contains(&c) || ('\u{3130}'..='\u{318F}').contains(&c)
            })
        };
        let s = store_named("meeting-en");
        for lang in ["en", "mix"] {
            let list = call(&s, "problems", json!({"lang": lang})).unwrap();
            assert!(!hangul(&list), "{list}");
            for p in PROBLEMS {
                let m = call(
                    &s,
                    "save",
                    json!({"title": "t", "kind": "coding", "lang": lang, "problem_id": p.id}),
                )
                .unwrap();
                assert!(!hangul(&m["problem"]), "{}", m["problem"]);
                let id = m["id"].clone();
                call(&s, "set", json!({"id": id, "aids": ["reqs", "plan"]})).unwrap();
                call(&s, "start", json!({"id": id})).unwrap();
                for rung in 1..=3 {
                    let r = call(&s, "ladder", json!({"id": id, "rung": rung})).unwrap();
                    assert!(!hangul(&r), "{r}");
                }
            }
        }
        // Korean stays Korean.
        let ko = call(&s, "problems", json!({"lang": "ko"})).unwrap();
        assert_eq!(ko["problems"][0]["title"], PROBLEMS[0].title);
    }

    #[test]
    fn story_rungs_come_from_the_card() {
        let c = card("어려웠던 프로젝트: 결제 장애, 3일 만에 복구", "결제 장애");
        let one = story_rung(&c, 1, false);
        assert_eq!(one.kw, "결과부터");
        let two = story_rung(&c, 2, false);
        assert_eq!(
            (two.pre.as_str(), two.kw.as_str(), two.post.as_str()),
            ("어려웠던 프로젝트: ", "결제 장애", "")
        );
        let three = story_rung(&c, 3, false);
        assert_eq!(three.pre, "예시 답: 어려웠던 프로젝트: ");
        assert_eq!(three.kw, "결제 장애");
        assert_eq!(three.post, ", 3일 만에 복구");
        // No keyword: the first clause, then the whole card.
        let plain = card("팀 리드 경험, 다섯 명", "");
        assert_eq!(story_rung(&plain, 2, false).kw, "팀 리드 경험");
        let three = story_rung(&plain, 3, false);
        assert_eq!(
            (three.kw.as_str(), three.post.as_str()),
            ("", "팀 리드 경험, 다섯 명")
        );
        // A keyword past the first clause is shown alone.
        let late = card("갈등: 배포 일정, 먼저 듣기", "먼저 듣기");
        assert_eq!(story_rung(&late, 2, false).kw, "먼저 듣기");
    }

    #[test]
    fn normalize_keeps_the_rules() {
        let mut m = Meeting::new("interview", 0);
        normalize(&mut m);
        assert_eq!(m.play.as_deref(), Some("practice"));
        assert_eq!(
            m.aids,
            [TALK_FIRST, COACH].concat(),
            "their own notes and the coach"
        );
        assert_eq!(first_aids("interview", Some("real")), TALK_FIRST);
        m.aids = vec!["order".into(), "reqs".into(), "hints".into()];
        m.told = Some("yes".into());
        normalize(&mut m);
        assert_eq!(
            m.aids,
            ["order", "hints"],
            "an interview has no requirements"
        );
        assert_eq!(m.told, None, "nobody is told of a practice");
        assert!(m.shows("hints"));
        m.play = Some("real".into());
        assert!(
            !m.shows("hints") && m.shows("order"),
            "a real one waits for the yes"
        );
        m.told = Some("ask".into());
        assert!(!m.shows("hints"));
        m.told = Some("yes".into());
        normalize(&mut m);
        assert!(m.shows("hints"));
        m.aids = vec!["order".into()];
        normalize(&mut m);
        assert_eq!(m.told, None, "a yes to nothing is none");
        m.kind = "chat".into();
        normalize(&mut m);
        assert_eq!((m.play.clone(), m.aids.len()), (None, 0));
        m.kind = "interview".into();
        m.problem = Some("pair".into());
        m.cur = 5;
        normalize(&mut m);
        assert_eq!((m.problem.clone(), m.cur), (None, 0));
    }

    #[test]
    fn prefill_uses_notes_and_cards_only() {
        let mut m = Meeting::new("chat", 0);
        m.lang = "ko".into();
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
    fn an_english_meeting_is_wrapped_up_in_english_from_the_call_clock() {
        let mut m = Meeting::new("chat", 0);
        assert_eq!(m.lang, "en", "English by default");
        m.person = "Kim · ex-teammate".into();
        m.started = Some(0);
        m.call_at = Some(300);
        m.cards = vec![card("Topic", "")];
        let note = |id, at, text: &str, card| Note {
            id,
            at,
            text: text.into(),
            card,
        };
        m.notes = vec![
            note(1, 420, "hiring next month", None),
            note(2, 480, "", None),
            note(3, 540, "", Some(0)),
            note(4, 600, "todo: send the link", None),
        ];
        let w = prefill(&m);
        assert_eq!(
            w.summary,
            [
                "2 min · hiring next month",
                "3 min · ★ mark",
                "4 min · ★ mark · Topic",
                "5 min · todo: send the link"
            ]
        );
        assert_eq!(w.draft.subject, "Thank you for your time, Kim");
        assert!(w.draft.body.starts_with("Hi Kim,\n\nThank you"));
        assert!(w.draft.body.contains("- send the link\n"));
        assert_eq!(
            story_rung(&card("a, b", ""), 3, true).pre,
            "Example answer: "
        );
        // After a resume, the owner's edits stay and only the later notes are added.
        let mut edited = w.clone();
        edited.summary = vec!["mine".into()];
        edited.actions.clear();
        m.wrap_note = 4;
        m.notes.push(note(5, 660, "→ call back", None));
        let again = refill(&m, edited);
        assert_eq!(again.summary, ["mine", "6 min · → call back"]);
        let acts: Vec<&str> = again.actions.iter().map(|a| a.text.as_str()).collect();
        assert_eq!(acts, ["call back"]);
        assert_eq!(again.draft, w.draft);
        // A mark labelled since keeps its time and takes its words; an edited line stays.
        let mut kept = w.clone();
        kept.summary[0] = "mine".into();
        kept.from[0] = 0;
        m.notes[1].text = "Follow up".into();
        m.notes[2].text = "→ send notes".into();
        let again = refill(&m, kept);
        assert_eq!(
            again.summary[..4],
            [
                "mine",
                "3 min · Follow up",
                "4 min · → send notes",
                "5 min · todo: send the link"
            ]
        );
        assert!(again.actions.iter().any(|a| a.text == "send notes"));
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
            refused(call(&s, "set", json!({"id": id, "aids": ["cards"]}))),
            BAD
        );
        call(
            &s,
            "set",
            json!({"id": id, "aids": ["place", "reqs", "reading", "plan"]}),
        )
        .unwrap();
        assert_eq!(
            refused(call(&s, "ladder", json!({"id": id, "rung": 1}))),
            BAD,
            "no rung before the start"
        );
        call(&s, "start", json!({"id": id})).unwrap();
        let r = call(&s, "ladder", json!({"id": id, "rung": 5})).unwrap();
        assert_eq!(r["label"], "Answer");
        assert!(r["code"].as_str().unwrap().contains("seen"));
        // Play is fixed once live, by either method; the same play is no change.
        for (method, p) in [
            ("set", json!({"id": id, "play": "real"})),
            ("save", json!({"id": id, "play": "real"})),
        ] {
            assert_eq!(refused(call(&s, method, p)), BAD, "{method}");
        }
        call(&s, "set", json!({"id": id, "play": "practice"})).unwrap();
        // The stages, each change once; no other word, and none outside a live coding test.
        for stage in ["Read", "Read", "Plan", "Read"] {
            call(&s, "set", json!({"id": id, "stage": stage})).unwrap();
        }
        let m = call(&s, "get", json!({"id": id})).unwrap();
        let went: Vec<&str> = (m["stages"].as_array().unwrap().iter())
            .map(|s| s["stage"].as_str().unwrap())
            .collect();
        assert_eq!(went, ["Read", "Plan", "Read"]);
        assert_eq!(
            m["problem"]["example"],
            json!(["[2, 7, 11], goal 9", "[0, 1]"])
        );
        assert_eq!(
            refused(call(&s, "set", json!({"id": id, "stage": "Nap"}))),
            BAD
        );
        // A failed call changes nothing.
        let m = call(&s, "get", json!({"id": id})).unwrap();
        assert_eq!(
            (&m["play"], &m["show"], &m["rungs"]),
            (
                &json!("practice"),
                &json!(["place", "reqs", "reading", "plan"]),
                &json!(5)
            )
        );
        // The end turns the switches off and closes the ladder and `set`.
        let m = call(&s, "end", json!({"id": id})).unwrap();
        assert_eq!(
            m["aids"],
            json!(["place", "reqs", "reading", "plan"]),
            "a practice keeps them"
        );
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

    /// What was promised last time comes back with the next talk with the same person.
    #[test]
    fn the_last_talks_promises_go_out_with_the_next() {
        let s = Store::open(&crate::test_dir("meeting-promised").join("state.db")).unwrap();
        let call = |at: i64, method: &str, p: Value| {
            handle_at(&s, &format!("zephyr.meeting_{method}"), &p, at).unwrap()
        };
        let talk = |at: i64, person: &str, promise: &str| {
            let cards = json!([{"text": promise, "todo": true}]);
            let p = json!({"title": "t", "kind": "chat", "person": person, "cards": cards});
            let id = call(at, "save", p)["id"].clone();
            call(at, "start", json!({"id": id}));
            call(at + 60, "end", json!({"id": id}));
            id
        };
        talk(100, "Dana Kim", "Send the old link");
        talk(500, "dana kim ", "Send the portfolio link");
        talk(900, "Lee", "Call Lee");
        let next = |person: &str, kind: &str| {
            let p = json!({"title": "n", "kind": kind, "person": person});
            let id = call(2000, "save", p)["id"].clone();
            call(2000, "get", json!({"id": id}))["promised"].clone()
        };
        assert_eq!(next("Dana Kim", "chat"), json!(["Send the portfolio link"]));
        // And what they promised, once it was written down.
        let id = talk(1200, "Dana Kim", "Send notes");
        call(
            1300,
            "wrap",
            json!({"id": id, "theirs": "introduce me to Priya", "done": true}),
        );
        let p = json!({"title": "n", "kind": "chat", "person": "Dana Kim"});
        assert_eq!(call(2000, "save", p)["owed"], "introduce me to Priya");
        assert_eq!(
            next("Dana Kim · ex-teammate", "chat"),
            json!(["Send notes"])
        );
        assert_eq!(next("Someone new", "chat"), json!([]));
        assert_eq!(next("", "chat"), json!([]));
        assert_eq!(next("Dana Kim", "interview"), json!([]));
    }
}
