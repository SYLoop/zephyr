# Releasing, CI and keeping rpi current

[← README](../README.md)

## Releasing

From a clean `main` that matches `origin/main`, after the change is merged:

```sh
deploy/release.sh 0.2.1   # the image changed: publish it and upgrade the live install
deploy/release.sh --cli   # only the host CLI changed: reinstall it, publish nothing
```

Every PR runs fmt, clippy (`-D warnings`, Rust 1.95 as the image) and the tests, and `cargo deny check
advisories bans` (`.github/workflows/ci.yml`, see [CI](#ci)). The script stops at the first problem,
and first at a version that is not above `Cargo.toml`'s. It runs fmt, clippy and the tests, then
the real-rpi suite (`ZEPHYR_REAL_RPI=1 cargo test -- --ignored`) against the pinned binary, fetched
when it is missing; with no binary it stops (`RPI_BIN=<path>` points it at another copy; the default
is the pinned path). Then it sets the version in `Cargo.toml` (the CLI pulls
`ghcr.io/syloop/zephyr:<version>`), commits and tags `v<version>`, pushes both at once (`git push
--atomic`: the commit and the tag land together or not at all), and waits for the image workflow. Then it installs the CLI into `~/.cargo/bin` (from the
clean tree, so nothing uncommitted ships) and runs `zephyr upgrade <version>`.

`zephyr upgrade` waits until nothing is in flight: a message the agent is answering, a job run, a
background task or an `exec` command. Replies waiting for a channel (a notice for a TUI nobody has
attached, say) and messages held by `/pause` don't count, since they never clear by themselves. After
30 minutes busy it gives up and says to send `/stop` and run it again. Then it backs up `state.db`,
`zephyr.toml`, `vault.toml` and `host.toml` as `~/.zephyr-daemon/<file>.<old version>.bak`
(migrations only go forward; the newest 5 versions are kept) and replaces the container. `zephyr
upgrade <older version>` goes back, restoring that version's backups, also after `zephyr down` and
offline when the image is still local. `zephyr up`, `doctor --fix` and `init` back up the same way
when the running container is another version than the CLI's.

`zephyr up` stops the old container (so its daemon drains) and keeps it as `zephyr-old` until the
new one runs; if the new one cannot be created, the old one is put back. `.env*` files under the
projects folder are masked from the agent at each `up` (not inside `.git` or `node_modules`; a path
with a comma cannot be masked and is named in a warning).

The image workflow smoke-tests the built image (zephyr, rpi, the policy plugin and every extension)
before it pushes, and tags `:<version>` and `:latest`. It runs on GitHub-hosted runners, or on
this machine's runner (below, building on its rootless BuildKit, without the smoke test) when
`ZEPHYR_CI=local` or GitHub refused a hosted job this month and started none since (see CI
below). If the image run itself is refused for minutes, `gh run rerun <id>` (the whole run, not
`--failed`) plans again and builds here. `gh workflow run image.yml --ref <branch>` builds a test
image (`:dev`) without pushing it; `-f local=true` builds it here.

### CI

The phone app's APK is built apart from CI, on the owner's `zephyr-local` runners: `.github/workflows/android.yml` (on a `v*` tag, or `gh workflow run android.yml`), signed with the key in the repo's secrets (mobile/README.md "Build in CI").

CI runs on GitHub's runners and on the owner's own, label `zephyr-local`, at once, and gets by
with either. `.github/ci.sh` holds the placement and the checks; the jobs are:

- `plan` decides where everything goes, from repo variable `ZEPHYR_CI`:
  - unset or `both`: everything here, costing no hosted minutes however often a PR is pushed,
    but for the nightly run (09:17 UTC), whose `test` runs on GitHub-hosted, a clean 2-CPU
    machine, so GitHub's environment, and the `hosted` path below, are still tested daily. If
    GitHub refused a hosted job (spending limit or quota) this month, and no hosted job has
    started since, everything goes here too for the rest of the month; the first run of the next
    month tries hosted again. To try sooner, after a raised limit, run
    `gh workflow run ci.yml -f hosted=true`: it tests on GitHub-hosted whatever was refused, and a
    hosted job that starts ends the refusal.
  - `local`: everything here (`gh variable set ZEPHYR_CI --body local`).
  - `hosted`: everything on GitHub, for when this machine is down. `plan` needs a runner too, so
    in the other modes a run waits (up to a day) while no `zephyr-local` runner is online.
- `plan` also says when no checks are needed, and `ci-ok` then passes saying why: every file a PR
  changed (against its base) or a push changed (against the commit before it, every commit it
  brought), both sides of a rename counted, is Markdown outside `.github/`, `crates/` (which
  embeds files) and `deploy/` (whose `SKILL.md` files ship in the image); no test reads
  `README.md`, `DESIGN.md` or `CLAUDE.md`. Or the push to main is the merge of a PR whose head has
  the same tree (the PR was rebased onto main) and passed: a successful `ci.yml` run of that pull
  request, whose own `ci-ok` check-run, made by GitHub Actions in that run's check suite, passed (a
  check-run of the same name from another workflow or app counts for nothing). A force push, a new
  branch, or anything the API does not answer runs everything, and so do the nightly and manual
  runs. A PR's newer push cancels its older run; a push to main and the nightly run are never
  cancelled, and a cancelled run posts no failed `ci-ok`.
- Two checks, each compiling once, side by side on the two runners: `lint` (shellcheck, fmt,
  `cargo deny check advisories bans`, clippy) and `test`, the whole suite in one `cargo nextest
  run` (`.config/nextest.toml` profile `ci`). A test that passes only on its one retry is listed
  as flaky in the job summary; one that hangs is killed after 3 minutes.
- `mobile`, beside `lint` on its runner, checks the phone app (`mobile/`): `npm ci`, `tsc
  --noEmit`, the jest tests and the Playwright flow in `mobile/test/ui` against its stub server,
  in the Chromium of the Playwright `mobile/package.json` pins. On `zephyr-local` that Chromium is
  the runner image's (`/opt/pw-browsers`), and the check fails, saying to rebuild the runners
  (`deploy/runner/start.sh up`), when the image's version (`/opt/pw-browsers/version`) is not
  the pin; on GitHub's runners `ci.sh` fetches it (`npx playwright install --with-deps
  chromium`). It builds no Rust. A Playwright bump in `mobile/package.json` needs the same version
  in `deploy/runner/Dockerfile` (`ARG PLAYWRIGHT`) and a rebuild of the runners before it merges.
- `web-e2e`, beside them on `zephyr-local`, runs the meeting helper's browser tests
  (`qa/web-e2e`, qa/README.md): `npm ci` there, then its runner builds and starts the real server
  (the ignored test `serve_for_e2e` in `tests/web.rs`: router, web listener, fake rpi, a passkey
  enrolled through the test authenticator) behind a TLS front that answers as
  `https://zephyr.test`, plays every `qa/scenarios/*.json` on the phone remote under Playwright's
  fake clock, opens every window in light and dark, goes through the desktop HUD's page key by key,
  and measures the press-to-line latency. It fails on a broken rule (the AI and aids labels, no hint
  and nothing unapproved in a real session, no Korean
  on an English meeting, the clock and break reminders), a p95 latency of 100 ms or more, or a
  help ratio below the committed `qa/web-e2e/baseline.json`. `qa/web-e2e/package.json` pins the
  same Playwright as `mobile/package.json` (the check refuses another), so on `zephyr-local` it
  uses the runner image's Chromium, and it seeds its build from `zephyr-ci-cache` as `test` does;
  on GitHub's runners `ci.sh` fetches Chromium as for `mobile`. Its `results.json`, and a
  screenshot of each failure, are in the job's `$RUNNER_TEMP/web-e2e`.
- `real-rpi`, a third check, runs the ignored tests against the pinned rpi release: `ci.sh` fetches
  the Dockerfile's x86_64 tarball, checks it against its sha256 and that `rpi --version` is the pin,
  then runs `ZEPHYR_REAL_RPI=1 cargo test --workspace -- --ignored` with `RPI_BIN` set to it. It is
  added when the pinned rpi is what is tested: on the nightly run, on an `rpi-bump/*` branch, when
  the commit moves `RPI_VERSION` (or its parent cannot be read), and on `gh workflow run ci.yml -f
  real_rpi=true`. It runs on `zephyr-local` (x86_64 only) and `ci-ok` counts it. `rescue` never
  reruns it past a failure.
- `rescue` runs here, after them, each check GitHub did not start (failed with no runner and no
  step; the job's annotation says why). A check that started and failed is never rescued. Its
  token only asks the Actions API which checks those are; the step that runs them has none.
- `ci-ok` passes when every check passed on its own runner or through `rescue`. It is the one
  check to gate merges on (`gh pr checks <n>`). A rescued run still shows the refused job's red X;
  under the monthly rule that happens at most once a month, at the first refusal, not each night.

`rpi-bump.yml` proposes an rpi bump and starts this workflow on its branch for the `real-rpi` check
(below); `image.yml` as above. `qa-nightly.yml` (docs/qa.md) follows `ZEPHYR_CI` too, and
`-f hosted=true` runs it on GitHub-hosted whatever the variable says.

The runners come from `deploy/runner/start.sh up [N]` (default 2), from the image
`deploy/runner/Dockerfile` builds: GitHub's runner image with Rust 1.95, nextest, cargo-deny, gh,
tmux, python3, shellcheck, Node 22 and the Chromium the phone app's Playwright flow drives. Each
gets `ZEPHYR_RUNNER_CPUS` (default 12) CPUs and `ZEPHYR_RUNNER_MEMORY` (default 24g), and `warm`
below 6 CPUs and 12g (`ZEPHYR_WARM_CPUS`, `ZEPHYR_WARM_MEMORY`): 30 at most, on a machine of
28, with all three busy at once, which is rare and only slows them down. They are ephemeral: a
runner registers with `--ephemeral`, takes one job, and its container is removed when it exits;
systemd user unit `zephyr-runner@<i>` (which `up` installs, running a copy of the script in
`~/.local/share/zephyr-runner/`) starts a fresh one from the image.
The checkout, the cargo registry and target dir, the home and anything a job's code wrote there go
with its container, and the next job cannot run what an earlier one left behind.

A job still starts warm. Systemd timer `zephyr-ci-warm` (`start.sh warm`, every 10 minutes) reads
`heads/main` with the owner's `gh`; if it moved, it fetches that commit's tarball and, in a
throwaway container from the runner image, started as a runner is (the runner user, no
capabilities, no-new-privileges), builds what `lint` and `test` compile into Docker volume
`zephyr-ci-cache`, in a folder of its own renamed into place when done; then `/cache/current`
points at it in one rename (the build before is kept for a job still copying it). Every runner
mounts that volume read only; a job copies main's build into its own target dir (about 10 s for
12 GB) and touches its checkout, so every file of the branch is newer than anything copied. The
dependencies then come from the copy; the workspace's own crates are rebuilt every time,
incrementally from main's build (34 s to compile what both checks need, against 219 s cold;
without incremental compilation the copy is 8 GB but that takes 104 s). Why PR code can never
write it: the writer is outside Actions, on the host, and builds only main's commit; a runner's
mount is read only, whatever label a PR's workflow file picks; and no workflow names the volume.
A PR can read main's build, which it could build itself. What this trusts, as the releases do, is
that only the owner's own merges reach main: this repo has no branch protection, so a
workflow a PR from this repo starts can ask for `contents: write`, and a PR that edits `.github/`
needs a person to read it before it is merged. A job runs as the runner
user with no capabilities, no-new-privileges and no sudo. Run `up` again after changing the
Dockerfile or the limits: each slot's next job uses them, and a runner started otherwise (or one
from before ephemeral runners, with its `zephyr-runner-<i>-work` volume) is unregistered once
idle, never mid-job, and replaced. `deploy/runner/start.sh down` stops the units and unregisters
the runners. `up` turns on linger (or says the command), so the units outlive a logout. The units
reach GitHub with `gh`'s own login (`~/.config/gh/hosts.yml`); if `gh` keeps it in a keyring a
user service cannot reach, put `GH_TOKEN=<token>` in `~/.config/zephyr-runner/env` (mode 0600). A
failed login or registration retries after 20 s, doubling up to 10 min.

