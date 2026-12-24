//! Zephyr HUD (M1, docs/hud.md): one small window that stays above the call, shows the web app's
//! meeting screen (or, with no server set, the bundled probe page for the first-week checks), and
//! a global Stuck shortcut that works while the call has the focus.
//!
//! On macOS the window is a non-activating panel (tauri-nspanel): it floats over a full-screen
//! Meet, shows on every Space, and showing it or clicking it does not take the focus from the
//! browser. The shortcut reaches the page as a DOM event (`zephyr:stuck`) the core dispatches,
//! so the remote page needs no IPC at all; it is granted none. The page signs in with the HUD's
//! own key (`key.rs`): `page.js` asks for a signature with a navigation the core cancels.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod key;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const LABEL: &str = "hud";
const WIDTH: f64 = 460.0;
const HEIGHT: f64 = 340.0;
/// Option+Space alone is taken by launchers and assistants (Muse on the owner's Mac).
const STUCK_KEY: &str = "Alt+Shift+Space";
const TOGGLE_KEY: &str = "Alt+Shift+KeyH";

/// `hud.json` in the app's config folder, all optional.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Config {
    /// The web app, `https://<host>/`. Unset: the probe page.
    url: Option<String>,
    /// Stuck, from anywhere. Default Option+Shift+Space.
    stuck_key: Option<String>,
    /// Show or hide the HUD. Default Option+Shift+H.
    toggle_key: Option<String>,
}

