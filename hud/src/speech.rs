//! The owner's words, for the coach (docs/hud.md, "The coach"): what the microphone hears becomes text
//! on this Mac, the text becomes a few numbers, and both are dropped. Nothing is written to a file.
//! Only while the live meeting's own switches ask for it (`voice.rs`), and only after the owner has
//! had the model downloaded.
//!
//! The model is NVIDIA's Parakeet TDT 0.6b, v3 or v2 (`Model`), run by sherpa-onnx; Silero finds
//! where speech is. While the owner speaks, what they have said since the last pause is read again
//! about every second, so that an "um" is noticed within two; after the pause it is read once more,
//! and that reading counts.

use crate::{lock, send, APP};
use serde::Serialize;
use serde_json::json;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// A second of sound has this many samples.
pub const RATE: usize = 16_000;
/// A pause this long between two stretches of speech ends an answer: the other side's turn.
const TURN: f32 = 4.0;
/// Talk shorter than this is a word or two, not an answer.
const ANSWER: f32 = 3.0;
/// The same "um" is found again in each reading, its place a little moved.
const SAME: f32 = 0.6;
/// The readings that must have it before it is said: one alone is now and then a mistake.
const SURE: u32 = 2;
/// The most text of a meeting's answers that is kept for the look at them after it, in bytes.
const TEXT_MAX: usize = 24_000;

/// What the words of the call come to: all that leaves this file, but for the answers' text, which is
/// there only with the switch **AI checks my answer** on (`texts`).
#[derive(Serialize, Default, Debug, Clone, PartialEq)]
pub struct Facts {
    pub words: usize,
    pub fillers: usize,
    /// Seconds of speech, without the pauses.
    pub talk: f32,
    pub answers: usize,
    /// The longest answer in seconds, its short pauses in it.
    pub longest: f32,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub texts: Vec<String>,
    /// For the checks alone, and sent nowhere: how long each answer was, and the longest pause in one.
    #[serde(skip)]
    pub lengths: Vec<f32>,
    #[serde(skip)]
    pub pause: f32,
}

#[derive(Default)]
struct Turn {
    from: f32,
    to: f32,
    text: String,
}

/// Follows a call: what was said, from when to when, in seconds since it began to listen.
pub struct Session {
    facts: Facts,
    turn: Option<Turn>,
    texts: bool,
    names: Vec<String>,
}

impl Session {
    pub fn new(texts: bool, names: Vec<String>) -> Self {
        let (facts, turn) = (Facts::default(), None);
        Session {
            facts,
            turn,
            texts,
            names,
        }
    }

    /// Whether the text is kept from here on. Turned off, what was kept goes at once.
    pub fn keep(&mut self, texts: bool) {
        self.texts = texts;
        if !texts {
            self.facts.texts.clear();
            if let Some(turn) = self.turn.as_mut() {
                turn.text.clear();
            }
        }
    }

    /// A stretch of speech that is over.
    pub fn said(&mut self, from: f32, to: f32, text: &str) {
        let (words, fillers) = count(text);
        if words + fillers == 0 {
            return; // a cough, a chair
        }
        self.facts.words += words;
        self.facts.fillers += fillers;
        self.facts.talk += to - from;
        if self.turn.as_ref().is_some_and(|t| from - t.to >= TURN) {
            self.close();
        }
        if let Some(t) = &self.turn {
            self.facts.pause = self.facts.pause.max(from - t.to);
        }
        let turn = self.turn.get_or_insert(Turn {
            from,
            ..Default::default()
        });
        turn.to = to;
        if self.texts {
            turn.text.push_str(&fix(text, &self.names));
            turn.text.push(' ');
        }
    }

    /// What comes next is another answer.
    pub fn close(&mut self) {
        let Some(turn) = self.turn.take() else { return };
        let long = turn.to - turn.from;
        if long < ANSWER {
            return;
        }
        self.facts.answers += 1;
        self.facts.lengths.push(long);
        self.facts.longest = self.facts.longest.max(long);
        let kept: usize = self.facts.texts.iter().map(String::len).sum();
        if self.texts && !turn.text.is_empty() && kept + turn.text.len() <= TEXT_MAX {
            self.facts.texts.push(turn.text.trim().to_string());
        }
    }

    pub fn done(mut self) -> Facts {
        self.close();
        self.facts
    }
}

