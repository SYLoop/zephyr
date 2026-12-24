# Testing the meeting helper

How the meeting helper (DESIGN.md §4.27) is tested and what a person still has to check.
`qa/README.md` has the commands. The M1 to M3 sections are plans: nothing in them is built yet.

## Goals

1. **The hard rules never break.** No hint in a real session, the label on screen while hints are
   on, accommodation aids never a hint, meeting text nowhere but the meeting tables.
2. **The screen helps at the stuck moment.** The M0 simulation found the first build helped at
   about 3 of 27 stuck moments. That is now measured on every change (the help ratio, below).
3. **It is fast enough to read at a glance.** The cue card shows within 0.1 s of the press.
4. **Automate what a machine can judge and name the rest.**

## The layers

| Layer | Where | Runs | Gate |
|---|---|---|---|
| Unit | `crates/zephyr/src/meeting.rs`, `retention.rs`, `store.rs` | every PR (`test`) | all pass |
| Socket | `crates/zephyr/tests/web.rs` | every PR (`test`) | all pass |
| Real-server E2E | `qa/web-e2e` with `qa/scenarios` | every PR and push to main (`web-e2e`); ci.yml's nightly run | rules, latency, help-ratio baseline |
| Audio plumbing | `qa/audio` | nightly (`qa-nightly.yml`, job `audio`) | smoke passes |
| Persona regression | `qa/persona` | nightly (`qa-nightly.yml`, job `persona`) | the page breaking a hard rule fails the run; the rest is a trend |
| Manual | the owner | before a milestone is called done | checklist below |

The first two are part of `cargo nextest run`, the `test` check. E2E is the `web-e2e` check of
`.github/ci.sh`'s matrix, beside `lint`, `test` and `mobile`, so all three gate merges through
`ci-ok` (docs/maintainers.md "CI"). `ci.sh skip` skips the whole matrix, E2E included, only when
every changed file is Markdown outside `.github/`, `crates/` and `deploy/` (so a change to
`docs/qa.md` or `qa/README.md` alone runs nothing, while a change to `qa/scenarios/*.json` runs
everything), or on main's merge of a PR whose head passed on the same tree. The nightly layers
are `.github/workflows/qa-nightly.yml`, two jobs: `persona` and `audio`. Everything past the
first two runs on `zephyr-local`, in the runner image and its Chromium (`/opt/pw-browsers`), or on
GitHub's runners, which fetch theirs, when `ZEPHYR_CI` is `hosted`.

### Unit (`meeting.rs`)

- **Proves:** the rules as functions: `normalize`, the ladder's rungs, the wrap-up fill, the
  problems, the limits, the 90-day sweep, the schema steps.
- **Cannot:** show that a method is reachable, refused over the wire, or drawn correctly.
- **Flakes:** no clock or network here, so a flaky one is a bug.

### Socket (`tests/web.rs`)

- **Proves:** every `zephyr.meeting_*` method over the real web socket: each refusal (`assist` in
  real, `play` fixed after start, changes in `wrap`), the limits, and that after a whole meeting
  no file but `state.db` and no table but the meeting tables holds its text.
- **Cannot:** see the screen. A rule the server keeps can still be worded or drawn so a proctor
  misreads it.
- **Flakes:** nextest's `ci` profile retries once and lists a test that passed only on retry as
  flaky in the job summary. A meeting test on that list gets fixed that week.

### Real-server E2E (`qa/web-e2e`)

Playwright drives the real web app, served by the real router and web listener with a fake rpi and
an enrolled passkey (the ignored test `serve_for_e2e` in `tests/web.rs`, behind a TLS proxy that
answers as `https://zephyr.test` with the headers `tailscale serve` adds), at two sizes: desktop
(1280x860) and the phone (390x844, touch). Each scenario in `qa/scenarios` is played on the desktop
page under Playwright's fake clock, then started again on the phone.