/// Where the owner left the window, kept between starts (`hud-state.json`).
#[derive(Serialize, Deserialize, Clone, Copy)]
struct Place {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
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

fn load_place(app: &AppHandle) -> Option<Place> {
    let s = std::fs::read_to_string(config_dir(app)?.join("hud-state.json")).ok()?;
    let p: Place = serde_json::from_str(&s).ok()?;
    (p.w >= 200.0 && p.h >= 120.0).then_some(p)
}

fn save_place(app: &AppHandle) {
    let (Some(w), Some(dir)) = (app.get_webview_window(LABEL), config_dir(app)) else {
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

/// First start: top centre of the main screen, just under the camera.
fn default_place(app: &AppHandle) -> Place {
    let (mut x, y) = (200.0, 40.0);
    if let Ok(Some(m)) = app.primary_monitor() {
        let scale = m.scale_factor();
        let size = m.size().to_logical::<f64>(scale);
        let pos = m.position().to_logical::<f64>(scale);
        x = pos.x + (size.width - WIDTH) / 2.0;
    }
    Place {
        x,
        y,
        w: WIDTH,
        h: HEIGHT,
    }
}

/// The configured server: `https://` anywhere, or plain `http://` on this machine for a test.
fn server(cfg: &Config) -> Option<Url> {
    let url: Url = cfg.url.as_deref()?.trim().parse().ok()?;
    let host = url.host_str()?;
    let local = url.scheme() == "http" && matches!(host, "127.0.0.1" | "localhost");
    (url.scheme() == "https" || local).then_some(url)
}

/// The web app at its Meetings screen, or the probe page without a server.
fn start_url(cfg: &Config) -> WebviewUrl {
    match server(cfg) {
        Some(mut url) => {
            if url.fragment().is_none() {
                url.set_fragment(Some("meeting"));
            }
            WebviewUrl::External(url)
        }
        None => WebviewUrl::App("index.html".into()),
    }
}

/// What the page may do with an address (`Gate::admit`).
#[derive(Debug, PartialEq)]
enum Go {
    /// The server's own pages and the bundled probe page load here.
    Here,
    /// The page asks for a signature.
    Key(String),
    /// A link elsewhere opens in the owner's browser or mail app.
    Out,
    No,
}

fn admit(server: Option<&Url>, to: &Url) -> Go {
    if server.is_some_and(|s| s.origin() == to.origin()) {
        return Go::Here;
    }
    match to.scheme() {
        "tauri" | "about" => Go::Here,
        "zephyr-hud" if to.host_str() == Some("key") => Go::Key(to.query().unwrap_or("").into()),
        "mailto" | "https" => Go::Out,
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

/// Answers the page's request for a signature, off the main thread: the owner's finger may take
/// its time. Only for the page of the configured server, as the window shows it now.
fn sign(app: &AppHandle, keys: Arc<key::Authenticator>, server: &Url, query: &str) {
    let text = percent_encoding::percent_decode_str(query).decode_utf8_lossy();
    let Ok(ask) = serde_json::from_str::<key::Ask>(&text) else {
        return;
    };
    let (app, server) = (app.clone(), server.clone());
    std::thread::spawn(move || {
        let Some(w) = app.get_webview_window(LABEL) else {
            return;
        };
        let ours = || w.url().is_ok_and(|u| u.origin() == server.origin());
        let (Some(host), true) = (server.host_str(), ours()) else {
            return;
        };
        let (result, error) = match keys.answer(host, &ask) {
            Ok(value) => (value, serde_json::Value::Null),
            Err(why) => (serde_json::Value::Null, why.into()),
        };
        if ours() {
            let _ = w.eval(format!(
                "window.zephyrHud && window.zephyrHud.answer({}, {result}, {error})",
                ask.id
            ));
        }
    });
}

/// What every window of the HUD gets: the page's side of the key, and the rule for addresses.
fn guard(app: &AppHandle, cfg: &Config) -> (String, impl Fn(&Url) -> bool + Send + 'static) {
    let server = server(cfg);
    // The key signs for https servers alone, as the daemon requires.
    let origin = (server.as_ref())
        .filter(|s| s.scheme() == "https")
        .map(|s| s.origin().ascii_serialization())
        .unwrap_or_default();
    let script = include_str!("page.js").replace("__ORIGIN__", &origin);
    let dir = config_dir(app).unwrap_or_default();
    let (app, keys) = (app.clone(), Arc::new(key::Authenticator::new(&dir)));
    let rule = move |to: &Url| match admit(server.as_ref(), to) {
        Go::Here => true,
        Go::Key(query) => {
            if let Some(server) = server.as_ref().filter(|s| s.scheme() == "https") {
                sign(&app, keys.clone(), server, &query);
            }
            false
        }
        Go::Out => {
            open_outside(to);
            false
        }
        Go::No => false,
    };
    (script, rule)
}

#[cfg(target_os = "macos")]
mod panel {
    use tauri_nspanel::tauri_panel;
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

#[cfg(target_os = "macos")]
fn make_window(app: &AppHandle, cfg: &Config, p: Place) -> tauri::Result<()> {
    use tauri::{LogicalPosition, LogicalSize};
    use tauri_nspanel::{CollectionBehavior, PanelBuilder, PanelLevel, StyleMask};
    let (script, rule) = guard(app, cfg);
    let panel = PanelBuilder::<_, panel::HudPanel>::new(app, LABEL)
        .url(start_url(cfg))
        .title("Zephyr")
        .position(tauri::Position::Logical(LogicalPosition::new(p.x, p.y)))
        .size(tauri::Size::Logical(LogicalSize::new(p.w, p.h)))
        .min_size(tauri::Size::Logical(LogicalSize::new(280.0, 160.0)))
        .level(PanelLevel::Floating)
        .floating(true)
        .hides_on_deactivate(false)
        .has_shadow(true)
        .resizable(true)
        .add_style_mask(StyleMask::empty().nonactivating_panel().utility_window())
        .collection_behavior(
            CollectionBehavior::new()
                .can_join_all_spaces()
                .full_screen_auxiliary(),
        )
        .no_activate(true)
        .with_window(move |w| w.initialization_script(script).on_navigation(rule))
        .build()?;
    panel.show();
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn make_window(app: &AppHandle, cfg: &Config, p: Place) -> tauri::Result<()> {
    let (script, rule) = guard(app, cfg);
    tauri::WebviewWindowBuilder::new(app, LABEL, start_url(cfg))
        .title("Zephyr")
        .position(p.x, p.y)
        .inner_size(p.w, p.h)
        .min_inner_size(280.0, 160.0)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        .initialization_script(script)
        .on_navigation(rule)
        .build()?;
    Ok(())
}

fn toggle(app: &AppHandle) {
    let Some(w) = app.get_webview_window(LABEL) else {
        return;
    };
    #[cfg(target_os = "macos")]
    {
        use tauri_nspanel::ManagerExt;
        if let Ok(panel) = app.get_webview_panel(LABEL) {
            if panel.is_visible() {
                panel.hide();
            } else {
                panel.show();
            }
            return;
        }
    }
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
    } else {
        let _ = w.show();
    }
}

/// Stuck from anywhere: the page's own Stuck, as the Space key would press it. The HUD comes
/// back if it was hidden, without taking the focus.
fn stuck(app: &AppHandle) {
    let Some(w) = app.get_webview_window(LABEL) else {
        return;
    };
    if !w.is_visible().unwrap_or(true) {
        toggle(app);
    }
    let _ = w.eval("window.dispatchEvent(new CustomEvent('zephyr:stuck'))");
}

fn shortcut(text: Option<&str>, default: &str) -> Shortcut {
    text.and_then(|t| t.parse().ok())
        .unwrap_or_else(|| default.parse().expect("default shortcut"))
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            {
                app.handle().plugin(tauri_nspanel::init())?;
                // A HUD, not an app the owner switches to: no Dock icon, no menu bar.
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
            let handle = app.handle().clone();
            let cfg = load_config(&handle);
            let place = load_place(&handle).unwrap_or_else(|| default_place(&handle));
            make_window(&handle, &cfg, place)?;
            // The server is fixed while the HUD runs: a change of hud.json counts from the next start.
            let home = start_url(&cfg);

            let stuck_key = shortcut(cfg.stuck_key.as_deref(), STUCK_KEY);
            let toggle_key = shortcut(cfg.toggle_key.as_deref(), TOGGLE_KEY);
            let gs = handle.global_shortcut();
            gs.on_shortcut(stuck_key, |app, _, e| {
                if e.state() == ShortcutState::Pressed {
                    stuck(app);
                }
            })?;
            gs.on_shortcut(toggle_key, |app, _, e| {
                if e.state() == ShortcutState::Pressed {
                    toggle(app);
                }
            })?;

            let show = MenuItem::with_id(app, "toggle", "Show or hide (⌥⇧H)", true, None::<&str>)?;
            let probe = MenuItem::with_id(app, "probe", "Probe page", true, None::<&str>)?;
            let web = MenuItem::with_id(
                app,
                "web",
                "Zephyr page",
                server(&cfg).is_some(),
                None::<&str>,
            )?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &probe, &web, &quit])?;
            let mut tray = TrayIconBuilder::new().menu(&menu).tooltip("Zephyr HUD");
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.on_menu_event(move |app, e| match e.id().as_ref() {
                "toggle" => toggle(app),
                "probe" => navigate(app, WebviewUrl::App("index.html".into())),
                "web" => navigate(app, home.clone()),
                "quit" => {
                    save_place(app);
                    app.exit(0)
                }
                _ => {}
            })
            .build(app)?;
            Ok(())
        })
        .on_window_event(|w, e| {
            if matches!(e, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
                save_place(w.app_handle());
            }
        })
        .run(tauri::generate_context!())
        .expect("zephyr hud");
}

fn navigate(app: &AppHandle, url: WebviewUrl) {
    let Some(w) = app.get_webview_window(LABEL) else {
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
        let stuck: Shortcut = STUCK_KEY.parse().unwrap();
        let toggle: Shortcut = TOGGLE_KEY.parse().unwrap();
        assert_ne!(stuck, toggle);
        let space = "Alt+Space".parse().unwrap();
        assert_ne!(stuck, space, "Option+Space is other apps'");
        assert_eq!(shortcut(None, STUCK_KEY), stuck);
        assert_eq!(shortcut(Some("Alt+Space"), STUCK_KEY), space);
        assert_eq!(shortcut(Some("no such key"), STUCK_KEY), stuck);
    }

    #[test]
    fn the_server_opens_at_its_meetings_and_anything_else_is_the_probe_page() {
        let opens = |url: &str| match start_url(&config(&format!(r#"{{"url": "{url}"}}"#))) {
            WebviewUrl::External(u) => u.to_string(),
            _ => "probe".into(),
        };
        assert_eq!(opens("https://z.ts.net/"), "https://z.ts.net/#meeting");
        assert_eq!(
            opens("https://z.ts.net/#held/3"),
            "https://z.ts.net/#held/3"
        );
        assert_eq!(
            opens("http://localhost:8080"),
            "http://localhost:8080/#meeting"
        );
        for other in ["http://z.ts.net/", "file:///etc/passwd", "z.ts.net", ""] {
            assert_eq!(opens(other), "probe", "{other}");
        }
        assert!(matches!(start_url(&config("{}")), WebviewUrl::App(_)));
    }

    #[test]
    fn only_the_server_loads_in_the_hud() {
        let server: Url = "https://z.ts.net/".parse().unwrap();
        let go = |to: &str| admit(Some(&server), &to.parse().unwrap());
        assert_eq!(go("https://z.ts.net/#meeting/4"), Go::Here);
        assert_eq!(go("tauri://localhost/index.html"), Go::Here);
        assert_eq!(go("zephyr-hud://key/?%7B%7D"), Go::Key("%7B%7D".into()));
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
}