/// Follows the "um"s of the speech that is on now, by where each begins, in seconds of the call.
#[derive(Default)]
pub struct Ums {
    /// Where, in how many readings, and whether it was said.
    seen: Vec<(f32, u32, bool)>,
}

impl Ums {
    /// The "um"s of one more reading, and whether the speech is over, so that this is its last;
    /// how many are to be said now.
    pub fn read(&mut self, at: &[f32], last: bool) -> usize {
        let mut now = 0;
        // The last reading has them all: never more notes than it has.
        let mut left = match last {
            true => (at.len()).saturating_sub(self.seen.iter().filter(|s| s.2).count()),
            false => at.len(),
        };
        for &t in at {
            let i = match self.seen.iter().position(|s| (s.0 - t).abs() <= SAME) {
                Some(i) => i,
                None => {
                    self.seen.push((t, 0, false));
                    self.seen.len() - 1
                }
            };
            let um = &mut self.seen[i];
            um.0 = t;
            um.1 += 1;
            if !um.2 && left > 0 && (last || um.1 >= SURE) {
                um.2 = true;
                left -= 1;
                now += 1;
            }
        }
        if last {
            self.seen.clear();
        }
        now
    }
}

/// Where the "um"s of a reading begin, in seconds, from the model's pieces of words and their times:
/// a word begins at a piece that begins with a space.
pub fn places(pieces: &[String], times: &[f32]) -> Vec<f32> {
    let mut words: Vec<(String, f32)> = vec![];
    for (piece, &t) in pieces.iter().zip(times) {
        match words.last_mut() {
            Some(w) if !piece.starts_with([' ', '\u{2581}']) => w.0.push_str(piece),
            _ => words.push((piece.replace('\u{2581}', " "), t)),
        }
    }
    (words.iter())
        .filter(|w| count(&w.0).1 > 0)
        .map(|w| w.1)
        .collect()
}

/// The words of a text, and the "um"s in it, which are no words.
pub fn count(text: &str) -> (usize, usize) {
    let mut all = (0, 0);
    for word in text.split_whitespace() {
        let word: String = (word.chars())
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect();
        match word.as_str() {
            "" => {}
            "ah" | "um" | "umm" | "uh" | "uhh" | "uhm" | "erm" => all.1 += 1,
            _ => all.0 += 1,
        }
    }
    all
}

/// Puts the owner's own names (of their cards and the company) right where the model wrote something
/// close to one. Only names of five letters or more, and only one or two wrong in them: a short word
/// is close to too many others.
pub fn fix(text: &str, names: &[String]) -> String {
    let plain = |s: &str| -> Vec<char> {
        (s.chars())
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect()
    };
    let words: Vec<&str> = text.split_whitespace().collect();
    let mut out: Vec<String> = vec![];
    let mut at = 0;
    'word: while at < words.len() {
        for name in names {
            let want = plain(name);
            if want.len() < 5 {
                continue;
            }
            let n = name.split_whitespace().count();
            // A name in two words is often written as one, and one in two.
            for span in [n, n + 1, n.saturating_sub(1)] {
                if span == 0 || at + span > words.len() {
                    continue;
                }
                let said = plain(&words[at..at + span].concat());
                let close = said == want
                    || (said.first() == want.first() && apart(&said, &want) <= want.len() / 6);
                if close {
                    let tail: String = (words[at + span - 1].chars().rev())
                        .take_while(|c| ".,?!;:".contains(*c))
                        .collect();
                    out.push(format!("{name}{}", tail.chars().rev().collect::<String>()));
                    at += span;
                    continue 'word;
                }
            }
        }
        out.push(words[at].to_string());
        at += 1;
    }
    out.join(" ")
}

/// How many letters are to be put in, left out or changed to make `a` into `b`.
fn apart(a: &[char], b: &[char]) -> usize {
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.iter().enumerate() {
        let mut before = row[0];
        row[0] = i + 1;
        for (j, y) in b.iter().enumerate() {
            let cost = before + usize::from(x != y);
            before = row[j + 1];
            row[j + 1] = cost.min(before + 1).min(row[j] + 1);
        }
    }
    row[b.len()]
}