- **Proves:**
  - each scenario's `rules` after every step: the hints-on label while `assist` is on and the
    accommodation label while `accom` is on (and no hints-on label otherwise), no hint ladder and
    no `[AI]` line in a real session, no Stuck and no hint in a timer-only coding test, a promise
    card pinned, no Hangul in an English session;
  - the clock: the call's start sets it to 0, `clock` events read the expected text and tone
    ("5 min left" turning `soon`, "Planned time reached", "+2 min" turning `over`), a break
    reminder every 20 minutes with accommodation and none without it, past the planned end or in
    the 25 minutes after the end;
  - the wrap-up: a chat's English follow-up draft, a test's review saved to the list;
  - on the phone, Stuck and the hint it opens are in the viewport without scrolling;
  - press to hint visible, **p95 < 100 ms** over at least 30 presses (36 by default, real clock),
    from the input event to the first frame with the hint drawn;
  - the help ratio of each scenario; and no console or page error.
- **Cannot:** judge whether a line reads well or anything about a real call. Its latency is a
  local server's, not the tailnet's. Chromium only: Safari on the owner's phone is not covered.
- **Gates:** every rule assertion passes; the latency gate holds; no scenario's help ratio is
  below `qa/web-e2e/baseline.json`.
- **Flakes:** no retries on rule assertions. A latency miss measures the whole latency sample
  once more and the second sample decides (results.json keeps the first as `first_attempt`),
  since a busy runner can add a few milliseconds; two misses fail. No fixed sleeps: the tests
  wait on the page or move the fake clock.

### Audio plumbing (`qa/audio`)

M0 has no audio; this layer keeps the fixtures and the fake microphone working until M2.

- **Proves:** the TTS fixtures (a scenario's `say` lines and `silence`s, spoken by the image's
  Piper voice into a WAV with a timeline beside it) play through Chromium's fake capture device
  into a page, and every speech span and silence arrives where the timeline says, within ±300 ms,
  on the clean file and with pink noise 20 dB under. Every scenario's WAV is rendered too, so a
  line the voice cannot speak shows up.
- **Cannot:** say anything about recognition quality, a real microphone, echo, or headphones.
- **Gate:** the nightly `audio` job. A failure blocks no PR but is fixed before M2 starts.

### Persona regression (`qa/persona`)

Two actors talk through each scenario's `setup`: the other person, following its `say` beats, and
the job seeker of UX-TEST.md (Korean native working in English, ADHD and anxiety), who reads the
real app's screen each turn, chooses what to press, and blanks out at each `stuck`. The app is the
real server and page of E2E, on the fake clock. A judge model scores every blank-out helped /
ignored / hurt and lists rule findings. Models, caps and commands are in `qa/README.md`.

- **Proves:** things only a reader notices: a confusing line, a control that cannot be found, a
  label that could mislead a proctor. Earlier persona runs found the phone's Stuck button below
  the fold and a promised reading aid that did not exist; nobody had written those assertions.
- **Cannot:** stand in for a person: no real gaze, sound or typing speed, and the actors make
  mistakes of their own, so each finding is checked against the app.
- **Gate:** the run fails only when a scenario could not be played or when the page itself broke a
  hard rule, found by the deterministic checks on the screen (Korean on screen, a hint ladder or
  an `[AI]` line in a real session, a missing hints-on or accommodation label). A violation the
  judge cites is a finding in the trend, not a failure. The judged help ratio and the findings
  per scenario are the trend.
- **Flakes:** model output varies, so one bad night is noise (the regression rule below). A
  finding seen twice becomes an E2E assertion where one can be written.

## Scenarios and the help ratio

