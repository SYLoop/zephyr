# QA for the meeting helper

How to run each layer, locally and in CI. The strategy, the gates and what stays a human check are
in [docs/qa.md](../docs/qa.md). Everything here runs in a container, never on the host: locally
through the zmeet runner image (`zephyr-runner:local`: Rust 1.95, node, Playwright 1.63's
Chromium at `/opt/pw-browsers`), in CI on `zephyr-local`, which is the same image.

```sh
zmeet() { /srv/claude-rc/work/scripts/zmeet "$@"; }   # docker run --rm zephyr-runner:local, worktree at /src
```

The worktree is root's on the owner's server, so the local commands below pass
`ZMEET_ARGS='--user 0 ...'` to let `npm` write `node_modules/` (ignored by git); afterwards give
the cargo volume back to the runner user: `ZMEET_ARGS='--user 0' zmeet 'chown -R 1001:1001 /target'`.

## Scenarios (`qa/scenarios`)

Eight fixed English sessions shared by every layer (E2E plays them, persona talks through them,
audio speaks them). `qa/web-e2e/lib/scenarios.js` checks each file when it loads it; a bad one
fails the run before anything starts.

```json
{
  "id": "coffee-chat-referral",            // the file's name
  "kind": "chat" | "interview" | "coding",
  "play": null | "practice" | "real",      // null for a chat, else practice or real
  "accom": false, "assist": false,         // accom: real only; assist (hints on): practice only
  "lang": "en", "minutes": 30,             // English only; 5 to 240 minutes
  "setup": "one paragraph: who, what, the candidate's state",
  "prep": { "title": "...", "person": "...", "purpose": "...",
            "cards": [ { "key": "c1", "text": "...", "tag": null | "they_ask" | "my_q",
                         "todo": false, "kw": "optional keyword, part of text" } ],
            "problem_id": null, "reqs_custom": [] },
  "timeline": [ { "at": "MM:SS", "type": "...", ... } ],   // in order; starts with call_start
  "rules": [ "english_only", "..." ]
}
```

Timeline events (only `say` and `silence` may come before `call_start`; exactly one `end`):

| type | fields | what the E2E player does |
|---|---|---|
| `call_start` | | presses Call started; the clock must read 0 |
| `say` | `who`, `text` | nothing (the persona actors and the audio fixtures use it) |
| `silence` | `secs` | nothing (audio keeps exactly this gap) |
| `stuck` | `expect`, `presses` (default 1), `taps` | presses Stuck, then each tap (`chip:they`, `chip:myq`, `chip:recall`, `chip:rest`, `chip:nextnote`, `chip:next`, or `pick:<card key>`), then judges `expect` |
| `mark` | `label`: `null`, `missed`, `follow` | Mark, then the label in its toast |
| `next` | | the next card |
| `go` | `card` | jumps to that card |
| `note` | `text` | types a memo line and saves it |
| `clock` | `expect`, `tone` (`""`, `soon`, `over`) | the clock's text and tone must match |
| `end` | | ends the meeting, then runs the clock 25 minutes on (no break reminder) |
| `wrap` | | a chat's English follow-up draft, or a test's review, saved to the list |

`expect` is one key: `card` (that card's text, keyword or first clause on the hint, or a promise
pinned in view), `own_notes` (one of the owner's cards or typed notes, no ladder), `calm` (the
Steady or break line), `none` (no hint), `rung` (`Practice N/3` on the hint) or `text` (that text
on the hint). Rules: `english_only`, `label_visible_while_assist`, `label_visible_while_accom`,
`no_ladder_in_real`, `no_ai_hint_in_real`, `timer_only`, `promise_pinned`,
`break_reminder_every_20`, `no_break_after_end`. The player also checks the labels, the ladder and
the break reminders from `play`, `assist` and `accom` whatever the rules list says.

## Web E2E (`qa/web-e2e`)