/// A model the owner can have downloaded: sherpa-onnx's own files at one commit on Hugging Face, which
/// cannot change (its release's did), each by its digest.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Model {
    pub name: &'static str,
    commit: &'static str,
    /// Bytes to download, for the page to say.
    size: u64,
    files: [(&'static str, &'static str); 4],
}

pub const V3: Model = Model {
    name: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
    commit: "1b9656b62082e659d631466eedad15e7fa75b2e0",
    size: 671_607_391,
    files: [
        (
            "encoder.int8.onnx",
            "75746d7d8c3c386eb12e4a853f97bc821c577f2635aba078777ed3466c5dfd2f",
        ),
        (
            "decoder.int8.onnx",
            "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5",
        ),
        (
            "joiner.int8.onnx",
            "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98",
        ),
        (
            "tokens.txt",
            "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
        ),
    ],
};
pub const V2: Model = Model {
    name: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
    commit: "c71fb9dd741f3f98f5149db796c59affd29341f3",
    size: 661_288_526,
    files: [
        (
            "encoder.int8.onnx",
            "928beda4b0aeebed5f577a60d7047a798228073fc3d32782ed3e7526f5760353",
        ),
        (
            "decoder.int8.onnx",
            "4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41",
        ),
        (
            "joiner.int8.onnx",
            "77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428",
        ),
        (
            "tokens.txt",
            "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d",
        ),
    ],
};
/// Silero's own small model finds where speech is; it is in the app (MIT, models/README.md).
const SILERO: &[u8] = include_bytes!("../models/silero_vad.int8.onnx");
const SILERO_FILE: &str = "silero_vad.int8.onnx";

impl Model {
    /// As `hud.json` names it (`speech_model`).
    pub fn named(name: Option<&str>) -> Model {
        match name {
            Some("v2") => V2,
            _ => V3,
        }
    }

    pub fn url(&self, file: &str) -> String {
        format!(
            "https://huggingface.co/csukuangfj/{}/resolve/{}/{file}",
            self.name, self.commit
        )
    }
}

/// The folder the models are kept in.
fn folder(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join("speech"))
}

/// The one model the owner has (`speech_model` in hud.json; v3 unless it says v2).
fn chosen(app: &AppHandle) -> Model {
    Model::named(crate::load_config(app).speech_model.as_deref())
}

/// Whether it is whole: a model's folder is there only once all of it is (`fetch`).
fn there(dir: &Path, model: Model) -> bool {
    dir.join(model.name).join("tokens.txt").is_file()
}

/// Where the models are, if they are there.
pub fn ready(app: &AppHandle) -> Option<(PathBuf, Model)> {
    let (dir, model) = (folder(app)?, chosen(app));
    (cfg!(target_os = "macos") && there(&dir, model)).then_some((dir, model))
}

/// What the web app's window says about the model: `ready`, `missing`, `loading` with how much of it
/// is there, or `failed`.
static STATE: Mutex<(&str, u64)> = Mutex::new(("", 0));

/// Tells the web app's window about the model, as its page loads and as this changes.
pub fn tell(app: &AppHandle) {
    let model = chosen(app);
    let (mut state, percent) = *lock(&STATE);
    if state.is_empty() {
        state = match ready(app) {
            Some(_) => "ready",
            None => "missing",
        };
    }
    let mb = model.size / 1_000_000;
    let what = json!({"state": state, "percent": percent, "mb": mb});
    send(app, APP, "zephyr:speech", &what);
}

/// The owner pressed the button for it: the model comes from Hugging Face, once.
pub fn get(app: &AppHandle) {
    let Some(dir) = folder(app).filter(|_| lock(&STATE).0 != "loading") else {
        return;
    };
    let (app, model) = (app.clone(), chosen(app));
    let say = move |state, percent| {
        *lock(&STATE) = (state, percent);
        tell(&app);
    };
    say("loading", 0);
    std::thread::spawn(move || {
        let done = fetch(&dir, model, &|bytes| {
            say("loading", (bytes * 100 / model.size).min(99))
        });
        if let Err(why) = &done {
            eprintln!("zephyr hud: the speech model did not come: {why}");
        }
        say(if done.is_ok() { "ready" } else { "failed" }, 0);
    });
}

