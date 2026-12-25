# Desktop HUD (M1)

What the meeting helper shows over a call or an editor on a Mac: nothing but the mode, where you are
and the time, until a key asks for the next words. It is a Tauri app in `hud/` with two windows:

- **The HUD**: transparent, as wide as the screen, above the menu bar and a full-screen call, on
  every Space. It shows the web app's `/hud.html` (`assets/web/hud.js`) and takes neither the focus
  nor a click. The design is the owner's of 2026-12-24.
- **Zephyr**: an ordinary window with the web app, to sign in, prepare, keep notes and wrap up. It
  opens by itself when the HUD needs a sign-in and when a meeting ends, and from the tray menu.

## The three shapes

| Shape | When | What |
|---|---|---|
| **Pill**, about 300 × 22 in the middle, right below the menu bar; at the very top over a full-screen call (split around a notch) | always, while a meeting is live | the mode, where you are, a bar of the time left |
| **Two lines**, 380 wide right under the camera | a tap of Option+Shift+Space | the next thing to say, or one step of the code; a tap again goes on to the next |
| **Card**, under the camera on a call, at the right edge over code | while Option+Shift+Space is held | where you are in the call or story; the requirements while reading, all the steps while writing |

A line nobody presses again goes dim after 20 seconds and folds into the pill after a minute; a tap
brings the same one back. Nothing moves, blinks or makes a sound. The HUD speaks English.

**The keys**, all global (Tauri's plugin). The last three are taken only while a meeting is live, so
your editor has them the rest of the time:

| Key | Does |
|---|---|
| Option+Shift+Space | tap: the line, then the next one. Hold: the card, until you let go |
| Option+Shift+/ | help, one step deeper each time. In a coding practice with hints on: nudge, two methods, pseudocode, code with blanks, answer. In an interview: words to buy time first, then the hints in practice. On a call: a sentence to ask again |
| Option+Shift+M | a mark, for a thought to come back to; the pill says when |
| Option+Shift+G | keeps the card open; the pointer works on it, so requirements can be checked off |
| Option+Shift+H | hides or shows the HUD |

**What it says unasked** is only what the clock knows, in the pill, for 20 seconds: the last 5 minutes
(10 in a coding test) with what is still open, 90 seconds into an answer, 3 minutes on picking a
method, 12 minutes on one step, a break every 20 minutes, and a planned start 15 minutes before (set
**Starts at** in the prep).

**What comes up when:**

| | Before (tap; hold for the card) | During | Stuck | After, in the Zephyr window |
|---|---|---|---|---|
| **Call** | the goal, then the first words. Card: who it is, the goal, what you promised, last time's open to-dos with the same name included | your cue cards; **To end** comes last | Option+Shift+/: a sentence to ask again, then your ending (the ending first in the last 5 minutes) | *What did you promise?* goes to the to-dos |
| **Interview** | your stories by name, then your **If I go blank** line | the story part by part. Card: its parts and its numbers | Option+Shift+/: your line for a blank mind, then two stories to choose from (tap: the first, Option+Shift+/: the second), then in practice the hints | practice: one story to go over again, from the ones you marked |
| **Coding** | the first move | the problem a sentence at a time, the example, 3 minutes to pick a method, the steps with a sentence to say aloud, 3 checks before handing in (tick them with Option+Shift+G and a click) | Option+Shift+/ | practice: the stage that took longest |

One more tap after the last line before the start begins the meeting; once it is time, the first tap
goes straight to the words to say. The two stories are picked by the words you typed about the
question, else the ones you have not told yet: nothing listens, and no model ranks them.

**Hints from a model** (Claude Haiku), in a practice with hints on and nowhere else. The pill keeps
saying *hints on*, and each one is marked **AI**:

- an interview's nudge, hint and example answer, from the story card you are on;
- all five steps for a coding problem of your own, made from the requirement lines you pasted;
- with a step of the code on the line, Option+Shift+/ first shows how that step is written in Python,
  once a step; the next press goes deeper;
- an error pasted in the Zephyr window in plain words, there and on the HUD.

They need a key, kept in the server's vault as its own service, which the agent never sees:
`zephyr vault add service hints --provider anthropic` asks for it. Nothing is sent until you press for a
hint, and then only what it is made from: that card, those lines, that step or that error. One line
takes about a second, a problem of your own about three, once. Without the key, or when no usable answer
comes in time, an interview gets the hints it always had, and the rest is not offered. A model can be
wrong, and can add to a story: an answer with a number that is not on your card, or mostly words that
are not, is thrown away, but read an example answer once before you make it yours.

**The rules are the web app's** (DESIGN §4.27), and the daemon keeps them whatever the HUD asks: hints
and answers only in practice with hints on, and the pill says so all the while. A real interview shows
your own notes. A real test with the proctor's approval shows your own steps (the notes you wrote
before), the stages, the requirements, the problem's own example and text, your sentence to say aloud, your
checks and the clock; ask for every one of these by name. A real test
without it shows the time left, and no key does anything. Screen sharing shows the HUD as it is.

**Writing for it.** A story card with ` / ` between its parts is shown part by part; four parts are
named Situation, Task, Action, Result. In a coding test the notes are your steps, in order. Two or
three words typed as a note while a question is asked (in the Zephyr window or on the phone) stay
over your answer. A pasted requirement line with an arrow (`[2, 7, 11], goal 9 → [0, 1]`) becomes the
example. The prep has a section each for **To end** (calls), **If I go blank** (interviews), **Say while
coding** and **Before I hand in** (coding); left empty, the HUD has words of its own for all but the ending.