The rootless BuildKit (`zephyr-buildkitd`) answers only a client with the certificate `up` makes
(mTLS; the CA and keys in `~/.config/zephyr-runner/buildkit/`, 0700) and stores as repo secrets
`BUILDKIT_CA`, `BUILDKIT_CERT` and `BUILDKIT_KEY`, which `image.yml` alone reads. A test job on
the same network can reach the daemon but not use it. Each build step runs in its own process
namespace (BuildKit's sandbox). A release (a `v*` tag) built here uses no cache at all, so what a
branch's image build left in the cache never reaches a release. The runners register with
the `SYLoop` organization (`ZEPHYR_GH_ORG`), in runner group `syprods-local` (`ZEPHYR_RUNNER_GROUP`),
which admits only the repos in `ZEPHYR_RUNNER_REPOS`, and the public ones among them only while the
owner has "Allow public repositories" on in the group's settings (`up` never turns it on); `warm` builds `SYLoop/zephyr`'s main
(`ZEPHYR_GH_REPO`). They and the rootless BuildKit
sit on their own Docker network with no Docker socket, no access to the host's files and no route
to its localhost; services the host serves on all interfaces (SSH, ComfyUI, ...) are still
reachable.

**Mutation testing, by hand.** After changing a security decision in `egress.rs` (`public`,
`decide`, `target`, `parse_allow`, the DNS reader) run `cargo install --locked cargo-mutants`, then
`cargo mutants -f crates/zephyr/src/egress.rs -F 'in (in4|in6|public|private_ok|entry|parse_allow|target|refused|decide|Decrypted::for_this_host|hop_by_hop|encoded|dns_answers|hosts_with|allow_script)$' -j 1 --test-package zephyr -C=--lib -- egress::`
(about 100 mutants, 40 s each); give each mutant it reports `MISSED` a unit test, or a reason it
cannot matter. One is known and harmless: `&&` to `||` in `target`'s digit check, since `url`
refuses the same ports (`+443`) after it. Not a CI job.

### Keeping rpi current

`.github/workflows/rpi-bump.yml` proposes a bump each day at 21:17 UTC, when crates.io has a newer
`rpi-tui` than the Dockerfile's `RPI_VERSION`, and merges a tested one in a sweep at 22:47, 00:47
and 03:47 UTC. It proposes the highest release that is not yanked, was published on crates.io at
least 5 days before, and whose binaries and `.sha256` files on the GitHub release (what the pins
name) have not been uploaded again or changed for 5 days either, so a bad upstream release has
5 days to be caught before it runs on the runners. By hand: `gh workflow run rpi-bump.yml [-f
version=X.Y.Z]` proposes that version at any age (the way to take a security fix at once). While
that PR is open the daily run takes it up in place of the 5-day-old release, makes it again on a
newer main (unless a file it pins changed after the PR was opened), and opens no lower PR beside
it. `gh workflow run rpi-bump.yml -f merge=true` only looks for a tested bump to merge. It never
releases: tag as above to ship an image with the new rpi.

`propose` runs `deploy/bump-rpi.sh` in edits-only mode, in a step with no token. It moves every pin:
the Dockerfile's version and both sha256s (from the release's own `.sha256` files, checked against
the tarballs), `RPI_PIN`, the `=` Cargo pins and `Cargo.lock`, fake-rpi's `--version` and the
real-rpi test path. The new binary is never unpacked or run, and nothing is built. The one commit
goes to `rpi-bump/v<version>`, the PR is opened or updated, and `ci.yml` runs on that branch with
`real_rpi=true`: the ordinary checks, plus `real-rpi` (above). A new commit always gets a CI run;
an unchanged one gets one only if none exists. The PR's body says whether the change is a pure pin
move (`bump-check.py verify`, run on the edited tree before the PR opens).