/// Downloads a model into `dir`, looks at each file's digest and only then puts them in their place.
/// macOS's own curl does the work: an interrupted download goes on where it was.
pub fn fetch(dir: &Path, model: Model, heard: &dyn Fn(u64)) -> Result<(), String> {
    let place = dir.join(model.name);
    if place.exists() {
        return Ok(());
    }
    let bad = |e: std::io::Error| e.to_string();
    let part = dir.join(format!("{}.part", model.name));
    std::fs::create_dir_all(&part).map_err(bad)?;
    let mut before = 0;
    for (file, sha256) in model.files {
        let to = part.join(file);
        let size = |to: &Path| to.metadata().map_or(0, |m| m.len());
        if digest(&to).ok().as_deref() != Some(sha256) {
            let mut curl = Command::new("/usr/bin/curl")
                .args([
                    "-fsSL", "--retry", "5", "--proto", "=https", "-C", "-", "-o",
                ])
                .arg(&to)
                .arg(model.url(file))
                .spawn()
                .map_err(bad)?;
            let done = loop {
                if let Some(done) = curl.try_wait().map_err(bad)? {
                    break done;
                }
                std::thread::sleep(Duration::from_millis(700));
                heard(before + size(&to));
            };
            if !done.success() {
                return Err(format!("curl: {done}"));
            }
            if digest(&to).map_err(bad)? != sha256 {
                let _ = std::fs::remove_file(&to);
                return Err(format!("{file} is not the file it should be"));
            }
        }
        before += size(&to);
    }
    std::fs::rename(&part, &place).map_err(bad)
}

fn digest(file: &Path) -> std::io::Result<String> {
    let mut from = std::fs::File::open(file)?;
    let mut sum = ring::digest::Context::new(&ring::digest::SHA256);
    let mut some = vec![0; 1 << 20];
    loop {
        match from.read(&mut some)? {
            0 => break,
            n => sum.update(&some[..n]),
        }
    }
    Ok(data_encoding::HEXLOWER.encode(sum.finish().as_ref()))
}

#[cfg(any(target_os = "macos", feature = "listen"))]
pub use engine::Ear;

/// Elsewhere the HUD is only developed: nobody reads.
#[cfg(not(any(target_os = "macos", feature = "listen")))]
pub struct Ear;

#[cfg(not(any(target_os = "macos", feature = "listen")))]
impl Ear {
    pub fn new(_: &Path, _: Model, _: bool, texts: bool, names: Vec<String>) -> Option<Self> {
        let mut session = Session::new(texts, names); // what the Mac's would do with them
        session.keep(texts);
        session.done();
        None
    }
    pub fn hear(&mut self, _: &[f32]) -> usize {
        0
    }
    pub fn set(&mut self, _: bool, _: bool) {}
    pub fn rest(&mut self) {}
    pub fn done(self) -> Facts {
        Facts::default()
    }
}

#[cfg(any(target_os = "macos", feature = "listen"))]
mod engine {
    use super::{places, Facts, Model, Session, Ums, RATE, SILERO, SILERO_FILE};
    use sherpa_onnx::*;
    use std::path::Path;

    /// What is before the first sound that Silero takes for speech: its first letter.
    const BEFORE: usize = RATE * 3 / 10;
    /// How much more is heard before the words so far are read again: 0.6 s.
    const AGAIN: usize = RATE * 6 / 10;
    /// The most that is read again: more of it would take longer than it helps.
    const LAST: usize = RATE * 6;
    /// Longer talk is read in pieces.
    const PIECE: f32 = 12.0;

    /// Hears the sound of a call and says what it found.
    pub struct Ear {
        reader: OfflineRecognizer,
        voice: VoiceActivityDetector,
        session: Session,
        /// What was heard since the speech that is on now began, or the little before it, and where
        /// that is in the call, in samples.
        open: Vec<f32>,
        from: usize,
        read_at: usize,
        speaking: bool,
        ums: Ums,
        live: bool,
    }