The HUD keeps its place in a meeting (the step, since when) on the Mac; the card on now is the
daemon's, so the phone and the HUD follow each other within 10 seconds.

Later: a signed and notarized build (now unsigned), and the rest of the design's 42 items: how long you
have talked, which needs the microphone.

## Signing in

WKWebView gives an app like this no passkeys, so the HUD is its own, as the phone app is. Add it
once, then sign in when a session has ended (30 days, or 7 unused):

1. On the server, `zephyr web enrol hud` prints a one-time code (`ABCDE-FGHJK`), good for 10 minutes.
2. In the Zephyr window, open **Add this device**, type the code and press the button. Touch ID (or the
   login password) confirms it, and both windows are signed in.
3. Later, **Sign in with passkey** and Touch ID.

How it works: `hud/src/page.js` runs before the web app's page in the Zephyr window and gives it
`navigator.credentials`, so the page's own sign-in, approvals and sends work unchanged. A request
leaves the page as a navigation to `zephyr-hud://`, which the core cancels and reads; the core
signs (`hud/src/key.rs`) and hands the answer back. The HUD's own window can ask for nothing. The core signs only for the server in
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
{ "url": "https://zephyr.example.ts.net/", "stuck_key": "Alt+Shift+Space", "toggle_key": "Alt+Shift+KeyH",
  "help_key": "Alt+Shift+Slash", "mark_key": "Alt+Shift+KeyM", "pin_key": "Alt+Shift+KeyG" }
```

`url` must be `https://` (or `http://127.0.0.1`/`localhost` for a local test). Keys use Tauri's
shortcut names (`Alt` is Option, `Super` is Command). A change counts from the HUD's next start.
Only the server's own pages load in either window: other links open in your browser or mail app.
Without a `url` there is only the Zephyr window, with a bundled page to try the keys on.

## Getting a build

The `hud` workflow (`.github/workflows/hud.yml`) runs on a PR or push that touches `hud/`, and by
hand (`gh workflow run hud.yml --ref BRANCH`). Its macOS job leaves an unsigned universal app,
artifact `zephyr-hud-macos` on the run's page, kept 14 days. On the Mac:

```sh
unzip zephyr-hud-macos.zip && xattr -dr com.apple.quarantine "Zephyr HUD.app"
open "Zephyr HUD.app"     # the tray icon has the menu
```

The first Option+Shift+Space may ask for nothing; if a shortcut does nothing, check System Settings ›
Privacy & Security for a prompt. To build yourself: `cd hud && npx @tauri-apps/cli@2.13.1 build
--bundles app` on a Mac with Rust 1.95. On Linux, `cargo clippy` needs WebKitGTK 4.1 headers (the
workflow lists the packages); build in a container.

## Checks (on the Mac, by hand)

Each needs the owner's Mac and eyes. The first HUD window passed focus, hiding, full screen
and Korean typing on the owner's Mac on 2026-12-24; of the three shapes only the pill has been on a
Mac. The `hud` workflow looks at the screen of a
Mac with the newest macOS itself (`hud/macos/see-through.py`): the pill right below the menu bar and
nothing of the bar covered, everything else showing through, nothing left when hidden, the pill at the
top over a full-screen window. Its screenshots are the run's artifact `zephyr-hud-screen`.

| # | Check | How | Pass |
|---|---|---|---|
| 1 | The pill keeps out of the menu bar | Start a meeting; then make Meet full screen, and look at the notch if there is one | It is right below the menu bar and covers none of it. In full screen it goes to the very top within 3 seconds |
| 2 | A tap and a hold type nothing | Caret in Meet's chat or an editor: tap Option+Shift+Space, then hold it for 2 seconds | The line, then the card while held; no character lands, and the caret stays |
| 3 | The other keys fit your editor | Option+Shift+/, M and G in your editor with a practice live, then with none | Live: the HUD answers. None: the editor has them back. Else set another in `hud.json` |
| 4 | Clicks go through | Click the call's buttons under the pill's row and beside a line | They work as if the HUD were not there |
| 5 | A card kept open | Option+Shift+G in a coding practice, click a requirement, click beside the card | The first is checked off, the second reaches the app below |
| 6 | Reading at a glance | A real call, 60 cm away | A line is read in one look, and the other side does not notice |
| 7 | Screen share | Share the screen in Meet | Write down what the others see. Nothing hides the HUD |
| 8 | Signing in | Sign out and in again in the Zephyr window | Touch ID asks; the HUD comes back by itself within seconds |

If a check fails because Tauri cannot do it, the design's fallback is a small Swift sidecar for
that part alone (the on-hold MagicW files), not a rewrite.

## Notes

- `macOSPrivateApi` is on (the panel needs it), so the app can never go to the Mac App Store.
- The pill keeps out of the menu bar: from macOS 27 on no app is told where the bar's icons are, and the
  front app's menus were never told. Whether the bar is on show comes from the system's window list every
  3 seconds: places only, no names or pictures, so macOS asks for no permission.
- Nothing hides the HUD from a screen share.
- The crate is its own workspace with its own `Cargo.lock`, so neither `ci.yml` nor `cargo deny`
  over the daemon covers it; the `hud` workflow runs its checks.
