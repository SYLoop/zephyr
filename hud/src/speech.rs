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
const ANSWER: f32 = 20.0;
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

    fn close(&mut self) {
        let Some(turn) = self.turn.take() else { return };
        let long = turn.to - turn.from;
        if long < ANSWER {
            return;
        }
        self.facts.answers += 1;
        self.facts.longest = self.facts.longest.max(long);
        let kept: usize = self.facts.texts.iter().map(String::len).sum();
        if self.texts && kept + turn.text.len() <= TEXT_MAX {
            self.facts.texts.push(turn.text.trim().to_string());
        }
    }

    pub fn done(mut self) -> Facts {
        self.close();
        self.facts
    }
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
            "um" | "umm" | "uh" | "uhh" | "uhm" | "erm" => all.1 += 1,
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

/// A model the owner can have downloaded: the archive of sherpa-onnx's own release, by its digest.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Model {
    pub name: &'static str,
    pub sha256: &'static str,
    /// Bytes to download, for the page to say.
    pub size: u64,
}

pub const V3: Model = Model {
    name: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
    sha256: "45894326b0394a80b928be7f80dad937e94275acd0ebbd8de356c95f4d539f9d",
    size: 488_140_948,
};
pub const V2: Model = Model {
    name: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
    sha256: "32138e576b4f074155bb3c51f3a7c242c741948b5fce2c6e670cfbf43ccd4775",
    size: 482_423_982,
};
pub const SILERO: Model = Model {
    name: "silero_vad.int8.onnx",
    sha256: "c36d490aff5ab924ca6c7aeec4d8f6bd3d22db6fa17611b9c5b17eae58ac3a20",
    size: 212_860,
};

impl Model {
    /// As `hud.json` names it (`speech_model`).
    pub fn named(name: Option<&str>) -> Model {
        match name {
            Some("v2") => V2,
            _ => V3,
        }
    }

    /// The file that is downloaded: an archive, or the model as it is.
    pub fn file(&self) -> String {
        match self.name.ends_with(".onnx") {
            true => self.name.into(),
            false => format!("{}.tar.bz2", self.name),
        }
    }

    pub fn url(&self) -> String {
        format!(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/{}",
            self.file()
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

/// Whether both are whole: a model's folder is there only once all of it is (`fetch`).
fn there(dir: &Path, model: Model) -> bool {
    dir.join(model.name).join("tokens.txt").is_file() && dir.join(SILERO.name).is_file()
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
    let mb = (model.size + SILERO.size) / 1_000_000;
    let what = json!({"state": state, "percent": percent, "mb": mb});
    send(app, APP, "zephyr:speech", &what);
}

/// The owner pressed the button for it: the model comes from its makers' page on GitHub, once.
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
        let done = fetch(&dir, SILERO, &|_| ()).and_then(|()| {
            fetch(&dir, model, &|bytes| {
                say("loading", (bytes * 100 / model.size).min(99))
            })
        });
        if let Err(why) = &done {
            eprintln!("zephyr hud: the speech model did not come: {why}");
        }
        say(if done.is_ok() { "ready" } else { "failed" }, 0);
    });
}