A scenario (`qa/scenarios/<id>.json`, schema in `qa/README.md`) is one fixed English session:
`kind`, `play`, `accom`, `assist`, `minutes`, a `setup` paragraph, the `prep` (cards with `key`,
`tag`, `todo`, an optional `kw`; a coding test's `reqs_custom`), a `timeline` and the `rules` it
must keep. There are eight: two coffee chats, interview practice with hints, a real interview, a
real interview with accommodation, a real coding test with accommodation and pasted requirements,
a timer-only real coding test, and coding practice with hints. They include the simulation's
blank-out moments.

Timeline events, each with an `at` time: `call_start`, `say`, `silence`, `stuck`, `mark` (with an
optional `missed` / `follow` label), `next` (the next card), `go` (jump to a card), `note` (a memo
line), `clock` (what the clock reads, and its tone), `end` and `wrap` (the wrap-up). A `stuck` can
press Stuck more than once (`presses`) and then tap chips or pick cards (`taps`, such as
`chip:they` or `pick:c3`). Its `expect` is one of: a card (`{"card": "c1"}`), the owner's own
notes, the calm line, nothing, a ladder rung (`{"rung": 2}`, practice only) or a text on the hint.

**Help ratio** = stuck moments where the expected thing showed ÷ all stuck moments of the
scenario.

- **In E2E it is deterministic.** The test moves the clock to `at`, presses Stuck and asserts what
  is on screen.
- **In persona runs it is judged.** The judge reads each stuck moment and answers whether what
  showed would have helped this candidate, with a one-line reason. It is reported beside the
  deterministic number, never in place of it.

**Baseline.** `qa/web-e2e/baseline.json` holds each scenario's deterministic ratio; the first run
writes it and it is committed.

**Regression rule.** E2E: a scenario below its baseline fails the PR. Persona: a scenario whose
judged ratio is more than 0.15 below the median of the 7 runs before, 3 runs in a row, is a
regression to look at (the nightly summary lists it). One night is not.

## Known findings from the first E2E baseline

The first E2E run missed three kinds of stuck moment, and `qa/web-e2e/baseline.json` recorded the
ratios as they were. All three are fixed, and the baseline raised with them:

1. **Stuck repeated the last chip** (fixed). A faded hint now counts as closed: a press after the
   20 s shows the line for now (the current card, own note or where-was-I), as a first press does.
   Within the 20 s a press still shows the basis, then the chip again.
2. **Practice with hints never showed the calm line** (fixed). In an interview practice a press
   gives the card's own words (its keyword, rung 2, then the example answer), never the general
   nudge. In practice and accommodation, a press that would only repeat help already seen this call
   (the same card or where-was-I, in the same part of the clock: before the last 5 minutes, in them,
   over time) is most likely a blank-out off the cards, so it shows the Steady line; a second press
   within 20 s shows the card. The coding ladder is unchanged.
3. **"Where was I" left out the owner's own notes** (fixed). In an interview (practice, or real with
   accommodation) it shows the minutes in, the last few notes moved through up to the one on now,
   and the last typed memo; in coding practice, the owner's notes and last memo under the problem
   line, as accommodation coding already did.

Still missed, by design: a moment where the conversation is on another card than the one on now
(`interview-real` 21:20, `coffee-chat-mentor` 29:20, `coffee-chat-referral` 8:10). Without
listening (M2) the app cannot know which card is meant; the owner taps it in the list.

## M1 plans

### Mac HUD tests (not implemented)

