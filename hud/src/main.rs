//! Zephyr HUD (M1, docs/hud.md): what the meeting helper shows over a call or an editor. Two
//! windows: the HUD itself, a transparent one as wide as the screen that shows the web app's
//! `/hud.html` (the pill in the menu bar, two lines, a card) and takes neither the focus nor a
//! click; and an ordinary one for the web app, where the owner signs in, prepares and wraps up.
//!
//! On macOS the HUD is a non-activating panel (tauri-nspanel) above the menu bar, over a
//! full-screen call, on every Space. Its keys are global shortcuts the core passes to the page as
//! DOM events (`zephyr:key`, with the key's press and its release), so the remote page needs no IPC
//! at all; it is granted none. What a page has to say leaves as a navigation the core cancels
//! (`page.js`): a signature asked of the HUD's own key (`key.rs`), or what the HUD shows (`Say`).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod face;
mod key;
// Elsewhere it is only tested: nobody listens there.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod speech;
mod voice;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// The HUD's window, and the web app's.
const HUD: &str = "hud";
const APP: &str = "app";
/// As far down as the HUD ever draws: the card beside the code.
const HUD_HEIGHT: f64 = 640.0;
/// The menu bar where the system does not say.
const BAR: f64 = 24.0;

/// The HUD's keys: what the page calls them, `hud.json`'s name for each and the default. Option
/// with Space alone is taken by launchers and assistants (Muse on the owner's Mac).
const KEYS: [(&str, &str, &str); 8] = [
    ("space", "stuck_key", "Alt+Shift+Space"),
    ("hide", "toggle_key", "Alt+Shift+KeyH"),
    ("help", "help_key", "Alt+Shift+Slash"),
    ("mark", "mark_key", "Alt+Shift+KeyM"),
    ("pin", "pin_key", "Alt+Shift+KeyG"),
    ("back", "back_key", "Alt+Shift+KeyB"),
    // The coach's notes, off and on again.
    ("coach", "coach_key", "Alt+Shift+KeyC"),
    // Asks first; the same key again ends it.
    ("finish", "end_key", "Alt+Shift+Digit0"),
];
/// The first two always work; the rest are the owner's editor's again when no meeting is live, and
/// in a real test without approved aids.
const ALWAYS: usize = 2;
/// The keys 1 to 9 with Option and Shift: taken only while the HUD shows its list, to pick from it.
const NUMBERS: std::ops::RangeInclusive<u8> = 1..=9;
/// What the menu does to the HUD, as the page calls it, while a meeting is live.
const MENU: [(&str, &str); 6] = [
    ("space", "Next line"),
    ("back", "One back"),
    ("help", "Words to say"),
    ("mark", "Mark this moment"),
    ("pin", "Keep the list open, or fold the rest"),
    ("end", "End the call"),
];

/// `hud.json` in the app's config folder, all optional: `url`, the web app (`https://<host>/`;
/// unset: the probe page), and a shortcut for each of `KEYS`.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Config {
    url: Option<String>,
    /// `v2` for the older of the two speech models (`speech.rs`).
    speech_model: Option<String>,
    #[serde(flatten)]
    rest: serde_json::Map<String, serde_json::Value>,
}

impl Config {
    fn key(&self, n: usize) -> Shortcut {
        let (_, name, default) = KEYS[n];
        (self.rest.get(name).and_then(|v| v.as_str()))
            .and_then(|text| text.parse().ok())
            .unwrap_or_else(|| default.parse().expect("default shortcut"))
    }
}

