//! The owner's voice (docs/hud.md): how long they have talked without a break, whether they are heard
//! at all, and for the coach their "um"s. Only while a switch of the live meeting asks for it, and only
//! with earphones, since over speakers the other side would count too; a practice alone needs none.
//! `macos/mic.swift` turns each tenth of a second of sound into its level, which becomes "talking" or
//! not here; the sound itself comes along only for the coach's words, and goes to `speech.rs` in this
//! program. Nothing is written or sent: the page hears that it listens, why it does not, a note such
//! as "too quiet", and at the end the numbers.

use crate::speech::{self, Facts};
use crate::{lock, send, Coach, State, HUD};
use serde_json::json;
use std::collections::VecDeque;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// Talking this long without a break is said, once.
const LONG: f32 = 120.0;
/// A pause this long is a break: the other side's turn.
const PAUSE: f32 = 4.0;
/// Shorter talk than this was a word, not a turn.
const SAID: f32 = 3.0;
/// Louder than the room by this much, and than `FAINT`, is the owner's voice.
const ABOVE: f32 = 12.0;
const FAINT: f32 = -52.0;
/// The room is the quietest of this many of the last seconds: speech has gaps, a fan has none.
const ROOM: usize = 10;

/// Follows the levels, in dB below full scale.
#[derive(Default)]
pub struct Talk {
    /// The quietest level of each of the last seconds, the newest last, and how full that one is.
    room: VecDeque<f32>,
    second: f32,
    /// How long this turn has lasted, its pauses in it, and how long it has been quiet.
    turn: f32,
    quiet: f32,
    said: bool,
    /// The turn ended just now: the other side's begins.
    pub over: bool,
}

impl Talk {
    /// One stretch of sound; whether the owner has now talked for two minutes.
    pub fn hear(&mut self, level: f32, secs: f32) -> bool {
        if self.room.is_empty() || self.second >= 1.0 {
            self.room.push_back(level);
            self.second = 0.0;
            if self.room.len() > ROOM {
                self.room.pop_front();
            }
        }
        self.second += secs;
        if let Some(now) = self.room.back_mut() {
            *now = now.min(level);
        }
        let room = self.room.iter().copied().fold(0.0, f32::min);
        if level > FAINT && level > room + ABOVE {
            self.quiet = 0.0;
        } else {
            self.quiet += secs;
        }
        self.over = self.quiet >= PAUSE && self.turn >= PAUSE + SAID;
        if self.quiet >= PAUSE {
            self.turn = 0.0;
            self.said = false;
            return false;
        }
        self.turn += secs;
        let long = self.turn >= LONG && !self.said;
        self.said |= long;
        long
    }
}

/// Speech quieter than this is hard to hear on the other side; than `SILENT`, there is no microphone.
const LOW: f32 = -44.0;
const SILENT: f32 = -95.0;
/// So much under the owner's own voice so far is too quiet as well.
const UNDER: f32 = 12.0;
/// So much speech in a row that is too quiet is said, and then not again for so long.
const LOW_FOR: f32 = 3.0;
const AGAIN: f32 = 60.0;
/// Nothing at all for so long: muted at the microphone, or not the one that is worn.
const SILENT_FOR: f32 = 10.0;

/// Whether the owner can be heard.
#[derive(Default)]
pub struct Loud {
    room: VecDeque<f32>,
    second: f32,
    /// Seconds of speech just now, and the sum of its levels times their length.
    talk: f32,
    sum: f32,
    /// How loud the owner speaks when they are heard well.
    usual: Option<f32>,
    since: Option<f32>,
    /// How long nobody spoke: what was said before a longer gap is not counted with what comes after.
    gap: f32,
    silent: f32,
    /// That nothing is heard was said, and is still so.
    pub said: bool,
}