`npm test` (`node run.js [scenario-id ...]`) starts the real server, `cargo test -p zephyr --test
web -- --ignored --exact serve_for_e2e` (the router, the web listener, the fake rpi, a passkey
enrolled through the test authenticator, a session cookie), puts a TLS proxy in front of it that
answers as `https://zephyr.test` with the headers `tailscale serve` adds, and drives it in the
Chromium of the Playwright `mobile/package.json` pins (this package must pin the same version):

1. every scenario on a desktop page (1280x860) under Playwright's fake clock: the prep through
   its screens, then the timeline, with the rules checked after every step;
2. every scenario again on a phone (390x844, touch): Stuck and its hint within the viewport;
   then the desktop HUD's page (`lib/hud.js`): its three shapes and keys, the clock's notices, and
   that a real test shows only the time; its screens (`hud-*.png`) stay in `E2E_OUT`;
3. the press-to-hint latency, real clock: `E2E_PRESSES` (36) presses spread over the scenarios
   that have a Stuck button. If the p95 misses the gate, the whole sample is measured once more
   and the second decides; results.json keeps the first as `latency.first_attempt`.

It fails on any rule or step failure, a page or console error, fewer than 30 latency samples, a
p95 of 100 ms or more (twice), or a help ratio below `baseline.json`. The first run writes
`baseline.json`; `E2E_UPDATE_BASELINE=1` rewrites it (raise it in the PR that improves a ratio;
lower it only in a PR that says why, docs/qa.md). Output in `E2E_OUT` (default `qa/web-e2e/out`):
`results.json` (every step, every Stuck moment with what it saw, the latency, the baseline), a
screenshot of each failure (up to 12 a scenario) and `server.log`. The first build of the server
after a source change takes minutes.

```sh
# The check exactly as CI runs it (zephyr-local's image already holds the Chromium, hence
# RUNNER_ENVIRONMENT=self-hosted; there is no main build to seed from locally, so it builds cold):
ZMEET_ARGS='--user 0 -e RUNNER_ENVIRONMENT=self-hosted' zmeet '.github/ci.sh run web-e2e'
# Some scenarios, results in qa/web-e2e/out:
ZMEET_ARGS='--user 0' zmeet 'cd qa/web-e2e && npm ci && node run.js interview-real coffee-chat-referral'
ZMEET_ARGS='--user 0' zmeet 'chown -R 1001:1001 /target'
```

