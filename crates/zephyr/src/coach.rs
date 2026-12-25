//! What the coach has to say after an interview (DESIGN §4.27, docs/hud.md): a few numbers the desktop
//! app made of what it heard, next to the owner's own last practices. Numbers are all that is kept:
//! no sound, no words and no quote. Nothing here is a grade of the owner: each number is better than
//! usual, as usual or below it, there is no total, and nobody's accent, nerves, looks or feelings
//! are in it. The pages have the words for the names used here.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Practices needed before a number is said to be better or worse than usual, and the most looked at.
pub const NEEDED: usize = 5;
pub const LATEST: usize = 10;
/// How long after the end the app may still bring its numbers.
pub const LATE: i64 = 600;
/// An answer no longer than this is short enough: shorter is not better.
const LONG: f64 = 90.0;

/// What one interview came to. The first five are the desktop app's (`hud/src/speech.rs`), the rest a
/// model's, which read the answers once with the switch **AI checks my answer** on.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Coach {
    /// The switch was on, so the answers may be looked at, once.
    #[serde(default)]
    pub look: bool,
    #[serde(default)]
    pub heard: Option<Heard>,
    #[serde(default)]
    pub read: Option<Read>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Heard {
    pub words: i64,
    pub fillers: i64,
    /// Seconds of speech, and of the longest answer.
    pub talk: f64,
    pub answers: i64,
    pub longest: f64,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Read {
    pub answers: i64,
    /// How many of them said how it ended.
    pub results: i64,
    /// The step of START missed most often, by its place, if any was.
    pub missing: Option<i64>,
}

/// The numbers that are compared, by the names the pages know.
#[derive(Clone, Copy, PartialEq, Debug)]
enum What {
    Fillers,
    Longest,
    Results,
    Pace,
}

impl What {
    fn name(self) -> &'static str {
        match self {
            What::Fillers => "fillers",
            What::Longest => "longest",
            What::Results => "results",
            What::Pace => "pace",
        }
    }

    /// The number of one interview, if it has enough to go by.
    fn of(self, c: &Coach) -> Option<f64> {
        let h = c.heard.as_ref()?;
        match self {
            What::Fillers if h.words >= 50 => {
                Some(100.0 * h.fillers as f64 / (h.words + h.fillers) as f64)
            }
            What::Longest if h.answers > 0 => Some(h.longest),
            // Not to be trusted on less than 80 seconds of speech.
            What::Pace if h.talk >= 80.0 => Some(60.0 * h.words as f64 / h.talk),
            What::Results => (c.read.as_ref())
                .filter(|r| r.answers > 0)
                .map(|r| r.results as f64 / r.answers as f64),
            _ => None,
        }
    }

    /// A difference smaller than this is none.
    fn slack(self) -> f64 {
        match self {
            What::Fillers => 0.5,
            What::Longest => 5.0,
            What::Results => 0.05,
            What::Pace => 5.0,
        }
    }

    /// Next to the usual: whether it is better, or, for the pace, which is neither, faster.
    fn level(self, now: f64, low: f64, high: f64) -> &'static str {
        let (now, low, high) = match self {
            What::Longest => (now.max(LONG), low.max(LONG), high.max(LONG)),
            _ => (now, low, high),
        };
        let (under, over) = match self {
            What::Fillers | What::Longest => ("up", "down"),
            What::Results => ("down", "up"),
            What::Pace => ("slower", "faster"),
        };
        if now < low - self.slack() {
            under
        } else if now > high + self.slack() {
            over
        } else {
            "same"
        }
    }

    /// Whether it is good, or wants practice, with nothing to compare it to yet.
    fn alone(self, now: f64) -> Option<bool> {
        match self {
            What::Fillers if now <= 2.0 => Some(true),
            What::Fillers if now > 5.0 => Some(false),
            What::Longest if now <= LONG => Some(true),
            What::Longest if now > 120.0 => Some(false),
            What::Results if now >= 1.0 => Some(true),
            What::Results if now < 0.6 => Some(false),
            _ => None,
        }
    }
}

/// The middle half of what is usual.
fn usual(mut all: Vec<f64>) -> Option<(f64, f64)> {
    if all.len() < NEEDED {
        return None;
    }
    all.sort_by(f64::total_cmp);
    let at = |part: f64| {
        let i = part * (all.len() - 1) as f64;
        let (a, b) = (all[i.floor() as usize], all[i.ceil() as usize]);
        a + (b - a) * i.fract()
    };
    Some((at(0.25), at(0.75)))
}

