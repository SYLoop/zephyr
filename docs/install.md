# Installing and running zephyr

[← README](../README.md)

## Self-hosting

Zephyr runs on your own machine with nothing of this project's owner in it but the defaults below,
each of which you can change.

**What you need.** Linux on x86_64 (arm64 only from source: the published image is amd64, and the
Claude Agent SDK path in the image is the x64 one), Docker with BuildKit that you run as your own
user (`docker version` works without `sudo`), and about 20 GB of disk. Optional: Tailscale (for the
web app and iMessage) and `gh` signed in.

**Get the CLI.** From a clone, `deploy/install.sh` (see [Quick start](../README.md#quick-start)), or
`cargo install --locked --path crates/zephyr`.

`deploy/install.sh` copies the CLI out of `ghcr.io/yansigit/zephyr:latest` into `~/.local/bin/zephyr` (Linux
x86_64; a failed pull logs in to ghcr.io with your `gh` token), or builds it with
`cargo install --locked --path crates/zephyr` when the pull fails and `cargo` (1.91 or newer) is
there; `--from-image` or `--from-source` picks one, `--no-init` stops before the wizard, and
arguments after `--` go to `zephyr init`. It checks Docker answers as you and warns when Docker's
disk has under 20 GB free. It installs no Docker or Rust (it names their install pages), never
runs `sudo`, `curl` or `wget`, and writes nothing but the one binary. On a machine that already
has zephyr (the container, `~/.zephyr-daemon`, `~/.zephyr` or a `~/.local/bin/zephyr`), it refuses:
`zephyr upgrade` is the way there. With `ZEPHYR_REPO` set, a CLI built from source upgrades from that
repository; one copied from the image upgrades from the repository the image was built for, so
keep `ZEPHYR_REPO` set (install.sh says so) unless that image was built with `ZEPHYR_BUILD_REPO`.

```sh
# Without Rust (Linux x86_64, from the public image on ghcr.io)
docker run --rm --entrypoint cat ghcr.io/yansigit/zephyr:latest /usr/local/bin/zephyr > ~/.local/bin/zephyr && chmod +x ~/.local/bin/zephyr
```

**Get the image.** `zephyr init` pulls `<repo>:<CLI version>` if you can read the registry.
Otherwise build it: `zephyr up --build` builds `deploy/Dockerfile` here, and since the provider
sources are public it needs no token. For a smaller image without the owner's provider sources, see
[Building the image](building.md#building-the-image) and what it leaves out. To use your own registry, build
the CLI with it (`ZEPHYR_BUILD_REPO=registry.example.com/you/zephyr cargo install --locked --path
crates/zephyr`), build the image with `--build-arg ZEPHYR_BUILD_REPO=registry.example.com/you/zephyr`,
and push it there as `<repo>:<version>` and `<repo>:latest`. Run `docker login` for that registry
yourself: your `gh` token only ever goes to ghcr.io.

`zephyr init` checks Docker, asks for the projects folder the agent may work in, pulls the image
(`docker login ghcr.io` with your `gh` token when needed; it builds locally when it cannot pull),
starts the container, signs in the providers you pick, sets the failover order and the channels,
asks which approvals preset to start in (`manual`, `semi` or `full`; `[approvals] preset` in
`zephyr.toml`), whether to add private facts (hidden prompts, as `zephyr facts add`) and whether to
set up the [web app](web-app.md#web-app) (it needs Tailscale with HTTPS certificates), then runs `zephyr
doctor`. Adding iMessage offers the Tailscale forward to its webhook, and a port init added is
published by starting the container again. It prints the network mode (`--network host` turns
the agent's network floor off). Run again with Enter at every prompt, it changes nothing. A new install without a preset starts in `manual`. An install made before approvals
keeps sending as it did: its first start on this version writes `preset = "full"` and tells you once;
`/approvals manual` turns them on.

Providers: OpenCode Go, Antigravity, ChatGPT/Codex, Claude (through the Claude Agent SDK), Cursor
(through its agent service, tools included) and the Anthropic API key. Each sign-in is an account
under `~/.zephyr/accounts/<name>/`, listed in `[[account]]` in `~/.zephyr-daemon/zephyr.toml`; when one account is rate limited, the next takes over.

Without prompts:

```sh
zephyr init --non-interactive --projects ~/Projects \
  --account codex-main=openai-codex/gpt-5.5 --model openai-codex/gpt-5.5 --preset manual
zephyr login openai-codex --account codex-main
```

`--preset manual|semi|full` sets the approvals preset as `/approvals PRESET` does (a class you set
by hand that is looser than the preset is cleared); without it a non-interactive `init` leaves
`[approvals]` out (which is `manual`) and asks for no facts.

**`zephyr init`, step by step.**

1. *Projects folder*: the one folder of yours the agent may work in (besides its own home).
2. *Providers and failover*: pick the providers to sign in. Each sign-in is an account, and when
   there are several you set the order they take over in.
3. *Discord*: create an application in the Discord Developer Portal, add a bot, and copy its
   token (init asks for it at a hidden prompt). Invite the bot to a server you are in, so you can
   send it direct messages; it reads DMs only. Your user id comes from Developer Mode, then Copy
   User ID. DMs you send while zephyr is down are picked up when it is back (as on iMessage:
   the last day, at most 200; `[discord] lookback_hours` and `backfill_limit`),
   except that an `/ok`, `/no`, `/stop`, `/pause` or `/vault grant` sent over 10 minutes before
   is not carried out: zephyr says it skipped it.
4. *iMessage*: a Mac running the BlueBubbles server, on your tailnet. Init asks for the webhook
   address (this machine's Tailscale IP and a port), the server URL, your iMessage handles and the
   server password, then offers the Tailscale forward to the webhook and prints the webhook URL to
   register in BlueBubbles.
5. *Approvals preset*: how much the agent may send without asking you ([Approvals and
   presets](approvals.md#approvals-and-presets)).
6. *Private facts*: values the agent may not send unasked.
7. *Web app*: needs Tailscale with HTTPS certificates; a yes runs `zephyr web setup`
   ([Web app](web-app.md#web-app)).
8. *Network*: the agent's network floor is on by default; `zephyr init --network host` turns it
   off, and `--network bridge` turns it back on ([The agent's network](network.md#the-agents-network)).

**Upgrading.** With a registry: `zephyr upgrade`. From source: `git pull && cargo install --locked
--path crates/zephyr && zephyr up --build`.

**Your data, backups, removal.** See [Where things live](troubleshooting.md#where-things-live), [When something goes
wrong](troubleshooting.md#when-something-goes-wrong) and `zephyr uninstall [--keep-data]`.

**The knobs**, each with its default:

| Knob | Where | Default |
|---|---|---|
| `ZEPHYR_REPO` | environment, at run time | the build-time value, else `ghcr.io/yansigit/zephyr` |
| `ZEPHYR_BUILD_REPO` | environment of `cargo install`, baked into the CLI | unset: `ghcr.io/yansigit/zephyr` |
| `ZEPHYR_IMAGE` | environment | unset: `<repo>:<CLI version>`. Set, one exact image, with no versioned upgrades |
| `ZEPHYR_CONTAINER` | environment | `zephyr` |
| `ZEPHYR_SRC` | environment, for `zephyr up --build` | the source tree the CLI was built from |
| `RPI_PACKAGE_REPO`, `RPI_PACKAGE_REF` | `deploy/Dockerfile` build args | `yansigit/rpi-package` at a pinned commit; an empty repo leaves it out |
| `PLUGINS_REPO`, `PLUGINS_REF` | `deploy/Dockerfile` build args | `yansigit/rpi-provider-plugins` at a pinned commit; an empty repo leaves it out |
| `ZEPHYR_BUILD_REPO` | `deploy/Dockerfile` build arg, baked into the image's CLI | unset: the CLI's default (image.yml sets `ghcr.io/<repository>`) |
| `RPI_BIN` | `deploy/release.sh` and the ignored real-rpi tests | the pinned rpi path in `release.sh` |
| `ZEPHYR_GH_REPO` | `deploy/runner/start.sh` | `SYProds/zephyr` |
| `ZEPHYR_GH_ORG` | `deploy/runner/start.sh` | `SYProds` |
| `ZEPHYR_RUNNER_GROUP` | `deploy/runner/start.sh` | `syprods-local` |
| `ZEPHYR_RUNNER_REPOS` | `deploy/runner/start.sh` | `zephyr agent-governance platform-labs gsd-codex-plugin pyblock` |

## Claude subscription

The Claude provider runs Anthropic's official Claude Agent SDK, signed in with your own token from
`claude setup-token` (`zephyr login claude-code` runs it in the container). Anthropic's terms govern
using a subscription unattended; check that your use fits them.