    impl Ear {
        /// `dir` has the model. `live`: an "um" is told as it is said, not only counted.
        pub fn new(
            dir: &Path,
            model: Model,
            live: bool,
            texts: bool,
            names: Vec<String>,
        ) -> Option<Self> {
            let of = |file: &str| Some(dir.join(model.name).join(file).to_str()?.to_string());
            let mut config = OfflineRecognizerConfig::default();
            config.model_config.transducer = OfflineTransducerModelConfig {
                encoder: of("encoder.int8.onnx"),
                decoder: of("decoder.int8.onnx"),
                joiner: of("joiner.int8.onnx"),
            };
            config.model_config.tokens = of("tokens.txt");
            config.model_config.model_type = Some("nemo_transducer".into());
            config.model_config.provider = Some("cpu".into());
            config.model_config.num_threads = 2;
            let small = dir.join(SILERO_FILE);
            if std::fs::read(&small).ok().as_deref() != Some(SILERO) {
                std::fs::write(&small, SILERO).ok()?;
            }
            let mut vad = VadModelConfig {
                sample_rate: RATE as i32,
                num_threads: 1,
                ..Default::default()
            };
            vad.silero_vad.model = Some(small.to_str()?.to_string());
            vad.silero_vad.threshold = 0.5;
            vad.silero_vad.min_silence_duration = 0.6;
            vad.silero_vad.min_speech_duration = 0.2;
            vad.silero_vad.window_size = 512;
            vad.silero_vad.max_speech_duration = PIECE;
            Some(Ear {
                reader: OfflineRecognizer::create(&config)?,
                voice: VoiceActivityDetector::create(&vad, 60.0)?,
                session: Session::new(texts, names),
                open: vec![],
                from: 0,
                read_at: 0,
                speaking: false,
                ums: Ums::default(),
                live,
            })
        }

        /// The words of a stretch of sound, and where its "um"s begin in it.
        pub fn read(&self, sound: &[f32]) -> (String, Vec<f32>) {
            let stream = self.reader.create_stream();
            stream.accept_waveform(RATE as i32, sound);
            self.reader.decode(&stream);
            let Some(got) = stream.get_result() else {
                return Default::default();
            };
            let at = places(&got.tokens, got.timestamps.as_deref().unwrap_or(&[]));
            (got.text, at)
        }

        /// The next stretch of sound; how many "um"s are to be said now.
        pub fn hear(&mut self, sound: &[f32]) -> usize {
            self.voice.accept_waveform(sound);
            self.open.extend_from_slice(sound);
            let speaking = self.voice.detected();
            let ended = !self.voice.is_empty();
            let mut ums = 0;
            if ended {
                ums = self.finish();
            } else if self.live && speaking && self.open.len() >= self.read_at + AGAIN {
                self.read_at = self.open.len();
                let from = self.open.len().saturating_sub(LAST);
                let (_, at) = self.read(&self.open[from..]);
                let start = (self.from + from) as f32 / RATE as f32;
                let at: Vec<f32> = at.iter().map(|t| start + t).collect();
                ums = self.ums.read(&at, false);
            }
            if ended || (!speaking && !self.speaking) {
                // Only the little before the next word stays.
                let past = self.open.len().saturating_sub(BEFORE);
                self.open.drain(..past);
                self.from += past;
                self.read_at = 0;
            }
            self.speaking = speaking;
            ums
        }

        /// The switches were turned: what was said before is read by what was on then.
        pub fn set(&mut self, live: bool, texts: bool) {
            self.live = live;
            if texts != self.session.texts {
                self.cut();
                self.session.keep(texts);
            }
        }

        /// It stops listening for a while: what comes after is another answer.
        pub fn rest(&mut self) {
            self.cut();
            self.session.close();
        }

        /// Ends the speech that is on here, and lets go of its sound.
        fn cut(&mut self) {
            self.voice.flush();
            self.finish();
            self.from += self.open.len();
            self.open.clear();
            self.read_at = 0;
            self.speaking = false;
            self.ums = Ums::default();
        }

        /// Reads what Silero has closed; how many "um"s in it were not said yet.
        fn finish(&mut self) -> usize {
            let mut ums = 0;
            while let Some(part) = self.voice.front() {
                // With the little before it, or its first word loses its beginning.
                let start = (part.start().max(0) as usize).max(self.from);
                let before = start.saturating_sub(self.from).min(BEFORE);
                let first = start - self.from - before;
                let end = (first + before + part.samples().len()).min(self.open.len());
                let (text, at) = match self.open.get(first..end) {
                    Some(sound) if !sound.is_empty() => self.read(sound),
                    _ => self.read(part.samples()),
                };
                let from = part.start() as f32 / RATE as f32;
                let to = from + part.samples().len() as f32 / RATE as f32;
                let read_from = (self.from + first) as f32 / RATE as f32;
                let at: Vec<f32> = at.iter().map(|t| read_from + t).collect();
                ums += self.ums.read(&at, true);
                self.session.said(from, to, &text);
                self.voice.pop();
            }
            if self.live {
                ums
            } else {
                0
            }
        }