A branch is the bot's only while `github-actions[bot]` both wrote and committed every commit on
it. One you amended, rebased or added to is yours: propose never replaces it and never closes its
PR. The bot's own PR for a lower version is closed when a newer release is proposed, unless it is
one commit on the current main with its CI running or passed, which the sweep may still merge. To
decline a bump, close its PR: the daily run does not propose that version again (`-f
version=X.Y.Z` does).

`merge` never checks out or builds the PR. Of the open `rpi-bump/v<version>` PRs above the pin it
takes the highest whose commit has proof: the newest `ci.yml` run started by `workflow_dispatch`
for that exact commit (a cancelled one aside) has `ci-ok` and `real-rpi` passing, so a later run
that failed takes an earlier pass back, and a lower version you proposed by hand is merged while
the newest release's PR is red. It fetches the commit, requires it to be one commit on main, and
reads its diff as bytes: `bump-check.py patch` gates them, `git apply` applies them to main's
checkout, and `bump-check.py verify` checks what git wrote, which must equal the commit's tree. Only then does it
fast-forward `main` to that commit. A `main` that moved meanwhile refuses the push, and GitHub marks
the PR merged when it lands. The steps that apply the diff hold no token, and the commit CI
tested is the commit main gets.

A bump that is not a pure pin move, such as one that needs another crate moved in `Cargo.lock`, is
still proposed, with its PR saying "Not auto-merged"; a person merges or fixes it. A failing
`ci.yml` run leaves the PR open with its run linked. The sweep skips the PR, and propose does not
start CI again for that commit. A person pushes a fix to the branch or merges by hand.

The repo needs "Allow GitHub Actions to create and approve pull requests" (Settings > Actions >
General). No secret is needed: a PR opened with `GITHUB_TOKEN` starts no `pull_request` run, so
propose dispatches `ci.yml` itself, and dispatched runs always run. A future required-check ruleset
on `main` would need a GitHub App token, since checks from `workflow_dispatch` runs do not satisfy a
ruleset. `deploy/bump-rpi.sh [version]` does the same edits locally. With no version it takes the
newest release at any age, not the daily run's 5-day-old one, and unless `RPI_BUMP_EDIT_ONLY=1` it
unpacks that binary and runs it as you to check its version. `release.sh` fetches the pinned
binary when it is missing.
