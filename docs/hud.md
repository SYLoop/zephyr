# Desktop HUD (M1)

A small window that floats above the call and shows the web app's meeting screen, with a Stuck
shortcut that works while the call has the focus. It is a Tauri app in `hud/`: a WebView for the
same meeting screen as the web app (nothing is drawn twice) and a Rust core for what a browser
tab cannot do. The plan is the meeting-helper design's M1 (owner's choice of Tauri, 2026-12-11).

## What this first version does

- **A panel, not an app window.** On macOS the window is a non-activating `NSPanel`
  ([tauri-nspanel](https://github.com/ahkohd/tauri-nspanel)): it floats above other windows and
  above a full-screen Meet, shows on every Space, has no Dock icon, and showing it or clicking it
  does not take the focus from the browser. Elsewhere it is an always-on-top window that does not
  take the focus when it opens.
- **Stuck from anywhere.** Option+Space (configurable) presses Stuck in the page, the same as
  Space in the page itself. Option+Shift+H shows or hides the HUD. Both are global shortcuts
  (Tauri's plugin).
- **Where you left it.** First start: top centre of the main screen, under the camera. After that,
  the place and size it was left at (`hud-state.json`).
- **A probe page.** With no server set, or from the tray menu, the HUD shows a bundled page for the
  first-week checks below: Stuck presses, where the focus is, a box for Korean input with its
  composition events, and what the WebView offers for passkeys.
- **The meeting screen.** With `url` set, the HUD loads the web app. The shortcut reaches it as a
  DOM event the core dispatches (`zephyr:stuck`, handled in `assets/web/app.js`); the remote page
  is granted no IPC at all.

Not yet (the next M1 steps): the Rust core's own WebSocket and device-key signing. WKWebView does
not support passkeys reliably, so the design has the core sign as the phone app does
(`mobile/src/webauthn.ts`); until then, signing in inside the HUD may not work, and the probe
page says what this WebView offers. Also later: a signed and notarized build (now unsigned).

## Settings

`hud.json` in the app's config folder (macOS: `~/Library/Application Support/dev.syloop.zephyr.hud/`),
every key optional:

```json
{ "url": "https://zephyr.example.ts.net/", "stuck_key": "Alt+Space", "toggle_key": "Alt+Shift+KeyH" }
```

`url` must be `https://` (or `http://127.0.0.1`/`localhost` for a local test). Keys use Tauri's
shortcut names (`Alt` is Option, `Super` is Command).

## Getting a build

The `hud` workflow (`.github/workflows/hud.yml`) runs on a PR or push that touches `hud/`, and by
hand (`gh workflow run hud.yml --ref BRANCH`). Its macOS job leaves an unsigned universal app,
artifact `zephyr-hud-macos` on the run's page, kept 14 days. On the Mac:

```sh
unzip zephyr-hud-macos.zip && xattr -dr com.apple.quarantine "Zephyr HUD.app"
open "Zephyr HUD.app"     # the HUD shows the probe page; the tray icon has the menu
```

The first Option+Space may ask for nothing; if a shortcut does nothing, check System Settings ›
Privacy & Security for a prompt. To build yourself: `cd hud && npx @tauri-apps/cli@2.13.1 build
--bundles app` on a Mac with Rust 1.95. On Linux, `cargo clippy` needs WebKitGTK 4.1 headers (the
workflow lists the packages); build in a container.

## First-week checks (on the Mac, by hand)

The design's M1 check (1) and (4). Each needs a real Mac and a real call, so CI cannot do them.
Record the answers in the PR or the M1 notes.

| # | Check | How | Pass |
|---|---|---|---|
| 1 | The HUD does not take the focus | Meet in front (also full screen), click into Meet's chat, press Option+Space | The probe count goes up; Meet's chat keeps the caret; the probe says "focus elsewhere" |
| 2 | Global shortcut | Same, with another app in front | Count goes up every press, once |
| 3 | Korean input in the HUD | Click the probe's box, type 회의 메모 테스트 with 2-Set Korean | Every syllable composes and commits once; the candidate window shows above the HUD |
| 4 | Stays put | Drag and resize, quit from the tray, open again | Same place and size |
| 5 | Screen share | Share the screen (and the window) in Meet | Write down whether the HUD shows to the others. It is meant to: nothing hides it |
| 6 | Passkey in the WebView | Read the probe's passkey pill; set `url` and try signing in | Note what happens; the core will sign anyway |

If a check fails because Tauri cannot do it, the design's fallback is a small Swift sidecar for
that part alone (the on-hold MagicW files), not a rewrite.

## Notes

- `macOSPrivateApi` is on (the panel needs it), so the app can never go to the Mac App Store.
- The HUD is an ordinary window: screen sharing shows it.
- The crate is its own workspace with its own `Cargo.lock`, so neither `ci.yml` nor `cargo deny`
  over the daemon covers it; the `hud` workflow runs its checks.
