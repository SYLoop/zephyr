//! How long the owner has talked without a break (docs/hud.md): the HUD says so after two minutes.
//! Only while the live meeting's own switch is on, and only with earphones, since over speakers the
//! other side would count too. `macos/mic.swift` turns each tenth of a second of sound into its level;
//! here a level becomes "talking" or not, and nothing of either is kept, written or sent. The page
//! hears only that it listens, why it does not, and that two minutes have passed.

use crate::{lock, send, State, HUD};
use serde_json::json;
use std::collections::VecDeque;
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// Talking this long without a break is said, once.
const LONG: f32 = 120.0;
/// A pause this long is a break: the other side's turn.
const PAUSE: f32 = 4.0;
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

/// Where the levels go while it listens. `None`: nobody listens, and a late one is dropped.
static HEARD: Mutex<Option<Sender<(f32, f32)>>> = Mutex::new(None);

#[cfg(target_os = "macos")]
mod platform {
    use super::{lock, HEARD};

    extern "C" {
        fn zephyr_mic_allowed() -> i32;
        fn zephyr_mic_ask();
        fn zephyr_mic_earphones() -> i32;
        fn zephyr_mic_start(heard: extern "C" fn(f32, f32)) -> i32;
        fn zephyr_mic_stop();
        #[cfg(test)]
        pub fn zephyr_mic_level(samples: *const f32, count: usize) -> f32;
    }

    extern "C" fn heard(level: f32, secs: f32) {
        if let Some(to) = lock(&HEARD).as_ref() {
            let _ = to.send((level, secs));
        }
    }

    /// Why it cannot listen now, as the page calls it; `ask` while macOS waits for the owner.
    pub fn stopped_by() -> Option<&'static str> {
        // SAFETY: these take nothing and return a number.
        match unsafe { zephyr_mic_allowed() } {
            0 if unsafe { zephyr_mic_earphones() } == 1 => None,
            0 => Some("speakers"),
            2 => Some("ask"),
            _ => Some("denied"),
        }
    }

    pub fn ask() {
        // SAFETY: takes nothing; macOS shows its own dialog.
        unsafe { zephyr_mic_ask() }
    }

    pub fn start() -> bool {
        // SAFETY: `heard` is a plain function that lives as long as the program.
        unsafe { zephyr_mic_start(heard) == 0 }
    }

    pub fn stop() {
        // SAFETY: takes nothing, and may be called when nothing listens.
        unsafe { zephyr_mic_stop() }
    }
}

/// Only a Mac listens; elsewhere the HUD is only developed.
#[cfg(not(target_os = "macos"))]
mod platform {
    pub fn stopped_by() -> Option<&'static str> {
        Some("none")
    }
    pub fn ask() {}
    pub fn start() -> bool {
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

fn follow(app: &AppHandle) {
    let _one = lock(&ONE);
    let wanted = || *lock(&app.state::<State>().mic);
    let tell = |what: serde_json::Value| send(app, HUD, "zephyr:voice", &what);
    let mut talk = Talk::default();
    let mut from: Option<Receiver<(f32, f32)>> = None;
    let mut asked = false;
    let mut told: Option<&str> = None;
    let mut looked: Option<Instant> = None;
    while wanted() {
        // Earphones go in and out, and the owner may answer macOS late: looked at every 2 seconds.
        if looked.is_none_or(|at| at.elapsed() >= Duration::from_secs(2)) {
            looked = Some(Instant::now());
            let mut why = platform::stopped_by();
            if why == Some("ask") && !asked {
                asked = true;
                platform::ask();
            }
            if why.is_none() && from.is_none() {
                let (to, new) = channel();
                *lock(&HEARD) = Some(to);
                if platform::start() {
                    from = Some(new);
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
                    tell(json!({"on": false, "why": why}));
                }
            }
        }
        match from
            .as_ref()
            .map(|f| f.recv_timeout(Duration::from_secs(3)))
        {
            Some(Ok((level, secs))) => {
                if talk.hear(level, secs) {
                    tell(json!({"long": true}));
                }
            }
            // Another microphone was chosen and the engine went quiet: started again.
            Some(Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected)) => {
                hush();
                from = None;
                looked = None;
            }
            None => std::thread::sleep(Duration::from_millis(300)),
        }
    }
    hush();
    tell(json!({"on": false}));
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
        assert!(platform::stopped_by().is_some(), "nobody allowed it here");
    }
}
