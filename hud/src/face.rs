//! Whether the owner's face is out of the camera's picture (docs/hud.md, "The coach"): said once it has
//! been for a while. `macos/face.swift` counts the faces in a picture every two seconds; nothing else
//! about them is asked, and no picture leaves that file. Only while the live meeting's own switch is
//! on, and in a real call only while the call itself has the camera on.

use crate::{lock, send, State, HUD};
use serde_json::json;
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// Pictures in a row without the face before it is said: about six seconds.
const OUT: u32 = 3;

/// Follows the pictures.
#[derive(Default)]
pub struct Frame {
    gone: u32,
    /// It was said, and is still so.
    pub said: bool,
}

impl Frame {
    /// The faces in the next picture (below 0: it could not be looked at); whether the owner is out
    /// of it now, said once until they are back.
    pub fn see(&mut self, faces: i32) -> bool {
        match faces {
            ..0 => return false,
            0 => self.gone += 1,
            _ => *self = Frame::default(),
        }
        let out = self.gone >= OUT && !self.said;
        self.said |= out;
        out
    }
}

static SEEN: Mutex<Option<Sender<i32>>> = Mutex::new(None);

#[cfg(target_os = "macos")]
mod platform {
    use super::{lock, SEEN};

    extern "C" {
        fn zephyr_face_allowed() -> i32;
        fn zephyr_face_ask();
        fn zephyr_face_shared() -> i32;
        fn zephyr_face_start(seen: extern "C" fn(i32)) -> i32;
        fn zephyr_face_stop();
        #[cfg(test)]
        pub fn zephyr_face_blank() -> i32;
    }

    extern "C" fn seen(faces: i32) {
        if let Some(to) = lock(&SEEN).as_ref() {
            let _ = to.send(faces);
        }
    }

    // SAFETY, all of these: they take nothing, or a plain function that lives as long as the program.
    pub fn allowed() -> i32 {
        unsafe { zephyr_face_allowed() }
    }
    pub fn ask() {
        unsafe { zephyr_face_ask() }
    }
    pub fn shared() -> bool {
        unsafe { zephyr_face_shared() == 1 }
    }
    pub fn start() -> bool {
        unsafe { zephyr_face_start(seen) == 0 }
    }
    pub fn stop() {
        unsafe { zephyr_face_stop() }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    pub fn allowed() -> i32 {
        1
    }
    pub fn ask() {}
    pub fn shared() -> bool {
        false
    }
    pub fn start() -> bool {
        false
    }
    pub fn stop() {}
}

/// The live meeting's switch was turned: `on` starts a thread that ends when it is off again.
pub fn watch(app: &AppHandle, on: bool) {
    if on {
        let app = app.clone();
        std::thread::spawn(move || follow(&app));
    }
}

/// One thread at a time has the camera.
static ONE: Mutex<()> = Mutex::new(());

fn follow(app: &AppHandle) {
    let _one = lock(&ONE);
    let state = app.state::<State>();
    let wanted = || *lock(&state.face);
    let (mut asked, mut told) = (false, false);
    while wanted() {
        // Alone in a practice the camera is this app's to turn on; in a call it follows the call.
        let alone = lock(&state.coach).alone;
        match platform::allowed() {
            2 if !asked => {
                asked = true;
                platform::ask();
            }
            0 if alone || platform::shared() => look(app, &wanted, alone),
            1 if !told => {
                told = true;
                send(app, HUD, "zephyr:voice", &json!({"why": "camera"}));
            }
            _ => {}
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

/// Looks for as long as it may.
fn look(app: &AppHandle, wanted: &dyn Fn() -> bool, alone: bool) {
    let (to, from) = channel();
    *lock(&SEEN) = Some(to);
    let mut frame = Frame::default();
    if platform::start() {
        // Half a second at a time, so that the camera is off as soon as the switch is.
        let mut still = 0;
        while wanted() && (alone || platform::shared()) {
            match from.recv_timeout(Duration::from_millis(500)) {
                Ok(faces) => {
                    still = 0;
                    let was = frame.said;
                    if frame.see(faces) {
                        send(app, HUD, "zephyr:voice", &json!({"note": "face"}));
                    } else if was && !frame.said {
                        send(app, HUD, "zephyr:voice", &json!({"gone": "face"}));
                    }
                }
                Err(RecvTimeoutError::Timeout) if still < 10 => still += 1,
                // The camera went away: another try after a moment.
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => break,
            }
        }
    }
    platform::stop();
    *lock(&SEEN) = None;
    if frame.said {
        send(app, HUD, "zephyr:voice", &json!({"gone": "face"}));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn out_of_the_picture_is_said_once_until_back() {
        let mut f = Frame::default();
        let said = |f: &mut Frame, all: &[i32]| all.iter().filter(|&&n| f.see(n)).count();
        assert_eq!(said(&mut f, &[1, 1, 0, 0, 1, 0, 0]), 0, "a glance away");
        assert_eq!(said(&mut f, &[0, 0, 0, 0]), 1);
        assert!(f.said, "for as long as it is so");
        assert!(!f.see(1) && !f.said, "and it ends");
        assert_eq!(said(&mut f, &[1, 0, -1, 0]), 0, "a picture not looked at");
        assert_eq!(said(&mut f, &[0]), 1);
        // Two people at one Mac are not counted.
        assert_eq!(said(&mut f, &[2, 2, 2]), 0);
    }

    /// The Swift code links and looks; the camera itself needs the owner's Mac.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_blank_picture_has_no_face() {
        // SAFETY: takes nothing and returns a number.
        assert_eq!(unsafe { platform::zephyr_face_blank() }, 0);
    }
}