        pub fn done(mut self) -> Facts {
            self.voice.flush();
            self.finish();
            self.session.done()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_um_is_no_word() {
        assert_eq!(count("Um, so we, uh, rolled it back."), (5, 2));
        assert_eq!(count("The umbrella is uh-huh fine... Uhm"), (5, 1));
        assert_eq!(count(" . , "), (0, 0));
        assert_eq!(count("Ah, everyone could see"), (3, 1));
    }

    #[test]
    fn a_call_becomes_a_few_numbers() {
        let mut s = Session::new(false, vec![]);
        // One answer with a breath in it, then a short yes, then a longer one.
        s.said(1.0, 12.0, "um we saw double charges");
        s.said(13.0, 30.0, "so we rolled it back");
        s.said(40.0, 41.0, "yes");
        s.said(50.0, 60.0, "uh the result was zero repeats");
        s.said(62.0, 95.0, "and I learned to test what fails");
        s.said(97.0, 97.3, "...");
        let f = s.done();
        assert_eq!((f.words, f.fillers, f.answers), (22, 2, 2), "a yes is none");
        assert_eq!((f.talk, f.longest), (72.0, 45.0));
        // No words leave without the switch.
        let said = serde_json::to_string(&f).unwrap();
        assert!(!said.contains("charges") && !said.contains("texts"));
        assert_eq!((f.lengths.clone(), f.pause), (vec![29.0, 45.0], 2.0));
        assert!(!said.contains("lengths") && !said.contains("pause"));
    }

    #[test]
    fn the_answers_are_kept_only_with_the_switch() {
        let mut s = Session::new(true, vec!["Northwind".into()]);
        s.said(0.0, 1.0, "Hello.");
        s.said(9.0, 40.0, "At north wind, we split the release.");
        assert_eq!(s.done().texts, ["At Northwind, we split the release."]);
        let mut s = Session::new(true, vec![]);
        for i in 0..40 {
            let at = i as f32 * 40.0;
            s.said(at, at + 30.0, &"word ".repeat(200));
        }
        let f = s.done();
        assert_eq!(f.answers, 40);
        assert!(f.texts.iter().map(String::len).sum::<usize>() <= TEXT_MAX);
    }

    /// **AI checks my answer** turned in the call: only what is said while it is on is there after it.
    #[test]
    fn nothing_said_while_the_switch_is_off_is_kept() {
        let long = |s: &mut Session, from: f32, text: &str| s.said(from, from + 9.0, text);
        let mut s = Session::new(true, vec![]);
        long(&mut s, 0.0, "said while on");
        long(&mut s, 20.0, "and the start of another");
        s.keep(false);
        long(&mut s, 30.0, "said while off");
        let off = s.done();
        assert_eq!((off.texts.len(), off.answers), (0, 2), "{off:?}");
        // Their yes comes in the call.
        let mut s = Session::new(false, vec![]);
        long(&mut s, 0.0, "said before their yes");
        s.keep(true);
        long(&mut s, 20.0, "said after it");
        let on = s.done();
        assert_eq!(
            (on.texts, on.answers),
            (vec!["said after it".to_string()], 2)
        );
    }

    #[test]
    fn names_are_put_right_and_other_words_left_alone() {
        let names = ["Grafana", "Northwind Bank", "Rust", "Kubernetes"].map(String::from);
        let fixed = |t: &str| fix(t, &names);
        assert_eq!(fixed("We used grafanna, then"), "We used Grafana, then");
        assert_eq!(fixed("at north wind bank."), "at Northwind Bank.");
        assert_eq!(
            fixed("on cubernetes"),
            "on cubernetes",
            "another first letter"
        );
        assert_eq!(fixed("on Kubernettes now"), "on Kubernetes now");
        assert_eq!(fixed("I trust the rest"), "I trust the rest");
        assert_eq!(fixed("a grand finale"), "a grand finale");
    }

    #[test]
    fn each_um_is_said_once_when_it_is_sure() {
        let mut u = Ums::default();
        assert_eq!(u.read(&[4.3], false), 0, "one reading is not enough");
        assert_eq!(u.read(&[4.5], false), 1);
        assert_eq!(u.read(&[4.2, 6.0], false), 0);
        assert_eq!(u.read(&[], false), 0);
        assert_eq!(
            u.read(&[4.3, 5.8, 9.0], true),
            2,
            "the last reading is sure"
        );
        // One whose place moved further than that is still the same one.
        assert_eq!((u.read(&[30.0], false), u.read(&[30.1], false)), (0, 1));
        assert_eq!(u.read(&[31.2], true), 0);
        // A mistake of one reading is never said.
        assert_eq!(u.read(&[20.0], false), 0);
        assert_eq!(u.read(&[], true), 0);
    }

    #[test]
    fn a_place_is_where_its_word_begins() {
        let pieces = ["▁U", "m", ",", "▁the", "▁um", "brella", " uh", "."].map(String::from);
        let times = [0.4, 0.5, 0.6, 1.0, 1.4, 1.6, 2.4, 2.6];
        assert_eq!(places(&pieces, &times), [0.4, 2.4]);
        assert!(places(&pieces, &[]).is_empty());
    }

    #[test]
    fn a_file_that_is_another_is_not_used() {
        let dir = std::env::temp_dir().join(format!("zephyr-digest-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("abc");
        std::fs::write(&file, "abc").unwrap();
        assert_eq!(
            digest(&file).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert!(!there(&dir, V3), "a half of it is none");
        std::fs::create_dir(dir.join(V3.name)).unwrap();
        assert!(!there(&dir, V3));
        std::fs::write(dir.join(V3.name).join("tokens.txt"), "").unwrap();
        assert!(there(&dir, V3) && !there(&dir, V2));
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!((Model::named(None), Model::named(Some("v2"))), (V3, V2));
        let url = V3.url("tokens.txt");
        assert!(url.contains("-v3-int8/resolve/1b96") && url.ends_with("/tokens.txt"));
    }

    /// Both come as the app fetches them, into `ZEPHYR_SPEECH`; the next test reads with them.
    #[test]
    #[ignore = "downloads a gigabyte: hud.yml does"]
    fn models_come() {
        let dir = PathBuf::from(std::env::var("ZEPHYR_SPEECH").expect("ZEPHYR_SPEECH"));
        for model in [V3, V2] {
            fetch(&dir, model, &|_| ()).unwrap();
        }
        assert!(there(&dir, V3) && there(&dir, V2));
    }

    /// The real model on a sound file, as it would be on a call: `ZEPHYR_SPEECH` is the folder with the
    /// models, `ZEPHYR_SOUND` a folder of 16 kHz mono WAV files. For each, a line of JSON for each note
    /// (`{"t": seconds of the sound, "note": "um"}`) and one for its end (`{"facts": ...}`), by the
    /// clock of the sound: a reading that takes longer than the sound it waits for comes later.
    #[cfg(any(target_os = "macos", feature = "listen"))]
    #[test]
    #[ignore = "needs the models: hud.yml has them"]
    fn listens_to_files() {
        use std::time::Instant;
        let env = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name}"));
        let model = Model::named(std::env::var("ZEPHYR_MODEL").ok().as_deref());
        let began = Instant::now();
        let new = || Ear::new(Path::new(&env("ZEPHYR_SPEECH")), model, true, true, vec![]);
        drop(new().expect("the model loads"));
        println!("speech: {} loads in {:?}", model.name, began.elapsed());
        let mut files: Vec<_> = (std::fs::read_dir(env("ZEPHYR_SOUND")).unwrap())
            .map(|f| f.unwrap().path())
            .filter(|f| f.extension().is_some_and(|e| e == "wav"))
            .collect();
        files.sort();
        assert!(!files.is_empty());
        for file in files {
            let wave = sherpa_onnx::Wave::read(file.to_str().unwrap()).unwrap();
            assert_eq!(wave.sample_rate(), RATE as i32);
            let name = file.file_stem().unwrap().to_str().unwrap().to_string();
            println!("{}", json!({"sound": name}));
            // The camera is one yes or no every two seconds (`face.rs`); here `truth.json` beside the
            // sounds says when the face is away.
            let truth = std::fs::read(file.with_file_name("truth.json")).unwrap_or_default();
            let truth: serde_json::Value = serde_json::from_slice(&truth).unwrap_or_default();
            let away = |t: f32| {
                let all = truth[&name]["away"].as_array().into_iter().flatten();
                let mut all = all.map(|a| (a[0].as_f64(), a[1].as_f64()));
                all.any(|(a, b)| a <= Some(t.into()) && Some(t.into()) < b)
            };
            let (mut frame, mut looked) = (crate::face::Frame::default(), 0.0f32);
            let mut ear = new().unwrap();
            let mut loud = crate::voice::Loud::default();
            let mut talk = crate::voice::Talk::default();
            // `clock`: when the reader is free again, in seconds of the sound.
            let (mut clock, mut busy, mut slow) = (0.0f32, 0.0f32, 0.0f32);
            let (all, step) = (wave.samples(), RATE / 10);
            let mut at = 0;
            while at < all.len() {
                // What came while it was reading, all at once, as in `voice.rs`.
                let heard = ((clock * RATE as f32) as usize)
                    .max(at + step)
                    .min(all.len());
                let sound = &all[at..heard];
                at = heard;
                let now = at as f32 / RATE as f32;
                for part in sound.chunks(step) {
                    let power = part.iter().map(|x| x * x).sum::<f32>() / part.len() as f32;
                    let level = (10.0 * (power + 1e-10).log10()).max(-100.0);
                    let secs = part.len() as f32 / RATE as f32;
                    talk.hear(level, secs);
                    if talk.over {
                        println!("{}", json!({"t": now, "turn": true}));
                    }
                    let was = loud.said;
                    if let Some(note) = loud.hear(level, secs) {
                        println!("{}", json!({"t": now, "note": note}));
                    }
                    if was && !loud.said {
                        println!("{}", json!({"t": now, "gone": "nothing"}));
                    }
                }
                while looked <= now {
                    let was = frame.said;
                    if frame.see(i32::from(!away(looked))) {
                        println!("{}", json!({"t": looked, "note": "face"}));
                    }
                    if was && !frame.said {
                        println!("{}", json!({"t": looked, "gone": "face"}));
                    }
                    looked += 2.0;
                }
                let began = Instant::now();
                let ums = ear.hear(sound);
                let took = began.elapsed().as_secs_f32();
                (busy, slow) = (busy + took, slow.max(took));
                clock = now + took;
                for _ in 0..ums {
                    println!("{}", json!({"t": clock, "note": "um"}));
                }
            }
            let facts = ear.done();
            // The switches turned half way: only what comes after their yes is there, and nothing once
            // it is off; a rest makes two answers of one.
            if name == "clean" {
                let half = all.len() / 2;
                let run = |first: bool, then: bool| {
                    let mut ear =
                        Ear::new(Path::new(&env("ZEPHYR_SPEECH")), model, true, first, vec![])
                            .unwrap();
                    for s in all[..half].chunks(step) {
                        ear.hear(s);
                    }
                    ear.set(true, then);
                    ear.rest();
                    for s in all[half..].chunks(step) {
                        ear.hear(s);
                    }
                    ear.done()
                };
                let (yes, no) = (run(false, true), run(true, false));
                let part = yes.texts.join(" ").len();
                let whole = facts.texts.join(" ").len();
                assert!(
                    part > 0 && part * 4 < whole * 3,
                    "{part} of {whole}: {yes:?}"
                );
                assert!(no.texts.is_empty() && no.words > facts.words / 2, "{no:?}");
            }
            let long = all.len() as f32 / RATE as f32;
            let check = json!({"lengths": facts.lengths, "pause": facts.pause, "seconds": long});
            println!("{}", json!({"facts": facts, "check": check}));
            println!(
                "speech: {name}: {:.0}% of the time reading, {slow:.2} s the longest, {} MB",
                100.0 * busy / long,
                memory()
            );
        }
    }

    #[cfg(any(target_os = "macos", feature = "listen"))]
    fn memory() -> u64 {
        let pid = std::process::id().to_string();
        let out = std::process::Command::new("ps")
            .args(["-o", "rss=", "-p", &pid])
            .output()
            .unwrap();
        let kb = String::from_utf8_lossy(&out.stdout).trim().parse::<u64>();
        kb.unwrap_or(0) / 1024
    }
}