/// Downloads a model into `dir`, looks at its digest and only then puts it in its place. macOS's own
/// curl and tar do the work: an interrupted download goes on where it was.
pub fn fetch(dir: &Path, model: Model, heard: &dyn Fn(u64)) -> Result<(), String> {
    let place = dir.join(model.name);
    if place.exists() {
        return Ok(());
    }
    let bad = |e: std::io::Error| e.to_string();
    std::fs::create_dir_all(dir).map_err(bad)?;
    let part = dir.join(format!("{}.part", model.file()));
    let mut curl = Command::new("/usr/bin/curl")
        .args([
            "-fsSL", "--retry", "5", "--proto", "=https", "-C", "-", "-o",
        ])
        .arg(&part)
        .arg(model.url())
        .spawn()
        .map_err(bad)?;
    let done = loop {
        if let Some(done) = curl.try_wait().map_err(bad)? {
            break done;
        }
        std::thread::sleep(Duration::from_millis(700));
        heard(part.metadata().map_or(0, |m| m.len()));
    };
    if !done.success() {
        return Err(format!("curl: {done}"));
    }
    if digest(&part).map_err(bad)? != model.sha256 {
        let _ = std::fs::remove_file(&part);
        return Err("it is not the file it should be".into());
    }
    if model.file() == model.name {
        return std::fs::rename(&part, &place).map_err(bad);
    }
    let open = dir.join("opening");
    if open.exists() {
        std::fs::remove_dir_all(&open).map_err(bad)?;
    }
    std::fs::create_dir(&open).map_err(bad)?;
    let done = Command::new("/usr/bin/tar")
        .arg("-xjf")
        .arg(&part)
        .arg("-C")
        .arg(&open)
        .status()
        .map_err(bad)?;
    if !done.success() {
        return Err(format!("tar: {done}"));
    }
    std::fs::rename(open.join(model.name), &place).map_err(bad)?;
    let _ = std::fs::remove_dir_all(&open);
    let _ = std::fs::remove_file(&part);
    Ok(())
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

#[cfg(target_os = "macos")]
pub use engine::Ear;

/// Elsewhere the HUD is only developed: nobody reads.
#[cfg(not(target_os = "macos"))]
pub struct Ear;

#[cfg(not(target_os = "macos"))]
impl Ear {
    pub fn new(_: &Path, _: Model, _: bool, texts: bool, names: Vec<String>) -> Option<Self> {
        Session::new(texts, names).done(); // what the Mac's would do with them
        None
    }
    pub fn hear(&mut self, _: &[f32]) -> bool {
        false
    }
    pub fn done(self) -> Facts {
        Facts::default()
    }
}

#[cfg(target_os = "macos")]
mod engine {
    use super::{count, Facts, Model, Session, RATE, SILERO};
    use sherpa_onnx::*;
    use std::path::Path;

    /// What is before the first sound that Silero takes for speech: its first letter.
    const BEFORE: usize = RATE * 3 / 10;
    /// How much more is heard before the words so far are read again.
    const AGAIN: usize = RATE;
    /// The most that is read again: more of it would take longer than it helps.
    const LAST: usize = RATE * 8;

    /// Hears the sound of a call and says what it found.
    pub struct Ear {
        reader: OfflineRecognizer,
        voice: VoiceActivityDetector,
        session: Session,
        /// What was heard since the speech that is on now began, or the little before it.
        open: Vec<f32>,
        speaking: bool,
        read_at: usize,
        fillers: usize,
        live: bool,
    }

    impl Ear {
        /// `dir` has both models. `live`: an "um" is told as it is said, not only counted.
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
            let mut vad = VadModelConfig {
                sample_rate: RATE as i32,
                num_threads: 1,
                ..Default::default()
            };
            vad.silero_vad.model = Some(dir.join(SILERO.name).to_str()?.to_string());
            vad.silero_vad.threshold = 0.5;
            vad.silero_vad.min_silence_duration = 0.6;
            vad.silero_vad.min_speech_duration = 0.2;
            vad.silero_vad.window_size = 512;
            // Longer talk is read in pieces.
            vad.silero_vad.max_speech_duration = 12.0;
            Some(Ear {
                reader: OfflineRecognizer::create(&config)?,
                voice: VoiceActivityDetector::create(&vad, 60.0)?,
                session: Session::new(texts, names),
                open: vec![],
                speaking: false,
                read_at: 0,
                fillers: 0,
                live,
            })
        }

        pub fn read(&self, sound: &[f32]) -> String {
            let stream = self.reader.create_stream();
            stream.accept_waveform(RATE as i32, sound);
            self.reader.decode(&stream);
            stream.get_result().map(|r| r.text).unwrap_or_default()
        }

        /// The next stretch of sound; whether an "um" was just said.
        pub fn hear(&mut self, sound: &[f32]) -> bool {
            self.voice.accept_waveform(sound);
            self.open.extend_from_slice(sound);
            let speaking = self.voice.detected();
            let ended = !self.voice.is_empty();
            let mut um = false;
            if self.live && speaking && self.open.len() >= self.read_at + AGAIN {
                self.read_at = self.open.len();
                let from = self.open.len().saturating_sub(LAST);
                let (_, n) = count(&self.read(&self.open[from..]));
                um = n > self.fillers;
                self.fillers = self.fillers.max(n);
            }
            if ended {
                let n = self.finish();
                um |= self.live && n > self.fillers;
            }
            if ended || (!speaking && !self.speaking) {
                // Only the little before the next word stays.
                let from = self.open.len().saturating_sub(BEFORE);
                self.open.drain(..from);
                self.read_at = 0;
                self.fillers = 0;
            }
            self.speaking = speaking;
            um
        }

        /// Reads what Silero has closed; how many "um"s there were in it.
        fn finish(&mut self) -> usize {
            let mut n = 0;
            while let Some(part) = self.voice.front() {
                let text = self.read(part.samples());
                n += count(&text).1;
                let from = part.start() as f32 / RATE as f32;
                let to = from + part.samples().len() as f32 / RATE as f32;
                self.session.said(from, to, &text);
                self.voice.pop();
            }
            n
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
        assert_eq!((f.words, f.fillers, f.answers), (22, 2, 2));
        assert_eq!((f.talk, f.longest), (72.0, 45.0));
        // No words leave without the switch.
        let said = serde_json::to_string(&f).unwrap();
        assert!(!said.contains("charges") && !said.contains("texts"));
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
        std::fs::write(dir.join(SILERO.name), "").unwrap();
        std::fs::create_dir(dir.join(V3.name)).unwrap();
        assert!(!there(&dir, V3));
        std::fs::write(dir.join(V3.name).join("tokens.txt"), "").unwrap();
        assert!(there(&dir, V3) && !there(&dir, V2));
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!((Model::named(None), Model::named(Some("v2"))), (V3, V2));
        assert!(V3.url().ends_with("-v3-int8.tar.bz2") && SILERO.url().ends_with("int8.onnx"));
    }

    /// All three come as the app fetches them, into `ZEPHYR_SPEECH`; the next test reads with them.
    #[test]
    #[ignore = "downloads a gigabyte: hud.yml does"]
    fn models_come() {
        let dir = PathBuf::from(std::env::var("ZEPHYR_SPEECH").expect("ZEPHYR_SPEECH"));
        for model in [SILERO, V3, V2] {
            fetch(&dir, model, &|_| ()).unwrap();
        }
        assert!(there(&dir, V3) && there(&dir, V2));
    }

    /// The real model on this Mac: `ZEPHYR_SPEECH` is a folder with both models. What it reads is
    /// macOS's own voice (`say`), so it says how fast it is and whether an "um" is heard, not how
    /// well it understands the owner.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "needs the models: hud.yml has them"]
    fn the_model_hears_this_macs_voice() {
        use std::time::{Duration, Instant};
        let dir = std::path::PathBuf::from(std::env::var("ZEPHYR_SPEECH").expect("ZEPHYR_SPEECH"));
        let model = Model::named(std::env::var("ZEPHYR_MODEL").ok().as_deref());
        let say = |file: &str, text: &str| -> Vec<f32> {
            let wav = std::env::temp_dir().join(format!("zephyr-{}-{file}", std::process::id()));
            let done = std::process::Command::new("say")
                .args(["-v", "Samantha", "--data-format=LEI16@16000", "-o"])
                .arg(&wav)
                .arg(text)
                .status()
                .unwrap();
            assert!(done.success());
            let wave = sherpa_onnx::Wave::read(wav.to_str().unwrap()).unwrap();
            assert_eq!(wave.sample_rate(), RATE as i32);
            wave.samples().to_vec()
        };
        let began = Instant::now();
        let names = vec!["Grafana".to_string()];
        let mut ear = Ear::new(&dir, model, true, true, names).expect("the models load");
        println!("speech: loaded in {:?}, {} MB", began.elapsed(), memory());
        let one = say("one.wav", "Um, last spring we saw double charges at checkout. We rolled the change back in twenty minutes, and then, uh, we added a check on the order number in Grafana.");
        let two = say("two.wav", "There were no repeats in three months. What I took from it is to test what fails, and not only what works.");
        let quiet = vec![0.0f32; RATE];
        // Eight seconds read again, as while the owner speaks.
        let eight = &one[..one.len().min(RATE * 8)];
        let mut took: Vec<_> = (0..5)
            .map(|_| {
                let at = Instant::now();
                ear.read(eight);
                at.elapsed()
            })
            .collect();
        took.sort();
        println!("speech: {} s read in {:?}", eight.len() / RATE, took[2]);
        let (mut ums, mut slow, mut heard) = (0, Duration::ZERO, 0.0);
        for sound in [&quiet, &one, &quiet, &two, &quiet, &quiet] {
            for part in sound.chunks(RATE / 10) {
                let at = Instant::now();
                ums += usize::from(ear.hear(part));
                slow = slow.max(at.elapsed());
                heard += part.len() as f32 / RATE as f32;
            }
        }
        let facts = ear.done();
        println!("speech: {heard:.0} s heard, the longest wait {slow:?}, {} MB, {ums} told live, {facts:?}", memory());
        assert!((40..=60).contains(&facts.words), "{facts:?}");
        assert!(facts.fillers >= 1 && ums >= 1, "an um was not heard");
        assert!(took[2].as_secs_f32() < 2.0, "too slow to use: {took:?}");
    }

    #[cfg(target_os = "macos")]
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
