# Desktop HUD (M1)

What the meeting helper shows over a call or an editor on a Mac: the mode, where you are and the
time left, until a key asks for the next words. It is a Tauri app in `hud/` with two windows:

- **The HUD**: transparent, as wide as the screen, above the menu bar and a full-screen call, on
  every Space. It shows the web app's `/hud.html` (`assets/web/hud.js`) and takes no click, and the
  keyboard only while you type a question. The design is the owner's of 2026-12-25; an interview has
  shapes of its own (below).
- **Zephyr**: an ordinary window with the web app (`meeting.js`), to sign in, prepare and wrap up. It
  opens by itself when the HUD needs a sign-in and when a meeting ends, and from the menu.

## A call and a coding test: three shapes

| Shape | When | What |
|---|---|---|
| **Pill**, 360 x 32 (440 with a longer label), its words 20 points, in the middle right below the menu bar, at the right edge in a coding test; at the very top over a full-screen call (split around a notch) | always, while a meeting is live | the mode, a cue for where you are, the minutes left as a number and a thin bar |
| **Line**, 360 wide under the pill | a tap of Option+Shift+Space | the next thing to say in a few big words, the rest small under it; a tap again goes on |
| **Card**, 360 wide, over code at the right edge | while Option+Shift+Space is held | the whole list: your lines, your stories and what each is good for, the requirements, your steps |

A line nobody presses again goes dim after 20 seconds and folds into the pill after two minutes; a tap
brings the same one back. Nothing moves, blinks or makes a sound. The HUD speaks English.

**What is big.** Up to nine words show whole. Of a longer line the words before its first comma show big
and the rest small, or the ones you tapped in **Choose other words**.