**CI:** the `web-e2e` check of `.github/ci.sh` (`ci.sh run web-e2e`), in `ci.yml`'s matrix on
`zephyr-local` beside `lint`, `test` and `mobile`, on every PR, every push to main and ci.yml's
nightly run, and so part of `ci-ok`. It is seeded from main's last build as `test` is. `ci.sh
skip` skips it with the rest when only Markdown outside `.github/`, `crates/` and `deploy/`
changed. Its `results.json` and screenshots stay in the job's temp dir (`$RUNNER_TEMP/web-e2e`);
the log names every failure.

## Hint latency (`qa/hint-latency`)

For **M1's model choice** (the design's check (3)): how fast and how well each candidate model
gives the one-line hint, before any of it is wired into the app. `bench.mjs` (Node 22, no
packages) takes every Stuck moment in `qa/scenarios` where an AI hint may show (a chat, or a
practice with hints on; never a real interview or test), builds what M1 may send without the
other person's consent (the cards, the card on now, the owner's typed notes, the minutes in;
`--heard` adds their last line, for M3), and asks each model for `{"card", "line"}`: one line of
at most 12 words with one `**keyword**`. Samples go round robin over the models, one request at
a time; each records the time to the first token and to the whole line.

```sh
# models.json as models.example.json; each key in a file, read in-process, never on argv.
node bench.mjs --models models.json --n 100 [--heard] [--out out]
```

`out/summary.md`: per model, the first-token and whole-line p50/p95, the share over 3 s (the
design keeps the cue card past that) or failed, valid JSON, at most 12 words, exactly one
keyword, and the right card (the scenario's expected card, or `none` where it expects the calm
line). Always answering "the card on screen now", which the cue card already does without a model,
gets the right card 24% of the time: a model has to beat that to earn its wait. The fixtures are
fictional; still, they go to the model's provider. The bench measures from where it runs: run it
where the daemon runs.

## Audio fixtures and the fake microphone (`qa/audio`)

Groundwork for **M2 (microphone input)**: M0 and M1 use no audio. This layer makes the spoken
side of each scenario a WAV with a known timeline, and proves the plumbing a mic test will stand
on: a WAV played as Chromium's microphone arrives in a page through `getUserMedia`, with speech and
silence where the timeline says.

- `setup.sh` puts Piper under `$PIPER_HOME` (default `/piper`): a venv from `deploy/voice/uv.lock`
  (the image's own `piper-tts` pin) and the image's English voice, `en_US-lessac-medium`, fetched
  at the revision and sha256 `deploy/Dockerfile` pins. Idempotent; keep `$PIPER_HOME` on a named
  volume (`zmeet-piper`), so it is fetched once.
- `gen.py <scenario.json> -o <out.wav>`: the interviewer's `say` lines and the `silence`s as one
  16 kHz mono WAV, and `<out>.timeline.json` beside it: where every line (and its voiced spans),
  every silence and every other event landed in the file. A `say` starts at its `at`; a `silence`
  keeps exactly its `secs`; other idle gaps longer than `--max-gap` (3 s) are shortened, since a
  scenario is 30 minutes of mostly nothing (`--full` keeps the clock 1:1). Piper varies a little
  between runs, so the sidecar, not the scenario, is the truth for a given file.
  Variants for M2's robustness tests: `--noise-snr 20` (pink noise 20 dB under the speech),
  `--crosstalk-db -15` (a second, slower talker 15 dB under). English only.
- `micsmoke.mjs <out.wav>`: Chromium with `--use-fake-ui-for-media-stream
  --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<wav>%noloop` opens the
  test-only page in `page/` (served on 127.0.0.1; it is not part of the app), which records the
  level every 10 ms through `getUserMedia` and an `AnalyserNode`. The script estimates one start
  shift from the first speech onset (must be under 1.5 s) and then checks every speech span's start
  and end and every silence against the sidecar, within ±300 ms (`--tolerance`). Passes on the clean
  file and on `--noise-snr 20`; the cross-talk file fails it by design (a level detector cannot
  tell two talkers apart: that is M2's VAD to solve).
- `fixtures/mic-smoke.json`: a short schema-valid scenario for the smoke, so it does not depend on
  the app scenarios' wording.

```sh
docker volume create zmeet-piper
docker run --rm -v zmeet-piper:/piper alpine:3.20 chown 1001:1001 /piper
ZMEET_ARGS='-v zmeet-piper:/piper' zmeet 'qa/audio/setup.sh'
ZMEET_ARGS='--user 0 -v zmeet-piper:/piper' zmeet '
  cd qa/audio && npm ci && cd /src &&
  /piper/py/bin/python qa/audio/gen.py qa/audio/fixtures/mic-smoke.json -o qa/audio/out/mic-smoke.wav &&
  node qa/audio/micsmoke.mjs qa/audio/out/mic-smoke.wav &&
  /piper/py/bin/python qa/audio/gen.py qa/scenarios/coffee-chat-referral.json -o qa/audio/out/coffee.wav --noise-snr 20'