impl Loud {
    /// One stretch of sound; what is to be said about it: `quiet` or `nothing`.
    pub fn hear(&mut self, level: f32, secs: f32) -> Option<&'static str> {
        if let Some(t) = self.since.as_mut() {
            *t += secs;
        }
        self.gap += secs;
        if self.gap > 2.0 {
            (self.talk, self.sum) = (0.0, 0.0);
        }
        if level <= SILENT {
            self.silent += secs;
            let now = self.silent >= SILENT_FOR && !self.said;
            self.said |= now;
            return now.then_some("nothing");
        }
        (self.silent, self.said) = (0.0, false);
        if self.room.is_empty() || self.second >= 1.0 {
            self.room.push_back(level);
            self.second = 0.0;
            if self.room.len() > ROOM {
                self.room.pop_front();
            }
        }
        self.second += secs;
        if let Some(now) = self.room.back_mut() {
            *now = now.min(level);
        }
        let room = self.room.iter().copied().fold(0.0, f32::min);
        if level <= room + ABOVE {
            return None; // a gap between words, or nobody talks
        }
        self.gap = 0.0;
        self.talk += secs;
        self.sum += level * secs;
        if self.talk < LOW_FOR {
            return None;
        }
        let speech = self.sum / self.talk;
        let low = speech < LOW || self.usual.is_some_and(|u| speech < u - UNDER);
        if !low {
            // Up at once and down slowly, or getting quieter little by little would become usual.
            self.usual = Some(self.usual.map_or(speech, |u| {
                u + (speech - u) * if speech > u { 0.3 } else { 0.03 }
            }));
        }
        (self.talk, self.sum) = (0.0, 0.0);
        let now = low && self.since.is_none_or(|t| t >= AGAIN);
        if now {
            self.since = Some(0.0);
        }
        now.then_some("quiet")
    }
}

/// A tenth of a second of the microphone: its level, its length, and for the coach its sound.
type Sound = (f32, f32, Vec<f32>);

/// Where the sound goes while it listens. `None`: nobody listens, and what is late is dropped.
static HEARD: Mutex<Option<Sender<Sound>>> = Mutex::new(None);

#[cfg(target_os = "macos")]
mod platform {
    use super::{lock, HEARD};

    extern "C" {
        fn zephyr_mic_allowed() -> i32;
        fn zephyr_mic_ask();
        fn zephyr_mic_earphones() -> i32;
        fn zephyr_mic_start(words: i32, heard: extern "C" fn(f32, f32, *const f32, isize)) -> i32;
        fn zephyr_mic_stop();
        #[cfg(test)]
        pub fn zephyr_mic_level(samples: *const f32, count: usize) -> f32;
    }

    extern "C" fn heard(level: f32, secs: f32, sound: *const f32, count: isize) {
        if let Some(to) = lock(&HEARD).as_ref() {
            let sound = match usize::try_from(count) {
                // SAFETY: Swift's own buffer of `count` samples, there until this returns.
                Ok(n) if n > 0 && !sound.is_null() => {
                    unsafe { std::slice::from_raw_parts(sound, n) }.to_vec()
                }
                _ => vec![],
            };
            let _ = to.send((level, secs, sound));
        }
    }

    /// Why it cannot listen now, as the page calls it; `ask` while macOS waits for the owner.
    pub fn stopped_by(alone: bool) -> Option<&'static str> {
        // SAFETY: these take nothing and return a number.
        match unsafe { zephyr_mic_allowed() } {
            0 if alone || unsafe { zephyr_mic_earphones() } == 1 => None,
            0 => Some("speakers"),
            2 => Some("ask"),
            _ => Some("denied"),
        }
    }

    pub fn ask() {
        // SAFETY: takes nothing; macOS shows its own dialog.
        unsafe { zephyr_mic_ask() }
    }

    pub fn start(words: bool) -> bool {
        // SAFETY: `heard` is a plain function that lives as long as the program.
        unsafe { zephyr_mic_start(words.into(), heard) == 0 }
    }

    pub fn stop() {
        // SAFETY: takes nothing, and may be called when nothing listens.
        unsafe { zephyr_mic_stop() }
    }
}

/// Only a Mac listens; elsewhere the HUD is only developed.
#[cfg(not(target_os = "macos"))]
mod platform {
    pub fn stopped_by(_: bool) -> Option<&'static str> {
        Some("none")
    }
    pub fn ask() {}
    pub fn start(_: bool) -> bool {
        false
    }
    pub fn stop() {}
}

/// The live meeting's switch was turned: `on` starts a thread that ends when it is off again.
pub fn listen(app: &AppHandle, on: bool) {
    if !on {
        return; // the thread sees it within a moment
    }
    let app = app.clone();
    std::thread::spawn(move || follow(&app));
}

/// One thread at a time has the microphone.
static ONE: Mutex<()> = Mutex::new(());

/// What the thread that reads the words is given, in the order it happened.
#[derive(Debug, PartialEq)]
enum Heard {
    Sound(Vec<f32>),
    /// The switches: an "um" is told as it is said, and the text is kept until the end.
    Set {
        um: bool,
        texts: bool,
    },
    /// It stopped listening for a while.
    Rest,
}