The HUD's first version (`hud/`, [hud.md](hud.md)) is checked by hand on the owner's Mac first
([hud.md, "Checks"](hud.md#checks-on-the-mac-by-hand)); the `hud`
workflow only builds it. The automated tests below come once the checks have passed by hand.

The Tauri HUD needs a real macOS session, so these run on a macOS runner (which one is the
owner's decision: the tests need accessibility and screen-recording permission). Each replaces a
hands-on check in the roadmap's M1 list.

| Check | How |
|---|---|
| Focus is not stolen from Meet | With a browser window standing in for Meet, show the HUD and press Stuck. `NSWorkspace.frontmostApplication` and the AX focused element are unchanged, and a key typed next lands in the browser |
| The global keys (⌥⇧Space tapped and held, ⌥⇧/, ⌥⇧M) | Post them with `CGEvent` while the browser is frontmost; the HUD shows the line and the card, and the browser's own text field receives nothing |
| Korean IME in the memo | Switch the input source to 2-Set Korean with the TIS APIs (`TISSelectInputSource`), type key codes into the WKWebView memo, and read back composed syllables (한글, not ㅎㅏㄴ) |
| Visible in a screen share | Capture the display with ScreenCaptureKit while the HUD is up; the frame contains the HUD. The HUD must be visible to a share: this test fails if it is ever excluded |
| VoiceOver smoke | With VoiceOver on, the AX tree exposes one Stuck button, the label and the current line, in that order |

They run nightly and on changes to the HUD. Font scaling and how VoiceOver sounds stay manual.

### The hint-model latency gate

Chooses the default hint model and confirms the roadmap's target. The measuring part is
`qa/hint-latency` ([qa/README.md](../qa/README.md#hint-latency-qahint-latency)), run by hand for
now; the nightly gate below waits for the keys and the owner's choice of model.

- **Candidates:** Muse Ember 1.1, Haiku 5.5, Gemini 4 Hydrogen.
- **Prompts:** a fixed, committed set built from the practice scenarios' stuck moments (the
  product never calls a model in a real session).
- **Run:** 100 calls per model, streaming, timed from request to the first complete line.
- **Gate:** **p50 ≤ 1.5 s and p95 ≤ 3 s.** A call over 3 s counts as a miss, as in the product,
  where the cue card stays.
- **Quality:** a spot check of 20 lines per model against the one-line rule (12 English words or
  fewer, one bold keyword, drawn from the card), read by the owner before the default is chosen.
- **When:** nightly, never per PR: it costs money and a PR cannot change a provider's latency. A
  model that misses 3 nights in a row is flagged.
- **Keys:** read from OpenBao at run time by the nightly job; never printed.

## M2 and M3 plans (not implemented)

**M2, the owner's voice.** The `qa/audio` fixtures become the test set: English, Korean and mixed
sentences as TTS, plus the owner's own recordings, fed through a fake device (Chromium's fake
capture on Linux, BlackHole on the macOS runner). Measured per recogniser: word error rate
(character error rate for Korean) and time from end of speech to text. The targets are set from
the first measured comparison of on-device against gpu-server whisper. Also asserted: the
microphone indicator goes off when the button is released, and `who=me` text is stored as
`derived` and never run as a command.

**M3, consent.** Socket tests first: `meeting_line` without consent is refused; after a withdrawal
capture stops and the memory window is empty within 1 s; no line of the other party is on the
server's disk. Then E2E for the consent states on screen. The lawyer's review before M3 is not
replaced by any test.

## What stays human

- **One-second readability under real stress.** A test can time the pixels; only the owner, mid
  call, can say whether the line was read. Recorded after each real call.
- **The owner's real calls.** Two real video coffee chats per milestone. Models playing both
  sides miss what real people do.
- **A proctor accepting the accommodation label.** How a person in authority reads the label is
  that person's judgment, and getting it wrong costs the owner a test. Shown to a real person
  before first use.
- **Comfort.** Whether the helper lowers or raises anxiety. No direct evidence says cue cards
  help; only the owner's own report over several calls can.
- **Real Meet and platform quirks.** Meet's layout, a coding platform's focus rules, a browser
  update. A stand-in window cannot show these; a five-minute check on the real thing does.

## Cost and ownership

- **Persona cost (an estimate, not yet measured).** About $0.25 to $0.5 a scenario, so $2 to $4 a
  night for the eight scenarios; `--max-usd 6` stops starting model calls past $6. The first
  week's measured `usage.usd` replaces this figure.
- **Latency gate cost (M1).** 300 one-line calls a night: small beside the persona run.
- **Who reads the trend.** The nightly `persona` job writes one step summary (this run's help
  ratios, findings and cost, the regression rule's verdict and the last 14 runs), and keeps the
  trend in the artifact `qa-persona-trend`. Zephyr reads it and tells the owner only when a gate failed or the regression
  rule fired; the owner looks at the trend when a milestone closes.
- **When to update a baseline.** Raise it in the PR that makes the ratio better. Lower it only in
  a PR that says why (a scenario changed, an expectation was wrong), and the owner reads that PR;
  never to get a red run green. A changed scenario resets that scenario's persona median.