/// What the page shows after interview `mine`: three facts, one good thing and one to practise.
/// `past`: the last practices, the newest first. `None` when nothing was heard.
pub fn view(mine: &Coach, past: &[Coach]) -> Option<Value> {
    let heard = mine.heard.as_ref()?;
    let third = match What::Results.of(mine) {
        Some(_) => What::Results,
        None => What::Pace,
    };
    let all = [What::Fillers, What::Longest, third];
    let round = |x: f64| (x * 100.0).round() / 100.0;
    let mut facts = vec![];
    let (mut good, mut next): (Option<What>, Option<What>) = (None, None);
    for what in all {
        let Some(now) = what.of(mine) else { continue };
        let before: Vec<f64> = past
            .iter()
            .take(LATEST)
            .filter_map(|c| what.of(c))
            .collect();
        let n = before.len();
        let range = usual(before);
        let level = range.map(|(low, high)| what.level(now, low, high));
        // Better or worse than usual counts for more than good or bad by itself.
        match (level, what.alone(now)) {
            (Some("up"), _) => good = good.or(Some(what)),
            (Some("down"), _) => next = next.or(Some(what)),
            _ => {}
        }
        facts.push(
            json!({"what": what.name(), "now": round(now), "n": n, "level": level,
                          "low": range.map(|r| round(r.0)), "high": range.map(|r| round(r.1))}),
        );
    }
    for what in all {
        match what.of(mine).and_then(|now| what.alone(now)) {
            Some(true) if next != Some(what) => good = good.or(Some(what)),
            Some(false) if good != Some(what) => next = next.or(Some(what)),
            _ => {}
        }
    }
    let read = mine.read.as_ref();
    Some(json!({
        "facts": facts, "needed": NEEDED,
        "answers": read.map_or(heard.answers, |r| r.answers),
        "results": read.map(|r| r.results), "missing": read.and_then(|r| r.missing),
        "good": good.map(What::name), "next": next.map(What::name),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heard(fillers: i64, longest: f64) -> Coach {
        let (words, talk, answers) = (1000 - fillers, 420.0, 4);
        let heard = Heard {
            words,
            fillers,
            talk,
            answers,
            longest,
        };
        Coach {
            heard: Some(heard),
            ..Default::default()
        }
    }

    fn fact<'a>(v: &'a Value, what: &str) -> &'a Value {
        let all = v["facts"].as_array().unwrap();
        all.iter().find(|f| f["what"] == what).unwrap()
    }

    #[test]
    fn nothing_is_usual_before_five_practices() {
        let past: Vec<Coach> = (0..4).map(|_| heard(60, 100.0)).collect();
        let v = view(&heard(10, 170.0), &past).unwrap();
        assert_eq!(v["facts"].as_array().unwrap().len(), 3);
        for f in v["facts"].as_array().unwrap() {
            assert_eq!(
                (&f["level"], &f["low"], &f["n"]),
                (&Value::Null, &Value::Null, &json!(4))
            );
        }
        assert_eq!(
            (&v["good"], &v["next"]),
            (&json!("fillers"), &json!("longest"))
        );
        assert!(
            view(&Coach::default(), &past).is_none(),
            "nothing was heard"
        );
    }

    #[test]
    fn each_number_is_next_to_the_owners_own() {
        let past: Vec<Coach> = [50, 55, 60, 65, 70, 60]
            .map(|f| heard(f, 100.0 + f as f64))
            .into();
        let v = view(&heard(30, 162.0), &past).unwrap();
        let f = fact(&v, "fillers");
        assert_eq!(
            (&f["now"], &f["level"], &f["n"]),
            (&json!(3.0), &json!("up"), &json!(6))
        );
        assert_eq!(fact(&v, "longest")["level"], "same");
        assert_eq!(v["good"], "fillers");
        let v = view(&heard(90, 240.0), &past).unwrap();
        assert_eq!(
            (&fact(&v, "fillers")["level"], &v["next"]),
            (&json!("down"), &json!("fillers"))
        );
        assert_eq!(
            v["good"],
            Value::Null,
            "nothing is praised that was not good"
        );
        // A short answer is not better than another short one.
        let short: Vec<Coach> = (0..6).map(|_| heard(60, 80.0)).collect();
        assert_eq!(
            fact(&view(&heard(60, 40.0), &short).unwrap(), "longest")["level"],
            "same"
        );
        // The pace has no better: how someone speaks is their own.
        let mut fast = heard(60, 100.0);
        fast.heard.as_mut().unwrap().talk = 300.0;
        assert_eq!(
            fact(&view(&fast, &past).unwrap(), "pace")["level"],
            "faster"
        );
    }

    #[test]
    fn what_a_model_read_takes_the_third_place() {
        let mut mine = heard(40, 100.0);
        mine.read = Some(Read {
            answers: 4,
            results: 1,
            missing: Some(3),
        });
        let v = view(&mine, &[]).unwrap();
        assert_eq!(fact(&v, "results")["now"], 0.25);
        assert_eq!(
            (&v["results"], &v["missing"], &v["next"]),
            (&json!(1), &json!(3), &json!("results"))
        );
        assert!(!v.to_string().contains("pace"));
    }

    #[test]
    fn too_little_speech_says_nothing() {
        let mut c = heard(2, 0.0);
        let h = c.heard.as_mut().unwrap();
        (h.words, h.talk, h.answers) = (30, 20.0, 0);
        let v = view(&c, &[]).unwrap();
        assert_eq!(v["facts"], json!([]));
        assert_eq!((&v["good"], &v["next"]), (&Value::Null, &Value::Null));
    }
}