**The keys**, all global (Tauri's plugin). All but the first and the last are taken only while a meeting
is live, so your editor has them the rest of the time:

| Key | Does |
|---|---|
| Option+Shift+Space | tap: your line, then the next. Hold: the whole list, until you let go |
| Option+Shift+/ | words to say when your mind goes blank; with **AI hints** on, they follow, one a press. In a coding test with **AI plan and hints** on: a nudge, two methods, the steps, code with blanks; held, the answer. In the list: one down |
| Option+Shift+M | a mark. Held, on a call or in an interview: type two or three words of the question, `part 1 / part 2`; they stay over your answer. In an interview the story that fits them comes up |
| Option+Shift+B | one back |
| Option+Shift+C | in an interview: the coach's notes off, or on again |
| Option+Shift+0 | asks whether it is over; the same key again ends it |
| Option+Shift+G | keeps the list open. In an interview: folds the steps still to come, or shows them again. In a test: what is not checked off yet, one at a time (tap: yes; Option+Shift+/: not yet) |
| Option+Shift+H | hides or shows the HUD; in an interview the time left stays. A new call always begins in sight, and while it is hidden the Zephyr window says so |
| Option+Shift+1 to 9 | only while the list is up: opens that story, or checks off that requirement |

The menu bar's icon has the same for the mouse, and **End the call**.

**What it says unasked** is only what the clock knows, in the pill, which turns white for 20 seconds: the
last 5 minutes (10 in a coding test) with what you have not asked yet,
3 minutes on picking a method, 12 minutes on one step, a break every 20 minutes, and a planned start
15 minutes before (**When**, in the prep). The first tap after *5 min left* opens the thing not asked.

**What comes up when:**

| | Before (tap; hold for the card) | During | Blank | After, in the Zephyr window |
|---|---|---|---|---|
| **Call** | the goal, what you promised and what they promised last time, then the first words | your lines, then the goal, then **How I will end** | words to buy time, ask again, your ending (first in the last 5 minutes) | what you promised and until when, what they promised, then a short thank-you |
| **Interview** | your stories by name, short answers and questions | the story step by step (next section) | your line for a blank mind, then the three hints where they are on | one line to try next time, and the stories you marked |
| **Coding** | the first move | the problem a sentence at a time, the example, 3 minutes to pick a method, the steps with a sentence to say aloud, the checks before handing in | the hints; with approved aids, where you were | one line; the step that took longest |

**How long you have talked.** With **Tell me when I talk for 2 minutes** ticked for a meeting (off by
default, never in a real coding test), the app listens to how loud your microphone is while that meeting
is live, and the pill says *You've talked 2 min · ask one back* once you have gone on for two minutes; a
pause of 4 seconds starts over. It works only with earphones (Bluetooth, USB or the jack), since over
speakers the other side would count as you. The pill says *Mic on* for as long as it listens, and why when
it cannot. Each tenth of a second becomes one number and is dropped: no sound, no words and no times are
kept or sent (`hud/macos/mic.swift`, `hud/src/voice.rs`). Steady noise is taken for the room; loud
typing for two minutes without a pause could be taken for you.

One more tap after the last line before the start begins the meeting; once it is time, the first tap
goes straight to the words to say.

**On the phone** the live meeting is a remote with the same lines: *Next line*, *Words to say*, *Everything*,
*Mark*, and *Back* in an interview. The desktop's Zephyr window has, during a call, only what needs
typing: the question, the requirements, an error; and the switches and the end. A question typed there is on
the HUD within a second, over whatever is up, and the window says so once it is.

**Hints from a model** (Claude Haiku), only with their switch on. The HUD keeps saying
*Practice · AI on*, or in a real one *AI on · they know*, and each one is marked **AI hint** (a built-in problem's own are *Hint*):

- an interview's nudge, hint and example answer, from the story card you are on;
- with **AI picks the story** on, which of your stories fits the question you typed (*AI picked it*);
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

## What may show: a switch for each

The last screen before an interview or a test has every feature with its switch, a preview drawn from
them, and templates on buttons: **Interview**, **Coding test**, **Time only**, and **My usual** once you
keep one on this device. What is off never shows, on any key, and the daemon does not even send it
(DESIGN §4.27).

| | Interview | Coding test |
|---|---|---|
| Yours to switch | **Time left**, **Notice at 5 minutes**, **Time on this answer** (each step next to its plan); **Speaking order (START)**, **Stories and keywords**, **My questions**, **Line for going blank**; the coach: **Filler words**, **Too quiet or not heard**, **Face out of frame** | |
| Told of first | **AI picks the story**, **AI hints**, **AI checks my answer** | everything: **Time left**, **Break timer**, **Where I was**, **My own steps**, **Requirements list**, **Reading help**, **Last checks**, **AI plan and hints** |

In a real one the second group is off at the start, and one of them shows only after you say the other
side was told and said yes. *What to say* has a sentence for it; Zephyr sends nothing. You can also ask as
the call begins: the HUD shows the sentence, and Option+Shift+1 is their yes, Option+Shift+2 their no.
Until then the label says *AI waits*. One more switched on asks again. A practice has nobody to ask.

*Try these in practice* starts a copy with the same cards and switches; the real one stays as it was.
With everything off nothing shows at all. Screen sharing shows the HUD as it is.

## An interview

One under the other, below the camera, so that your eyes stay near it:

- **The band**, about 700 wide: *My cards* (or that AI is on), the time left, and the steps of the
  answer, **S**ituation, **T**ask, **A**ction, **R**esult, **T**akeaway: done, now and to come. Over a
  full-screen call on a screen with a notch it goes below the notch.
- **The card**: what to say in the step on now, two or three short lines, your keywords in amber.
- **The rest**: a line for each step still to come, so that you see how the answer ends.
  Option+Shift+G folds them.

A tap of Option+Shift+Space opens the numbered list of your stories, short answers and questions; its
number (or a tap, for the next one not told yet) opens one, and each tap is one step on. Option+Shift+B
goes back. Nothing moves by itself. With **Time on this answer** on, a step half as long again as planned
says *Go on to Task* with that step's words, and after the answer the card has each step next to its plan
(15, 10, 43, 12 and 10 seconds). It all works with no AI and no microphone.

Hold Option+Shift+M and type two or three words of the question: the stories they fit come up while you
type. Nothing listens; without **AI picks the story** no model ranks them. A word of a story's name or of what you wrote it is
good for finds it, in any of its forms (*fail* finds *failure*, *led* finds *leadership*); a common word such as *team* finds nothing by itself, and *No card fits* is said rather
than a guess.

The list has room for nine, one a key. Your questions keep their places first; the setup screen names the
cards that do not fit, and those are still found by typing.

**Writing the stories.** For each of the five steps, up to three short lines (80 letters) and a few
keywords with commas. A step you leave empty says *not written yet* there and on the HUD: Zephyr fills in
nothing. Stories written before there were steps have their parts put where they belong, and the rest
empty. *Bring my cards from …* starts from your last interview's.

## The coach

It hears only your voice, and looks only at whether your face is in the picture. On in a practice; off in a
real call until you switch it on; never in a real coding test.

**While you talk**, one or two words at the top of the band for three seconds, at most every 20 seconds
(*Not heard* does not wait for that):

| Switch | Says | When |
|---|---|---|
| **Filler words** | *“um”* | you said um or uh; it comes about two seconds later, once two readings have it |
| **Too quiet or not heard** | *Too quiet*, *Not heard* | three seconds of speech far below your own usual, or below -44 dB; or no sound at all from the microphone for 10 seconds |
| **Face out of frame** | *Out of frame* | no face in the picture for about six seconds |

In a real call it speaks at most once an answer (one ends when you pause for four seconds) and three times a
call; *Not heard* is none of the three, and is said once a call. It never comes with a hint or while
you look for a story; *Not heard* and *Out of frame* then wait, and come as soon as they may if they are
still so. Option+Shift+C turns it off: the microphone and the camera close within a second (the microphone
stays only for the two-minute notice, if that is on), and what was counted before waits for the end. It is off
at the start of every real call, with **My usual** and with a practice you use for a call too. It does not say *slower* or *look up*: the studies for
those are weak.

**After it**, in the Zephyr window: three facts, one good moment and one thing to practise. About how many
filler words in 100 (the model misses an *uh* now and then), your longest answer, and your pace, or with **AI checks my answer** on, how many answers said how
they ended. After five practices each is next to the middle half of your own last ten: *Better than usual*,
*As usual* or *Below usual*; the pace is only faster or slower. There is no total, and nothing about nerves,
feelings, accent or looks.

**What is kept:** the numbers, with the meeting, and they go when it does. No sound, picture, words or
quotes. The words are read on your Mac. Only with **AI checks my answer** on, and in a real call after their
yes, the text of your answers goes once, after the end, to the server and on to Claude Haiku, which says how
many had a result and what was left out most; the text is stored in neither the server's files nor its log
(Anthropic may hold what is sent to its API for up to 30 days).

The switch may be turned during the call: what you say while it is off never leaves the Mac, turning it off drops
what was kept so far, and after their yes in the call it is what you say from then on.

**The model** that reads words on the Mac is NVIDIA's Parakeet TDT v3, run by
[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx). It is not in the app: the setup screen offers it, 672 MB,
once, from Hugging Face, and checks each file against its digest. `"speech_model": "v2"` in `hud.json` uses the older one, which can be
better with names. It is in memory only while a meeting needs it, about 1 GB. Without it the other two
switches still work.

Alone in a practice it needs no earphones, and turns the camera on itself. In a real call it needs earphones,
as the other side would count as you, and looks only while the call has your camera on.

## Writing for a call and a test

In a coding test the notes are your steps, in order. A pasted requirement line with an arrow (`[2, 7,
11], goal 9 → [0, 1]`) becomes the example. **More to have ready** in the prep has the ending, the line for
a blank mind, short answers, a sentence to say while coding and your last checks.

The HUD keeps its place in a meeting (the step, since when) on the Mac; the card on now is the
daemon's, so the phone and the HUD follow each other within 10 seconds.

Later: your own words ticked off as you say them, which needs a comparison on your own recordings first.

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
  "help_key": "Alt+Shift+Slash", "mark_key": "Alt+Shift+KeyM", "pin_key": "Alt+Shift+KeyG",
  "back_key": "Alt+Shift+KeyB", "end_key": "Alt+Shift+Digit0", "coach_key": "Alt+Shift+KeyC" }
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
Privacy & Security for a prompt. To build yourself: `cd hud && macos/speech-libs.sh && npx @tauri-apps/cli@2.13.1 build
--bundles app` on a Mac with Rust 1.95. On Linux, `cargo clippy` needs WebKitGTK 4.1 headers (the
workflow lists the packages); build in a container.

## Signing (not done yet)

macOS ties the microphone's permission to the app's signature. The build is unsigned, so a new version
is a new app to it and asks again. Signed with the owner's **Developer ID Application** certificate it should
keep the permission. The certificate stays on the owner's Mac: none of this runs in CI.

```sh
security find-identity -v -p codesigning     # is there a "Developer ID Application: ..." already?
codesign --force --options runtime --timestamp --entitlements hud/macos/entitlements.plist \
  --sign "Developer ID Application: NAME (TEAM)" "Zephyr HUD.app"
codesign --verify --strict --verbose=2 "Zephyr HUD.app"
```

`entitlements.plist` lets a signed app use the microphone and the camera. Notarizing (`xcrun notarytool submit`, then
`xcrun stapler staple`) is needed only for a Mac that downloads the app from the web.

## Checks (on the Mac, by hand)

Each needs the owner's Mac and eyes. The first HUD window passed focus, hiding, full screen
and Korean typing on the owner's Mac on 2026-12-24; of the three shapes only the pill has been on a
Mac. The `hud` workflow looks at the screen of a
Mac with the newest macOS itself (`hud/macos/see-through.py`): the pill right below the menu bar and
nothing of the bar covered, everything else showing through, nothing left when hidden, the pill at the
top over a full-screen window, and typing into the HUD over that window, which gets the keyboard back. Its screenshots are the run's artifact `zephyr-hud-screen`.

| # | Check | How | Pass |
|---|---|---|---|
| 1 | The pill keeps out of the menu bar | Start a meeting; then make Meet full screen, and look at the notch if there is one | It is right below the menu bar and covers none of it. In full screen it goes to the very top within 3 seconds |
| 2 | A tap and a hold type nothing | Caret in Meet's chat or an editor: tap Option+Shift+Space, then hold it for 2 seconds | The line, then the card while held; no character lands, and the caret stays |
| 3 | The other keys fit your editor | Option+Shift+/, M, G, B, C and 0, and 1 to 9 with the list up, in your editor with a practice live, then with none | Live: the HUD answers. None: the editor has them back. Else set another in `hud.json` |
| 4 | Clicks go through | Click the call's buttons under the pill's row and beside a line | They work as if the HUD were not there |
| 5 | Typing the question | In a call, hold Option+Shift+M, type a few words in English and in Korean, Enter, then type in the call's chat | The words are over your line; Meet stays in front, and the chat has the keyboard again |
| 6 | Reading at a glance | A real call, 60 cm away | The pill and a line are read in one look, and the other side does not notice |
| 7 | Screen share | Share the screen in Meet | Write down what the others see. Nothing hides the HUD |
| 8 | Signing in | Sign out and in again in the Zephyr window | Touch ID asks; the HUD comes back by itself within seconds |
| 9 | The microphone | Tick it for a call with earphones; start; talk; end the call | macOS asks once. The other side hears you as before. *Mic on* is there while the orange dot is, and both go within a few seconds of the end |
| 10 | The interview's band | A real interview on Meet, one story from end to end, in a window and full screen | The steps are read without leaving the camera for long; over a full-screen call it sits below the notch, and covers none of Meet's buttons |
| 11 | The coach hears you | Ten sentences with ten ums, then speak very softly for five seconds, in a practice | *“um”* within two seconds for most; *Too quiet* once. Write down how many it missed |
| 12 | The coach and the call | A real call with all three on, 20 minutes, screen shared once | The other side sees and hears you as before; the Mac stays cool; the camera's light goes off after the end |
| 13 | Its permission | Install the next version | Unsigned: it may ask again. Signed: it does not |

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