/// What the reader is told of the switches: `was` is what it was told before.
fn orders(was: &mut Coach, now: &Coach) -> Vec<Heard> {
    let mut all = vec![];
    if now.rest && !was.rest {
        all.push(Heard::Rest);
    }
    if (now.um, now.texts) != (was.um, was.texts) {
        all.push(Heard::Set {
            um: now.um,
            texts: now.texts,
        });
    }
    *was = now.clone();
    all
}

/// The coach's words, read on a thread of their own: a reading takes longer than a tenth of a second.
struct Reading {
    to: Sender<Heard>,
    done: std::thread::JoinHandle<Option<Facts>>,
}

/// Starts reading, if the model is on this Mac.
fn read(app: &AppHandle, coach: &Coach) -> Option<Reading> {
    let (dir, model) = speech::ready(app)?;
    let (to, from) = channel::<Heard>();
    let (app, coach) = (app.clone(), coach.clone());
    let done = std::thread::spawn(move || {
        let mut ear = speech::Ear::new(&dir, model, coach.um, coach.texts, coach.names)?;
        let mut next = from.recv().ok();
        while let Some(heard) = next.take() {
            match heard {
                Heard::Sound(mut sound) => {
                    // What came while it was reading, all at once, up to the next turn of a switch.
                    loop {
                        match from.try_recv() {
                            Ok(Heard::Sound(more)) => sound.extend(more),
                            other => {
                                next = other.ok();
                                break;
                            }
                        }
                    }
                    for _ in 0..ear.hear(&sound) {
                        send(&app, HUD, "zephyr:voice", &json!({"note": "um"}));
                    }
                }
                Heard::Set { um, texts } => ear.set(um, texts),
                Heard::Rest => ear.rest(),
            }
            next = next.or_else(|| from.recv().ok());
        }
        Some(ear.done())
    });
    Some(Reading { to, done })
}

#[derive(Debug, PartialEq)]
enum Next {
    Listen,
    /// The key turned the coach off: the microphone is closed, and what was counted waits for the end.
    Wait,
    End,
}

fn next(live: bool, mic: bool, reading: bool) -> Next {
    match (live, mic) {
        (true, true) => Next::Listen,
        (true, false) if reading => Next::Wait,
        _ => Next::End,
    }
}

fn follow(app: &AppHandle) {
    let _one = lock(&ONE);
    let state = app.state::<State>();
    // The other way round than they are set (`main.rs`): at the end of a meeting its switches go off
    // too, which is not the owner turning them.
    let now = || {
        let coach = lock(&state.coach).clone();
        let mic = *lock(&state.mic);
        (coach, mic, *lock(&state.live))
    };
    let tell = |what: serde_json::Value| send(app, HUD, "zephyr:voice", &what);
    let mut talk = Talk::default();
    let mut loud = Loud::default();
    let mut reading: Option<Reading> = None;
    let mut told_reader = Coach::default();
    let mut missed = false;
    let mut from: Option<Receiver<Sound>> = None;
    // Whether the microphone was started for its sound too, and how long nothing came from it.
    let mut words = false;
    let mut still = 0.0;
    let mut asked = false;
    let mut told: Option<&str> = None;
    let mut looked: Option<Instant> = None;
    loop {
        let (mut coach, mic, live) = now();
        let next = next(live, mic, reading.is_some());
        if next == Next::End {
            break;
        }
        coach.rest |= next == Next::Wait;
        if !coach.words {
            // Turned off in the call: what was read so far is dropped unseen.
            reading = None;
        } else if let Some(r) = &reading {
            for order in orders(&mut told_reader, &coach) {
                let _ = r.to.send(order);
            }
        } else if !missed && !coach.rest {
            reading = read(app, &coach);
            told_reader = coach.clone();
            missed = reading.is_none();
            if missed {
                tell(json!({"why": "model"}));
            }
        }
        if next == Next::Wait {
            if from.take().is_some() {
                hush();
                tell(json!({"on": false}));
            }
            (told, looked) = (None, None);
            std::thread::sleep(Duration::from_millis(100));
            continue;
        }
        let sound = reading.is_some() && !coach.rest;
        if from.is_some() && words != sound {
            hush();
            (from, looked) = (None, None);
        }
        // Earphones go in and out, and the owner may answer macOS late: looked at every 2 seconds.
        if looked.is_none_or(|at| at.elapsed() >= Duration::from_secs(2)) {
            looked = Some(Instant::now());
            let mut why = platform::stopped_by(coach.alone);
            if why == Some("ask") && !asked {
                asked = true;
                platform::ask();
            }
            if why.is_none() && from.is_none() {
                let (to, new) = channel();
                *lock(&HEARD) = Some(to);
                if platform::start(sound) {
                    (from, words, still) = (Some(new), sound, 0.0);
                    talk = Talk::default();
                    told = None;
                    tell(json!({"on": true}));
                } else {
                    hush();
                    why = Some("none");
                }
            }
            if let Some(why) = why {
                if from.take().is_some() || told != Some(why) {
                    hush();
                    told = Some(why);
                    loud = Loud::default();
                    tell(json!({"on": false, "why": why}));
                }
            }
        }
        let Some(sounds) = from.as_ref() else {
            std::thread::sleep(Duration::from_millis(300));
            continue;
        };
        // Half a second at a time, so that the microphone is off as soon as the switch is.
        const MOMENT: f32 = 0.5;
        let (level, secs, sound) = match sounds.recv_timeout(Duration::from_secs_f32(MOMENT)) {
            Ok(got) => {
                still = 0.0;
                got
            }
            Err(_) => {
                still += MOMENT;
                (-100.0, MOMENT, vec![])
            }
        };
        if talk.hear(level, secs) {
            tell(json!({"long": true}));
        }
        if talk.over {
            tell(json!({"turn": true}));
        }
        let was = loud.said;
        if let Some(note) = loud.hear(level, secs) {
            tell(json!({"note": note}));
        }
        if was && !loud.said {
            tell(json!({"gone": "nothing"}));
        }
        if let Some(r) = reading.as_ref().filter(|_| !sound.is_empty()) {
            let _ = r.to.send(Heard::Sound(sound));
        }
        // Another microphone was chosen and the engine went quiet: started again.
        if still >= 3.0 {
            hush();
            (from, looked) = (None, None);
        }
    }
    hush();
    tell(json!({"on": false}));
    // The call is over: the last words are read, and the numbers go to the page.
    if let Some(Reading { to, done }) = reading {
        drop(to);
        if let Ok(Some(facts)) = done.join() {
            tell(json!({"facts": facts}));
        }
    }
}

