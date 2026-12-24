# Desktop HUD (M1)

A small window that floats above the call and shows the web app's meeting screen, with a Stuck
shortcut that works while the call has the focus. It is a Tauri app in `hud/`: a WebView for the
same meeting screen as the web app (nothing is drawn twice) and a Rust core for what a browser
tab cannot do. The plan is the meeting-helper design's M1 (owner's choice of Tauri, 2026-12-11).

## What it does

- **A panel, not an app window.** On macOS the window is a non-activating `NSPanel`
  ([tauri-nspanel](https://github.com/ahkohd/tauri-nspanel)): it floats above other windows and
  above a full-screen Meet, shows on every Space, has no Dock icon, and showing it or clicking it
  does not take the focus from the browser. Elsewhere it is an always-on-top window that does not
  take the focus when it opens.
- **Stuck from anywhere.** Option+Shift+Space (configurable) presses Stuck in the page, the same
  as Space in the page itself. Option+Shift+H shows or hides the HUD. Both are global shortcuts
  (Tauri's plugin). Option+Space was the first default; launchers and assistants take it.
- **Where you left it.** First start: top centre of the main screen, under the camera. After that,
  the place and size it was left at (`hud-state.json`).
- **A probe page.** With no server set, or from the tray menu, the HUD shows a bundled page for the
  checks below: Stuck presses, where the focus is, a box for Korean input with its
  composition events, and what the WebView offers for passkeys.
- **The meeting screen.** With `url` set, the HUD loads the web app at its Meetings screen and
  reconnects as the web app does. The shortcut reaches it as a DOM event the core dispatches
  (`zephyr:stuck`, handled in `assets/web/app.js`); the remote page is granted no IPC at all.
- **Its own key.** The HUD signs in, and confirms approvals and sends, with a key of its own
  ([below](#signing-in)).

Later: a signed and notarized build (now unsigned).

## Signing in

WKWebView gives an app like this no passkeys, so the HUD is its own, as the phone app is. Add it
once, then sign in when a session has ended (30 days, or 7 unused):

1. On the server, `zephyr web enrol hud` prints a one-time code (`ABCDE-FGHJK`), good for 10 minutes.
2. In the HUD, open **Add this device**, type the code and press the button. Touch ID (or the
   login password) confirms it, and the HUD is signed in.
3. Later, **Sign in with passkey** and Touch ID.

How it works: `hud/src/page.js` runs before the web app's page and gives it
`navigator.credentials`, so the page's own sign-in, approvals and sends work unchanged. A request
leaves the page as a navigation to `zephyr-hud://`, which the core cancels and reads; the core
signs (`hud/src/key.rs`) and hands the answer back. The core signs only for the server in
`hud.json`, only while its page is the one shown, and writes the origin itself, whatever the page
says. The daemon checks the result like any passkey's.

The key is made in the Mac's Secure Enclave and never leaves it; each signature needs Touch ID or
the login password (`hud/macos/enclave.swift`). `hud-key.json` in the config folder holds the key's
encrypted form, which only this Mac's enclave can use, and a counter. A Mac with no Secure Enclave
(Intel without a T2 chip) cannot sign in from the HUD. To take the HUD's access away,
`zephyr web rm hud` on the server. On Linux, where the HUD is only developed, the key is a plain
file and nobody is asked.

## Settings

`hud.json` in the app's config folder (macOS: `~/Library/Application Support/dev.syloop.zephyr.hud/`),
every key optional:

```json
{ "url": "https://zephyr.example.ts.net/", "stuck_key": "Alt+Shift+Space", "toggle_key": "Alt+Shift+KeyH" }
```

`url` must be `https://` (or `http://127.0.0.1`/`localhost` for a local test). Keys use Tauri's
shortcut names (`Alt` is Option, `Super` is Command). A change counts from the HUD's next start.
Only the server's own pages load in the HUD: other links open in your browser or mail app.

## Getting a build

The `hud` workflow (`.github/workflows/hud.yml`) runs on a PR or push that touches `hud/`, and by
hand (`gh workflow run hud.yml --ref BRANCH`). Its macOS job leaves an unsigned universal app,
artifact `zephyr-hud-macos` on the run's page, kept 14 days. On the Mac:

```sh
unzip zephyr-hud-macos.zip && xattr -dr com.apple.quarantine "Zephyr HUD.app"
open "Zephyr HUD.app"     # the HUD shows the probe page; the tray icon has the menu
```

The first Option+Shift+Space may ask for nothing; if a shortcut does nothing, check System Settings ›
Privacy & Security for a prompt. To build yourself: `cd hud && npx @tauri-apps/cli@2.13.1 build
--bundles app` on a Mac with Rust 1.95. On Linux, `cargo clippy` needs WebKitGTK 4.1 headers (the
workflow lists the packages); build in a container.

## Checks (on the Mac, by hand)

The design's M1 checks (1), (2) and (4). Each needs a real Mac, so CI cannot do them. Checks 1 to 4
passed on the owner's Mac on 2026-12-24, over another app; over a real Meet call, 1 and 5 are open.

| # | Check | How | Pass |
|---|---|---|---|
| 1 | The HUD does not take the focus | Meet in front (also full screen), click into Meet's chat, press Option+Shift+Space | The probe count goes up; Meet's chat keeps the caret; the probe says "focus elsewhere" |
| 2 | Global shortcut | Same, with another app in front | Count goes up every press, once |
| 3 | Korean input in the HUD | Click the probe's box, type 회의 메모 테스트 with 2-Set Korean | Every syllable composes and commits once; the candidate window shows above the HUD |
| 4 | Stays put | Drag and resize, quit from the tray, open again | Same place and size |
| 5 | Screen share | Share the screen (and the window) in Meet | Write down whether the HUD shows to the others. It is meant to: nothing hides it |
| 6 | Signing in | Set `url`, start again, add the HUD with a code, then sign out and in | Touch ID asks each time; the Meetings screen opens; `zephyr web` on the server lists the key |
| 7 | Stuck in a meeting | Start a practice meeting in the HUD, put another app in front, press Option+Shift+Space | The hint shows in the HUD and the other app keeps the focus |

If a check fails because Tauri cannot do it, the design's fallback is a small Swift sidecar for
that part alone (the on-hold MagicW files), not a rewrite.

## Notes

- `macOSPrivateApi` is on (the panel needs it), so the app can never go to the Mac App Store.
- The HUD is an ordinary window: screen sharing shows it.
- The crate is its own workspace with its own `Cargo.lock`, so neither `ci.yml` nor `cargo deny`
  over the daemon covers it; the `hud` workflow runs its checks.
