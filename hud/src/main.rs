//! Zephyr HUD (M1, docs/hud.md): one small window that stays above the call, shows the web app's
//! meeting screen (or, with no server set, the bundled probe page for the first-week checks), and
//! a global Stuck shortcut that works while the call has the focus.
//!
//! On macOS the window is a non-activating panel (tauri-nspanel): it floats over a full-screen
//! Meet, shows on every Space, and showing it or clicking it does not take the focus from the
//! browser. The shortcut reaches the page as a DOM event (`zephyr:stuck`) the core dispatches,
//! so the remote page needs no IPC at all; it is granted none.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, WebviewUrl, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const LABEL: &str = "hud";
const WIDTH: f64 = 460.0;
const HEIGHT: f64 = 340.0;

/// `hud.json` in the app's config folder, all optional.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Config {
    /// The web app, `https://<host>/`. Unset: the probe page.
    url: Option<String>,
    /// Stuck, from anywhere. Default Option+Space.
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

fn start_url(cfg: &Config) -> WebviewUrl {
    match cfg.url.as_deref().map(str::trim) {
        Some(u)
            if u.starts_with("https://")
                || u.starts_with("http://127.0.0.1")
                || u.starts_with("http://localhost") =>
        {
            match u.parse() {
                Ok(url) => WebviewUrl::External(url),
                Err(_) => WebviewUrl::App("index.html".into()),
            }
        }
        _ => WebviewUrl::App("index.html".into()),
    }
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
fn make_window(app: &AppHandle, url: WebviewUrl, p: Place) -> tauri::Result<()> {
    use tauri::{LogicalPosition, LogicalSize};
    use tauri_nspanel::{CollectionBehavior, PanelBuilder, PanelLevel, StyleMask};
    let panel = PanelBuilder::<_, panel::HudPanel>::new(app, LABEL)
        .url(url)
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
        .build()?;
    panel.show();
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn make_window(app: &AppHandle, url: WebviewUrl, p: Place) -> tauri::Result<()> {
    tauri::WebviewWindowBuilder::new(app, LABEL, url)
        .title("Zephyr")
        .position(p.x, p.y)
        .inner_size(p.w, p.h)
        .min_inner_size(280.0, 160.0)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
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
            make_window(&handle, start_url(&cfg), place)?;

            let stuck_key = shortcut(cfg.stuck_key.as_deref(), "Alt+Space");
            let toggle_key = shortcut(cfg.toggle_key.as_deref(), "Alt+Shift+KeyH");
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
            let web =
                MenuItem::with_id(app, "web", "Zephyr page", cfg.url.is_some(), None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &probe, &web, &quit])?;
            let mut tray = TrayIconBuilder::new().menu(&menu).tooltip("Zephyr HUD");
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.on_menu_event(|app, e| match e.id().as_ref() {
                "toggle" => toggle(app),
                "probe" => navigate(app, WebviewUrl::App("index.html".into())),
                "web" => navigate(app, start_url(&load_config(app))),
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