/// Where the owner left the web app's window, kept between starts (`hud-state.json`).
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
struct Place {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

/// What the HUD's page says (`hud.js`, `core`): only what it names, each part optional.
#[derive(Deserialize, Default, Debug)]
#[serde(default)]
struct Say {
    /// It started, or a minute passed: place the window and tell it the screen.
    ready: bool,
    /// Bring the web app's window up: `app`, `signin` or `wrap` (with the meeting's `id`).
    open: Option<String>,
    id: Option<i64>,
    /// Whether a meeting is live that has more than a clock: its keys work.
    live: Option<bool>,
    /// Whether its list is up: the keys 1 to 9 pick from it.
    numbers: Option<bool>,
    /// Whether it is typed into: the question, in two or three words.
    #[serde(rename = "type")]
    typing: Option<bool>,
    /// Whether the owner hid it: the web app's window says so.
    hidden: Option<bool>,
    /// Whether a switch of the live meeting needs the microphone (`voice.rs`).
    mic: Option<bool>,
    /// What of the coach is on (docs/hud.md, "The coach").
    coach: Option<Coach>,
}

/// The coach's switches in the live meeting, as the page says them.
#[derive(Deserialize, Default, Debug, Clone, PartialEq)]
#[serde(default)]
struct Coach {
    /// An "um" is told as it is said.
    um: bool,
    /// The owner's words are read, for the numbers after; and `texts`, kept until the end for a model.
    words: bool,
    texts: bool,
    face: bool,
    /// The owner turned the notes off with the key: nothing is heard or counted until they are back.
    rest: bool,
    /// A practice: nobody else is heard, so no earphones are needed, and the camera is this app's.
    alone: bool,
    /// The company's and the stories' names, to be written right.
    names: Vec<String>,
}

/// What the web app's window says, on the owner's press: `{"speech": "get"}`.
#[derive(Deserialize, Default, Debug)]
#[serde(default)]
struct Press {
    speech: Option<String>,
}

#[derive(Default)]
struct State {
    /// What `Say` last said of each.
    live: Mutex<bool>,
    numbers: Mutex<bool>,
    typing: Mutex<bool>,
    hidden: Mutex<bool>,
    mic: Mutex<bool>,
    face: Mutex<bool>,
    coach: Mutex<Coach>,
    /// The menu's items that need a live meeting.
    menu: Mutex<Vec<MenuItem<tauri::Wry>>>,
    /// The screen as the HUD's page was last told.
    screen: Mutex<serde_json::Value>,
}

fn config_dir(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

fn load_config(app: &AppHandle) -> Config {
    config_dir(app)
        .and_then(|d| std::fs::read_to_string(d.join("hud.json")).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn load_place(app: &AppHandle) -> Place {
    let read = || {
        let s = std::fs::read_to_string(config_dir(app)?.join("hud-state.json")).ok()?;
        let p: Place = serde_json::from_str(&s).ok()?;
        (p.w >= 400.0 && p.h >= 400.0).then_some(p)
    };
    // First start: beside the call, not under it.
    let p = read().unwrap_or(Place {
        x: 60.0,
        y: 80.0,
        w: 560.0,
        h: 820.0,
    });
    match area(app, p) {
        Some(area) => fit(p, area),
        None => p,
    }
}

/// The part of a screen a window may use, without the menu bar and the Dock: of the screen `p`
/// begins on, else of the main one.
fn area(app: &AppHandle, p: Place) -> Option<Place> {
    let of = |m: &tauri::Monitor| {
        let (scale, r) = (m.scale_factor(), m.work_area());
        let (at, size) = (
            r.position.to_logical::<f64>(scale),
            r.size.to_logical::<f64>(scale),
        );
        Place {
            x: at.x,
            y: at.y,
            w: size.width,
            h: size.height,
        }
    };
    let all: Vec<Place> = app.available_monitors().ok()?.iter().map(of).collect();
    let on = |a: &Place| {
        (a.x..a.x + a.w).contains(&(p.x + 20.0)) && (a.y - 60.0..a.y + a.h).contains(&p.y)
    };
    let main = || app.primary_monitor().ok().flatten().as_ref().map(of);
    all.iter().copied().find(on).or_else(main)
}

/// Room for the title bar, which a window's own size leaves out.
const TITLE: f64 = 40.0;

/// `p` moved and, only if it must be, made smaller, so all of it is inside `area`.
fn fit(p: Place, area: Place) -> Place {
    let w = p.w.min(area.w);
    let h = p.h.min(area.h - TITLE);
    Place {
        x: p.x.min(area.x + area.w - w).max(area.x),
        y: p.y.min(area.y + area.h - TITLE - h).max(area.y),
        w,
        h,
    }
}

fn save_place(app: &AppHandle) {
    let (Some(w), Some(dir)) = (app.get_webview_window(APP), config_dir(app)) else {
        return;
    };
    let (Ok(pos), Ok(size), Ok(scale)) = (w.outer_position(), w.inner_size(), w.scale_factor())
    else {
        return;
    };
    let pos = pos.to_logical::<f64>(scale);
    let size = size.to_logical::<f64>(scale);
    let p = Place {
        x: pos.x,
        y: pos.y,
        w: size.width,
        h: size.height,
    };
    if let Ok(s) = serde_json::to_string(&p) {
        let _ = std::fs::write(dir.join("hud-state.json"), s);
    }
}

/// The configured server: `https://` anywhere, or plain `http://` on this machine for a test.
fn server(cfg: &Config) -> Option<Url> {
    let url: Url = cfg.url.as_deref()?.trim().parse().ok()?;
    let host = url.host_str()?;
    let local = url.scheme() == "http" && matches!(host, "127.0.0.1" | "localhost");
    (url.scheme() == "https" || local).then_some(url)
}

/// The web app at its Meetings screen, or at one meeting; the probe page without a server.
fn app_url(server: Option<&Url>, meeting: Option<i64>) -> WebviewUrl {
    match server.cloned() {
        Some(mut url) => {
            match meeting {
                Some(id) => url.set_fragment(Some(&format!("meeting/{id}"))),
                None if url.fragment().is_none() => url.set_fragment(Some("meeting")),
                None => {}
            }
            WebviewUrl::External(url)
        }
        None => WebviewUrl::App("index.html".into()),
    }
}

fn hud_url(server: &Url) -> WebviewUrl {
    let mut url = server.clone();
    url.set_path("/hud.html");
    url.set_query(None);
    url.set_fragment(None);
    WebviewUrl::External(url)
}

/// What a page may do with an address (`guard`).
#[derive(Debug, PartialEq)]
enum Go {
    /// The server's own pages and the bundled probe page load here.
    Here,
    /// The page asks for a signature.
    Key(String),
    /// The HUD's page says something (`Say`).
    Ui(String),
    /// A link elsewhere opens in the owner's browser or mail app.
    Out,
    No,
}

fn admit(server: Option<&Url>, to: &Url) -> Go {
    if server.is_some_and(|s| s.origin() == to.origin()) {
        return Go::Here;
    }
    let query = || to.query().unwrap_or("").to_string();
    match (to.scheme(), to.host_str()) {
        ("tauri" | "about", _) => Go::Here,
        ("zephyr-hud", Some("key")) => Go::Key(query()),
        ("zephyr-hud", Some("ui")) => Go::Ui(query()),
        ("mailto" | "https", _) => Go::Out,
        _ => Go::No,
    }
}

/// Hands `url` to the system. Its scheme was checked; it goes as one argument, through no shell.
fn open_outside(url: &Url) {
    let program = match cfg!(target_os = "macos") {
        true => "/usr/bin/open",
        false => "xdg-open",
    };
    if let Ok(mut child) = std::process::Command::new(program)
        .arg(url.as_str())
        .spawn()
    {
        std::thread::spawn(move || child.wait());
    }
}

fn message<T: serde::de::DeserializeOwned>(query: &str) -> Option<T> {
    let text = percent_encoding::percent_decode_str(query).decode_utf8_lossy();
    serde_json::from_str(&text).ok()
}

/// Whether window `label` shows a page of `server` now.
fn ours(app: &AppHandle, label: &str, server: &Url) -> bool {
    app.get_webview_window(label)
        .is_some_and(|w| w.url().is_ok_and(|u| u.origin() == server.origin()))
}

/// Answers the page's request for a signature, off the main thread: the owner's finger may take
/// its time. Only for the page of the configured server, as the window shows it now.
fn sign(
    app: &AppHandle,
    label: &'static str,
    keys: Arc<key::Authenticator>,
    server: &Url,
    query: &str,
) {
    let Some(ask) = message::<key::Ask>(query) else {
        return;
    };
    let (app, server) = (app.clone(), server.clone());
    std::thread::spawn(move || {
        let (Some(host), true) = (server.host_str(), ours(&app, label, &server)) else {
            return;
        };
        let (result, error) = match keys.answer(host, &ask) {
            Ok(value) => (value, serde_json::Value::Null),
            Err(why) => (serde_json::Value::Null, why.into()),
        };
        if let Some(w) = app
            .get_webview_window(label)
            .filter(|_| ours(&app, label, &server))
        {
            let _ = w.eval(format!(
                "window.zephyrHud && window.zephyrHud.answer({}, {result}, {error})",
                ask.id
            ));
        }
    });
}

/// What each of the two windows gets: the page's side of the key, and the rule for addresses.
fn guard(
    app: &AppHandle,
    label: &'static str,
    server: Option<Url>,
) -> (String, impl Fn(&Url) -> bool + Send + 'static) {
    // The key signs for https servers alone, as the daemon requires.
    let origin = (server.as_ref())
        .map(|s| s.origin().ascii_serialization())
        .unwrap_or_default();
    let script = include_str!("page.js").replace("__ORIGIN__", &origin);
    let dir = config_dir(app).unwrap_or_default();
    let (app, keys) = (app.clone(), Arc::new(key::Authenticator::new(&dir)));
    let rule = move |to: &Url| match admit(server.as_ref(), to) {
        Go::Here => true,
        Go::Key(query) => {
            // Only the web app's window signs anything in or off.
            let https = server.as_ref().filter(|s| s.scheme() == "https");
            if let Some(server) = https.filter(|_| label == APP) {
                sign(&app, label, keys.clone(), server, &query);
            }
            false
        }
        Go::Ui(query) => {
            if let (APP, Some(server), Some(press)) = (label, &server, message::<Press>(&query)) {
                if press.speech.as_deref() == Some("get") {
                    let (app, server) = (app.clone(), server.clone());
                    std::thread::spawn(move || {
                        if ours(&app, APP, &server) {
                            speech::get(&app);
                        }
                    });
                }
            }
            if let (HUD, Some(server), Some(say)) = (label, &server, message::<Say>(&query)) {
                // Not from inside the web view's own callback, which waits for this answer.
                let (app, server) = (app.clone(), server.clone());
                std::thread::spawn(move || heard(&app, &server, say));
            }
            false
        }
        Go::Out => {
            if label == APP {
                open_outside(to);
            }
            false
        }
        Go::No => false,
    };
    (script, rule)
}

/// Does what the HUD's page said.
fn heard(app: &AppHandle, server: &Url, say: Say) {
    if !ours(app, HUD, server) {
        return;
    }
    if say.ready {
        let main = app.clone();
        let _ = app.run_on_main_thread(move || place_hud(&main));
    }
    if let Some(open) = &say.open {
        let meeting = say.id.filter(|_| open == "wrap");
        let (main, server) = (app.clone(), server.clone());
        let _ = app.run_on_main_thread(move || open_app(&main, Some(&server), meeting));
    }
    let state = app.state::<State>();
    let turn = |now: Option<bool>, kept: &Mutex<bool>, act: fn(&AppHandle, bool)| {
        let Some(on) = now else { return };
        if std::mem::replace(&mut *lock(kept), on) != on {
            let main = app.clone();
            let _ = app.run_on_main_thread(move || act(&main, on));
        }
    };
    turn(say.live, &state.live, meeting_keys);
    turn(say.numbers, &state.numbers, number_keys);
    turn(say.typing, &state.typing, type_into);
    turn(say.hidden, &state.hidden, |app, _| tell_hidden(app));
    // What it is on for comes before the microphone, and whether a meeting is live before both: the
    // threads read them the other way round (`voice.rs`).
    if let Some(coach) = &say.coach {
        *lock(&state.coach) = coach.clone();
    }
    turn(say.coach.map(|c| c.face), &state.face, face::watch);
    turn(say.mic, &state.mic, voice::listen);
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Tells the web app's window whether the HUD is hidden, as it changes and as a page loads there.
fn tell_hidden(app: &AppHandle) {
    let hidden = *lock(&app.state::<State>().hidden);
    send(
        app,
        APP,
        "zephyr:hud",
        &serde_json::json!({"hidden": hidden}),
    );
}

/// The keys 1 to 9, taken as the HUD's list comes up and given back as it goes.
fn number_keys(app: &AppHandle, on: bool) {
    for n in NUMBERS {
        let key: Shortcut = format!("Alt+Shift+Digit{n}").parse().expect("a number key");
        let keys = app.global_shortcut();
        let done = match on {
            true => keys.on_shortcut(key, move |app, _, e| {
                tell_key(app, &n.to_string(), e.state() == ShortcutState::Pressed);
            }),
            false => keys.unregister(key),
        };
        if let (true, Err(e)) = (on, done) {
            eprintln!("zephyr hud: Option+Shift+{n} is not ours: {e}");
        }
    }
}

/// Lets the HUD be typed into, or no longer: the panel takes the keyboard without making this the
/// front app, so the call stays where it is and gets the keyboard back after.
fn type_into(app: &AppHandle, on: bool) {
    #[cfg(target_os = "macos")]
    {
        use tauri_nspanel::ManagerExt;
        if let Ok(panel) = app.get_webview_panel(HUD) {
            match on {
                true => {
                    panel.make_key_window();
                    if let Some(w) = app.get_webview_window(HUD) {
                        let page: &tauri::Webview = w.as_ref();
                        let _ = page.set_focus();
                    }
                }
                false => {
                    panel.resign_key_window();
                    // Out and in again: the front app's own window is the one typed into.
                    panel.hide();
                    panel.show();
                }
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(w) = app.get_webview_window(HUD).filter(|_| on) {
        let _ = w.set_focus();
    }
}

#[cfg(target_os = "macos")]
mod panel {
    use tauri_nspanel::tauri_panel;
    // It may be the key window, but only when the page asks (`type_into`): it takes no clicks, and
    // everything else keeps the call's caret where it is.
    tauri_panel! {
        panel!(HudPanel {
            config: {
                can_become_key_window: true,
                can_become_main_window: false,
                is_floating_panel: true
            }
        })
    }
}

/// The HUD's window: transparent, above everything, deaf to the pointer.
fn make_hud(app: &AppHandle, server: &Url) -> tauri::Result<()> {
    let (script, rule) = guard(app, HUD, Some(server.clone()));
    // The page knows the screen before it draws: told only later, its first pill is off its place.
    let script = format!("window.zephyrScreen = {};\n{script}", screen());
    let url = hud_url(server);
    let size = LogicalSize::new(1200.0, HUD_HEIGHT);
    #[cfg(target_os = "macos")]
    {
        use tauri_nspanel::{CollectionBehavior, PanelBuilder, PanelLevel, StyleMask};
        let panel = PanelBuilder::<_, panel::HudPanel>::new(app, HUD)
            .url(url)
            .title("Zephyr HUD")
            .size(tauri::Size::Logical(size))
            // One above the menu bar, whose middle holds the pill.
            .level(PanelLevel::Status)
            .floating(true)
            .hides_on_deactivate(false)
            .has_shadow(false)
            .transparent(true)
            .add_style_mask(StyleMask::empty().nonactivating_panel())
            .collection_behavior(
                CollectionBehavior::new()
                    .can_join_all_spaces()
                    .stationary()
                    .ignores_cycle()
                    .full_screen_auxiliary(),
            )
            .no_activate(true)
            .with_window(move |w| {
                // The panel's own `transparent` clears the window alone; the web view over it paints
                // white unless it is told too.
                w.decorations(false)
                    .transparent(true)
                    .accept_first_mouse(true)
                    .initialization_script(script)
                    .on_navigation(rule)
            })
            .build()?;
        panel.show();
    }
    #[cfg(not(target_os = "macos"))]
    tauri::WebviewWindowBuilder::new(app, HUD, url)
        .title("Zephyr HUD")
        .inner_size(size.width, size.height)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        .initialization_script(script)
        .on_navigation(rule)
        .build()?;
    if let Some(w) = app.get_webview_window(HUD) {
        w.set_ignore_cursor_events(true)?;
    }
    place_hud(app);
    // Into a full-screen call and out of it: the pill finds its place.
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(3));
        let main = app.clone();
        if app
            .run_on_main_thread(move || tell_screen(&main, false))
            .is_err()
        {
            return;
        }
    });
    Ok(())
}

/// The menu bar's height on the main screen, and the notch's left edge and width, in points.
#[cfg(target_os = "macos")]
fn screen_top() -> (f64, Option<(f64, f64)>) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSScreen;
    let Some(screen) =
        MainThreadMarker::new().and_then(|main| NSScreen::screens(main).firstObject())
    else {
        return (BAR, None);
    };
    let (all, free) = (screen.frame(), screen.visibleFrame());
    let bar = (all.origin.y + all.size.height) - (free.origin.y + free.size.height);
    let notch = (screen.safeAreaInsets().top > 0.0).then(|| {
        let left = screen.auxiliaryTopLeftArea();
        let right = screen.auxiliaryTopRightArea();
        let from = left.origin.x + left.size.width;
        (from - all.origin.x, right.origin.x - from)
    });
    // A menu bar that hides itself leaves no room of its own: the pill keeps the usual height.
    (if bar > 0.0 { bar } else { BAR }, notch)
}

#[cfg(not(target_os = "macos"))]
fn screen_top() -> (f64, Option<(f64, f64)>) {
    (BAR, None)
}

/// Whether the main screen shows its menu bar; not over a full-screen window. The window list tells
/// places to any app; names and pictures, which need the owner's permission, are not asked for.
#[cfg(target_os = "macos")]
fn menu_bar_shown() -> bool {
    use objc2_core_foundation::{CFDictionary, CFNumber, CFRetained, CFString, CFType, CGRect};
    use objc2_core_graphics::{
        kCGWindowBounds, kCGWindowLayer, CGRectMakeWithDictionaryRepresentation,
        CGWindowListCopyWindowInfo, CGWindowListOption,
    };
    let Some(all) = CGWindowListCopyWindowInfo(CGWindowListOption::OptionOnScreenOnly, 0) else {
        return true;
    };
    // SAFETY: documented as an array of dictionaries with string keys.
    let all = unsafe { all.cast_unchecked::<CFDictionary<CFString, CFType>>() };
    let place = |w: CFRetained<CFDictionary<CFString, CFType>>| {
        // SAFETY: the system's constants, and a rect it fills in itself.
        let (layer, bounds) = unsafe { (w.get(kCGWindowLayer)?, w.get(kCGWindowBounds)?) };
        let layer = layer.downcast_ref::<CFNumber>()?.as_i64()?;
        let mut at = CGRect::default();
        let read = unsafe {
            CGRectMakeWithDictionaryRepresentation(bounds.downcast_ref::<CFDictionary>(), &mut at)
        };
        read.then_some((layer, at.origin.x, at.origin.y))
    };
    all.iter().filter_map(place).any(is_menu_bar)
}

#[cfg(not(target_os = "macos"))]
fn menu_bar_shown() -> bool {
    true
}

/// Whether a window given as (layer, x, y) is the main screen's menu bar, the same on macOS 15 to
/// 27. Its icons are no windows of their own from 27 on, so where they are cannot be known.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn is_menu_bar((layer, x, y): (i64, f64, f64)) -> bool {
    /// `kCGMainMenuWindowLevel`
    const MENU_BAR: i64 = 24;
    layer == MENU_BAR && x == 0.0 && y == 0.0
}

/// Lays the HUD over the top of the main screen and tells its page the screen. On the main thread.
fn place_hud(app: &AppHandle) {
    let (Some(w), Ok(Some(m))) = (app.get_webview_window(HUD), app.primary_monitor()) else {
        return;
    };
    let scale = m.scale_factor();
    let (at, size) = (
        m.position().to_logical::<f64>(scale),
        m.size().to_logical::<f64>(scale),
    );
    let _ = w.set_size(LogicalSize::new(size.width, HUD_HEIGHT.min(size.height)));
    let _ = w.set_position(LogicalPosition::new(at.x, at.y));
    tell_screen(app, true);
}

/// The screen's top as the HUD's page is told it. On the main thread.
fn screen() -> serde_json::Value {
    let (bar, notch) = screen_top();
    let notch = notch.filter(|(_, width)| *width > 0.0);
    serde_json::json!({
        "bar": bar,
        "notch": notch.map(|(left, width)| serde_json::json!({"left": left, "width": width})),
        "menu": menu_bar_shown(),
    })
}

/// Tells the HUD's page the screen's top: when it changed, or `always`. On the main thread.
fn tell_screen(app: &AppHandle, always: bool) {
    let detail = screen();
    let before = std::mem::replace(&mut *lock(&app.state::<State>().screen), detail.clone());
    if always || before != detail {
        send(app, HUD, "zephyr:screen", &detail);
    }
}

/// The web app's ordinary window: made when it is needed, brought to the front when it is there.
fn open_app(app: &AppHandle, server: Option<&Url>, meeting: Option<i64>) {
    if let Some(w) = app.get_webview_window(APP) {
        // The meeting that ended may have ended right here: the page is left as it is.
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let p = load_place(app);
    let (script, rule) = guard(app, APP, server.cloned());
    let made = tauri::WebviewWindowBuilder::new(app, APP, app_url(server, meeting))
        .title("Zephyr")
        .position(p.x, p.y)
        .inner_size(p.w, p.h)
        .min_inner_size(400.0, 400.0)
        // Covered by the call, its page still runs: macOS would slow it down and then stop it.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .initialization_script(script)
        .on_navigation(rule)
        .on_page_load(|w, load| {
            if load.event() == tauri::webview::PageLoadEvent::Finished {
                tell_hidden(w.app_handle());
                speech::tell(w.app_handle());
            }
        })
        .build();
    match made {
        Ok(w) => {
            let _ = w.set_focus();
        }
        Err(e) => eprintln!("zephyr hud: the window did not open: {e}"),
    }
}

/// A DOM event for window `label`'s page.
fn send(app: &AppHandle, label: &str, name: &str, detail: &serde_json::Value) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.eval(format!(
            "window.dispatchEvent(new CustomEvent('{name}', {{ detail: {detail} }}))"
        ));
    }
}

/// Key `n` of `KEYS` went down or up.
fn press(app: &AppHandle, n: usize, down: bool) {
    tell_key(app, KEYS[n].0, down);
}

/// Tells both windows a key: the web app's lets the owner try them, the probe page counts them.
fn tell_key(app: &AppHandle, key: &str, down: bool) {
    let detail = serde_json::json!({"key": key, "down": down});
    for label in [HUD, APP] {
        send(app, label, "zephyr:key", &detail);
    }
}

/// Takes key `n` for the HUD. One another app holds is said, not fatal: the others still work.
fn take_key(app: &AppHandle, cfg: &Config, n: usize) {
    let taken = app
        .global_shortcut()
        .on_shortcut(cfg.key(n), move |app, _, e| {
            press(app, n, e.state() == ShortcutState::Pressed);
        });
    if let Err(e) = taken {
        eprintln!("zephyr hud: {} is not ours: {e}", KEYS[n].1);
    }
}

/// The keys only a live meeting needs, taken as it starts and given back as it ends.
fn meeting_keys(app: &AppHandle, live: bool) {
    for item in lock(&app.state::<State>().menu).iter() {
        let _ = item.set_enabled(live);
    }
    let cfg = load_config(app);
    for n in ALWAYS..KEYS.len() {
        match live {
            true => take_key(app, &cfg, n),
            false => {
                let _ = app.global_shortcut().unregister(cfg.key(n));
            }
        }
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(State::default())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            {
                app.handle().plugin(tauri_nspanel::init())?;
                // A HUD, not an app the owner switches to: no Dock icon, no menu bar.
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
            let handle = app.handle().clone();
            // Read once: a change of hud.json counts from the next start.
            let cfg = load_config(&handle);
            let server = server(&cfg);
            match &server {
                Some(server) => make_hud(&handle, server)?,
                // Nothing to show yet: the probe page, with every key, to try them on this Mac.
                None => open_app(&handle, None, None),
            }
            let keys = if server.is_some() { ALWAYS } else { KEYS.len() };
            for n in 0..keys {
                take_key(&handle, &cfg, n);
            }

            let open = MenuItem::with_id(app, "open", "Open Zephyr", true, None::<&str>)?;
            let hide = MenuItem::with_id(app, "hide", "Show or hide the HUD", true, None::<&str>)?;
            let probe = MenuItem::with_id(app, "probe", "Probe page", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let mut acts = vec![];
            for (key, text) in MENU {
                acts.push(MenuItem::with_id(app, key, text, false, None::<&str>)?);
            }
            let line = PredefinedMenuItem::separator(app)?;
            let menu = Menu::new(app)?;
            for item in &acts {
                menu.append(item)?;
            }
            menu.append_items(&[&hide, &line, &open, &probe, &quit])?;
            *lock(&app.state::<State>().menu) = acts;
            let mut tray = TrayIconBuilder::new().menu(&menu).tooltip("Zephyr HUD");
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.on_menu_event(move |app, e| match e.id().as_ref() {
                "open" => {
                    // Back from the probe page, if that is what it shows.
                    if let Some(server) = &server {
                        if !ours(app, APP, server) {
                            show(app, app_url(Some(server), None));
                        }
                    }
                    open_app(app, server.as_ref(), None)
                }
                "hide" => press(app, 1, true),
                "probe" => {
                    open_app(app, server.as_ref(), None);
                    show(app, app_url(None, None));
                }
                "quit" => {
                    save_place(app);
                    app.exit(0)
                }
                key if MENU.iter().any(|(k, _)| *k == key) => {
                    tell_key(app, key, true);
                    tell_key(app, key, false);
                }
                _ => {}
            })
            .build(app)?;
            Ok(())
        })
        .on_window_event(|w, e| {
            if w.label() == APP && matches!(e, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
                save_place(w.app_handle());
            }
        })
        .run(tauri::generate_context!())
        .expect("zephyr hud");
}

/// Loads `url` in the web app's window, if it is open.
fn show(app: &AppHandle, url: WebviewUrl) {
    let Some(w) = app.get_webview_window(APP) else {
        return;
    };
    let target = match url {
        WebviewUrl::External(u) => u.to_string(),
        _ => "tauri://localhost/index.html".to_string(),
    };
    let _ = w.eval(format!(
        "location.href = {}",
        serde_json::Value::String(target)
    ));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(text: &str) -> Config {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn the_default_shortcuts_parse_and_differ() {
        for n in NUMBERS {
            assert!(format!("Alt+Shift+Digit{n}").parse::<Shortcut>().is_ok());
        }
        let cfg = Config::default();
        let keys: Vec<Shortcut> = (0..KEYS.len()).map(|n| cfg.key(n)).collect();
        for (i, a) in keys.iter().enumerate() {
            assert!(keys.iter().skip(i + 1).all(|b| a != b), "{:?}", KEYS[i]);
        }
        let space: Shortcut = "Alt+Space".parse().unwrap();
        assert!(!keys.contains(&space), "Option+Space is other apps'");
        // The owner's own, and a misspelt one, which leaves the default.
        let cfg = config(r#"{"stuck_key": "Alt+Space", "mark_key": "no such key"}"#);
        assert_eq!((cfg.key(0), cfg.key(3)), (space, keys[3]));
    }

    #[test]
    fn the_server_opens_at_its_meetings_and_anything_else_is_the_probe_page() {
        let at = |url: &str| server(&config(&format!(r#"{{"url": "{url}"}}"#)));
        let opens = |url: &str, id| match app_url(at(url).as_ref(), id) {
            WebviewUrl::External(u) => u.to_string(),
            _ => "probe".into(),
        };
        assert_eq!(
            opens("https://z.ts.net/", None),
            "https://z.ts.net/#meeting"
        );
        assert_eq!(
            opens("https://z.ts.net/", Some(4)),
            "https://z.ts.net/#meeting/4"
        );
        assert_eq!(
            opens("http://localhost:8080", None),
            "http://localhost:8080/#meeting"
        );
        for other in ["http://z.ts.net/", "file:///etc/passwd", "z.ts.net", ""] {
            assert_eq!(opens(other, None), "probe", "{other}");
        }
        assert!(server(&config("{}")).is_none());
        let WebviewUrl::External(hud) = hud_url(&at("https://z.ts.net/x?y#z").unwrap()) else {
            panic!("the HUD is the server's page");
        };
        assert_eq!(hud.as_str(), "https://z.ts.net/hud.html");
    }

    #[test]
    fn only_the_server_loads_in_the_hud() {
        let server: Url = "https://z.ts.net/".parse().unwrap();
        let go = |to: &str| admit(Some(&server), &to.parse().unwrap());
        assert_eq!(go("https://z.ts.net/#meeting/4"), Go::Here);
        assert_eq!(go("tauri://localhost/index.html"), Go::Here);
        assert_eq!(go("zephyr-hud://key/?%7B%7D"), Go::Key("%7B%7D".into()));
        assert_eq!(go("zephyr-hud://ui/?%7B%7D"), Go::Ui("%7B%7D".into()));
        // Another port of the same name is another app (the tailnet serves several).
        assert_eq!(go("https://z.ts.net:8449/"), Go::Out);
        assert_eq!(go("https://evil.example/"), Go::Out);
        assert_eq!(go("mailto:a@x.org?subject=hi"), Go::Out);
        for never in [
            "file:///etc/passwd",
            "http://z.ts.net/",
            "zephyr-hud://other/",
            "javascript:1",
        ] {
            assert_eq!(go(never), Go::No, "{never}");
        }
    }

    #[test]
    fn the_whole_window_is_on_the_screen() {
        let place = |x, y, w, h| Place { x, y, w, h };
        // The owner's Mac: 1440 x 900 with a menu bar of 25 and no Dock on show.
        let mac = place(0.0, 25.0, 1440.0, 875.0);
        let new = fit(place(60.0, 132.0, 560.0, 820.0), mac);
        assert_eq!(new, place(60.0, 40.0, 560.0, 820.0));
        assert!(new.y + new.h + TITLE <= 900.0);
        // Too tall for the screen: as tall as it goes. Past the right end, or another screen gone.
        let small = place(0.0, 31.0, 1024.0, 737.0);
        assert_eq!(fit(place(60.0, 80.0, 560.0, 820.0), small).h, 697.0);
        assert_eq!(fit(place(2000.0, -500.0, 560.0, 500.0), mac).x, 880.0);
        // One that fits stays where it is, on a screen to the left too.
        let left = place(-1920.0, 0.0, 1920.0, 1080.0);
        let kept = place(-1000.0, 90.0, 600.0, 700.0);
        assert_eq!(fit(kept, left), kept);
    }

    #[test]
    fn the_menu_bar_is_known_among_the_windows() {
        assert!(is_menu_bar((24, 0.0, 0.0)));
        // An icon on macOS 26, a second screen's bar, one slid out of sight, a window.
        for other in [
            (25, 0.0, 0.0),
            (24, 1440.0, 0.0),
            (24, 0.0, -30.0),
            (0, 0.0, 0.0),
        ] {
            assert!(!is_menu_bar(other), "{other:?}");
        }
    }

    #[test]
    fn what_the_page_says_is_read_part_by_part() {
        let say = |json: &str| {
            let sent =
                percent_encoding::utf8_percent_encode(json, percent_encoding::NON_ALPHANUMERIC);
            message::<Say>(&sent.to_string())
        };
        assert!(say(r#"{"ready": true}"#).is_some_and(|s| s.ready && s.live.is_none()));
        let s = say(r#"{"live": true, "numbers": true, "type": false}"#).unwrap();
        assert_eq!(
            (s.live, s.numbers, s.typing, s.mic),
            (Some(true), Some(true), Some(false), None)
        );
        let s =
            say(r#"{"mic": true, "coach": {"um": true, "words": true, "names": ["Northwind"]}}"#);
        let c = s.unwrap().coach.unwrap();
        assert!(c.um && c.words && !c.texts && !c.face && !c.alone, "{c:?}");
        assert_eq!(c.names, ["Northwind"]);
        let s = say(r#"{"open": "wrap", "id": 7}"#).unwrap();
        assert_eq!((s.open.as_deref(), s.id), (Some("wrap"), Some(7)));
        assert!(say("not json").is_none());
    }
}