fn hush() {
    platform::stop();
    *lock(&HEARD) = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROOM_DB: f32 = -62.0;

    /// Hears `secs` of talk: words with a gap every 0.8 s, over the room.
    fn talk(t: &mut Talk, secs: f32) -> usize {
        (0..(secs * 10.0) as usize)
            .filter(|i| {
                let level = if i % 8 == 7 { ROOM_DB } else { -28.0 };
                t.hear(level, 0.1)
            })
            .count()
    }

    fn hush(t: &mut Talk, level: f32, secs: f32) -> usize {
        (0..(secs * 10.0) as usize)
            .filter(|_| t.hear(level, 0.1))
            .count()
    }

    #[test]
    fn two_minutes_without_a_break_are_said_once() {
        let mut t = Talk::default();
        hush(&mut t, ROOM_DB, 3.0);
        assert_eq!(talk(&mut t, 110.0), 0);
        assert_eq!(talk(&mut t, 15.0), 1);
        assert_eq!(talk(&mut t, 200.0), 0, "once a turn");
        // A breath is no break, the other side's turn is.
        hush(&mut t, ROOM_DB, 5.0);
        assert_eq!(talk(&mut t, 60.0), 0);
        hush(&mut t, ROOM_DB, 2.0);
        assert_eq!(talk(&mut t, 65.0), 1);
    }

    #[test]
    fn a_turn_is_over_once_after_a_pause() {
        let mut t = Talk::default();
        let over = |t: &mut Talk, level: f32, secs: f32| {
            (0..(secs * 10.0) as usize)
                .filter(|i| {
                    t.hear(if i % 8 == 7 { ROOM_DB } else { level }, 0.1);
                    t.over
                })
                .count()
        };
        assert_eq!(over(&mut t, ROOM_DB, 10.0), 0, "nobody spoke");
        assert_eq!(over(&mut t, -28.0, 20.0), 0);
        assert_eq!(over(&mut t, ROOM_DB, 30.0), 1);
        assert_eq!(over(&mut t, -28.0, 1.0), 0);
        assert_eq!(over(&mut t, ROOM_DB, 10.0), 0, "a yes is no turn");
    }

    #[test]
    fn a_break_starts_over_and_a_room_is_no_voice() {
        let mut t = Talk::default();
        for _ in 0..5 {
            assert_eq!(talk(&mut t, 100.0), 0);
            assert_eq!(hush(&mut t, ROOM_DB, 6.0), 0);
        }
        // A fan that starts: loud, but with no gaps, so it becomes the room.
        assert_eq!(hush(&mut t, -35.0, 300.0), 0);
        // Very quiet sounds in a silent room, such as the other side in the earphones.
        let mut t = Talk::default();
        for i in 0..3000 {
            let level = if i % 8 == 7 { -95.0 } else { -60.0 };
            assert!(!t.hear(level, 0.1));
        }
    }

    #[test]
    fn too_quiet_and_nothing_at_all_are_said() {
        let mut l = Loud::default();
        // Words at `level` with gaps, over a quiet room.
        let speak = |l: &mut Loud, level: f32, secs: f32| -> Vec<&str> {
            (0..(secs * 10.0) as usize)
                .filter_map(|i| l.hear(if i % 8 == 7 { -75.0 } else { level }, 0.1))
                .collect()
        };
        assert!(speak(&mut l, -28.0, 60.0).is_empty());
        assert_eq!(speak(&mut l, -52.0, 40.0), ["quiet"], "once a minute");
        assert_eq!(speak(&mut l, -52.0, 40.0), ["quiet"]);
        // Loud enough for another voice, but not for this one.
        assert!(speak(&mut l, -30.0, 60.0).is_empty());
        assert_eq!(speak(&mut l, -43.0, 10.0), ["quiet"]);
        // Two quiet seconds, a long gap, then a good voice: that voice is not blamed for them.
        let mut again = Loud::default();
        assert!(speak(&mut again, -28.0, 60.0).is_empty());
        assert!(speak(&mut again, -60.0, 2.0).is_empty());
        for _ in 0..50 {
            again.hear(-75.0, 0.1);
        }
        assert!(speak(&mut again, -28.0, 20.0).is_empty());
        // The room alone is nobody.
        let silence = |l: &mut Loud, level: f32, secs: f32| -> Vec<&str> {
            (0..(secs * 10.0) as usize)
                .filter_map(|_| l.hear(level, 0.1))
                .collect()
        };
        assert!(silence(&mut l, -70.0, 300.0).is_empty());
        assert!(silence(&mut l, -100.0, 9.0).is_empty());
        assert_eq!(silence(&mut l, -100.0, 600.0), ["nothing"], "once");
        // It is so until something is heard, and then it may be said again.
        assert!(l.said);
        assert!(silence(&mut l, -70.0, 1.0).is_empty() && !l.said);
        assert_eq!(silence(&mut l, -100.0, 20.0), ["nothing"]);
    }

    #[test]
    fn the_reader_hears_of_each_switch_while_it_reads() {
        let words = |um, texts, rest| Coach {
            um,
            texts,
            rest,
            words: true,
            ..Default::default()
        };
        let mut was = words(true, false, false);
        let set = |um, texts| Heard::Set { um, texts };
        for (now, want) in [
            (words(true, false, false), vec![]),
            (words(true, true, false), vec![set(true, true)]), // their yes
            (words(true, false, false), vec![set(true, false)]),
            (words(false, false, false), vec![set(false, false)]),
            (words(false, false, true), vec![Heard::Rest]),
            (words(false, false, true), vec![]),
            (words(false, true, false), vec![set(false, true)]),
        ] {
            assert_eq!(orders(&mut was, &now), want, "{now:?}");
        }
    }

    #[test]
    fn the_key_closes_the_microphone_and_the_count_waits_for_the_end() {
        assert_eq!(next(true, true, false), Next::Listen);
        assert_eq!(next(true, false, true), Next::Wait);
        assert_eq!(next(true, false, false), Next::End, "nothing was counted");
        assert_eq!(next(false, true, true), Next::End, "the meeting is over");
        assert_eq!(next(false, false, true), Next::End);
    }

    /// The Swift code links and measures; the microphone itself needs the owner's Mac.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_level_is_measured() {
        let level = |v: f32| {
            let samples = [v, -v].repeat(2400);
            // SAFETY: the pointer and the count are the slice's own.
            unsafe { platform::zephyr_mic_level(samples.as_ptr(), samples.len()) }
        };
        assert!(level(1.0).abs() < 0.1);
        assert!((level(0.1) + 20.0).abs() < 0.1);
        assert!(level(0.0) <= -99.0);
        assert!(
            platform::stopped_by(false).is_some(),
            "nobody wears earphones here"
        );
    }
}