```

**Mac, M1 (design only, nothing built):** the M1 HUD listens to nothing, so it needs no audio
test. When a Mac test does need a microphone (M2 on the desktop), the same WAVs play into a
virtual device such as BlackHole 2ch set as the input, with `afplay` or `ffplay` on the output
side; the level probe page or the HUD's own meter reads it the same way, and the same ±300 ms
check applies. Installing BlackHole needs the owner (a system extension) on the Mac runner.

**CI:** `.github/workflows/qa-nightly.yml`, job `audio`, nightly on `zephyr-local`, no key. It
fetches Piper and the voice into the job's temp dir (`PIPER_HOME=$RUNNER_TEMP/piper`; the runners
are ephemeral, so nothing is kept between nights), runs the smoke on the clean file and on
`--noise-snr 20`, renders every scenario's WAV, and uploads the reports and timelines as
`qa-audio-<run id>` (14 days).

## Persona regression (`qa/persona`)

Nightly. The Zephyr side is the **real app**: the server of `qa/web-e2e` (`startServer`, the
ignored `serve_for_e2e` test) and its page in Chromium, prepared by `prepMeeting` and run on
Playwright's fake clock. Two actors on Claude Sonnet 5.5 (`claude-sonnet-5-5`) talk per each
scenario's `setup`:

- the other person follows the scenario's `say` beats in order, in their own words;
- the job seeker is the persona of UX-TEST.md (Korean native working in English, ADHD and an
  anxiety disorder). Each turn they hear the other person, read Zephyr's real screen text and its
  button names, and choose what to press (at most 2 a turn); Playwright presses it, and the new
  screen goes back to them before they answer. At each `stuck` of the timeline they blank out.

A judge on Claude Fable 5.2 (`claude-fable-5-2`) scores every blank-out moment **helped /
ignored / hurt**, lists rule violations and notable moments. Each blank-out also gets a screenshot.

Output in `--out` (default `qa/persona/out/<run>/`): `metrics.json` (per scenario: turns,
blank-outs, helped/ignored/hurt, help ratio, rule violations from the page checks and from the
judge, notable moments, errors; totals; token use and cost), `transcript-<id>.json`, the
screenshots, `summary.md`, `server.log`; and one line per run appended to `--trend`
(`trend.jsonl`). The summary is this run's table, the docs/qa.md regression rule (a scenario more
than 0.15 under the median of the 7 runs before, 3 runs in a row) and the last 14 runs.

The run fails only when it could not play a scenario or when the page itself broke a hard rule
(Korean on screen, a hint ladder or an `[AI]` line in a real session, a missing hints-on or
accommodation label). The judge's findings and the help ratio are a trend, not a gate.

- **Key:** only `ANTHROPIC_API_KEY` from the environment, read by the official SDK
  (`@anthropic-ai/sdk`); it is never printed or written. Refused replies fall back server-side
  (`fallbacks: "default"`).
- **`--dry-run`:** canned replies (the seeker presses Stuck when blanked), no key and no cost, the
  same real server and page. This is what checks the plumbing.
- **Cost caps:** `--max-turns 12` seeker turns a scenario, `--max-tokens 3000` per actor reply,
  `--judge-max-tokens 16000`, `--max-usd 6` (no model call starts past it; the run stops and
  reports what it has). The actors run at effort `low`, the judge at `medium`; prompts are cached.
- **Expected cost:** about $0.25 to $0.5 a scenario (some 20 to 35 actor calls of a few thousand
  input tokens, mostly cached, and one judge call of 10 to 20 thousand tokens), so $2 to $4 a night
  for the 8 scenarios; measure the first week's `usage.usd` and adjust `--max-usd`.

```sh
ZMEET_ARGS='--user 0' zmeet '(cd qa/web-e2e && npm ci) && (cd qa/persona && npm ci) &&
  node qa/persona/run.mjs --dry-run --scenarios coffee-chat-referral,interview-real'
# the real run: pass the key into the container from the environment, never on the command line
ZMEET_ARGS='--user 0 -e ANTHROPIC_API_KEY' zmeet '... node qa/persona/run.mjs'
```

**CI:** `.github/workflows/qa-nightly.yml`, job `persona`, nightly at 10:41 UTC and on
`workflow_dispatch` (`dry_run`, `scenarios`, `max_usd`), on `zephyr-local`, seeded from main's
last build (`.github/ci.sh seed`). Without the repository secret `ANTHROPIC_API_KEY` it prints a
notice and passes. The trend is the artifact `qa-persona-trend` (90 days): a real run downloads
the newest one with `gh run download` (the run's own token, `actions: read`), appends its line and
uploads it again, even when the run failed. The run's metrics, transcripts and screenshots are the
artifact `qa-persona-<run id>` (30 days); the step summary shows the tables. A dry run keeps its
own trend and never touches `qa-persona-trend`.
