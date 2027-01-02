# Zephyr

An always-on personal agent runtime written in Rust that runs in a single Docker container on your own machine, reaches you over your chat channels, and puts approval gates in front of consequential actions. You own the agent. You own the data. You own the machine.

[![CI](https://github.com/SYLoop/zephyr/actions/workflows/ci.yml/badge.svg)](https://github.com/SYLoop/zephyr/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/SYLoop/zephyr)](https://github.com/SYLoop/zephyr/releases)

![Zephyr at work: checking the morning mail, drafting replies, and waiting for an /ok before sending the summary](docs/assets/zephyr-demo.webp)

Zephyr keeps one AI agent running around the clock and lets you talk to it from wherever you
already are. Under the hood it drives the [`rpi`](https://github.com/bigfish1913/pi-rust) coding
agent (the image bundles the upstream `rpi` 1.5.0 release) and adds what an agent needs to run
unattended: channels, a schedule, background work, account failover, crash recovery, and a gate
that stops it before it sends, posts or pays on your behalf.

**It is for** people with a Linux machine that stays on, who want a personal agent they host
themselves and reach from their phone. **It is not** a hosted service, a team tool, or an IDE
assistant.

## What it does

- **Runs all the time.** It does scheduled jobs and long background tasks, survives crashes and
  restarts, and moves to your next AI account when one hits its rate limit or its provider fails.
- **Talks where you are.** A terminal UI (`zephyr attach`), Discord, iMessage, Telegram, Signal,
  a web app on your tailnet, and a phone app for Android and iOS ([`mobile/`](mobile/README.md)).
- **Asks before it acts.** Messages, posts and payments wait for your `/ok`, as far as you choose
  (presets `manual`, `semi` or `full`). Private facts, such as your phone number or address, do not
  leave unasked.
- **Keeps your secrets out of the model.** Passwords and API tokens live in a vault the agent can
  use but never read, and they are scrubbed from everything it sees.
- **Stays in its box.** One container with its own network rules: the agent reaches the web only
  through a proxy that zephyr controls.

New to the vocabulary? [docs/concepts.md](docs/concepts.md) explains the terms these pages use.

## What you need

- **Linux on x86_64** with **Docker** you can run without `sudo` (`docker version` works), BuildKit,
  and about **20 GB** of disk. arm64 works only when built from source; macOS and Windows hosts are
  not supported.
- **An account with at least one AI provider:** ChatGPT/Codex, Claude, Cursor, OpenCode Go,
  Antigravity, or an Anthropic API key.
- Optional: **Tailscale**, for the web app, the phone app and iMessage; **Rust 1.91+**, to build
  from source; a Mac running BlueBubbles, for iMessage.

## Quick start

```sh
git clone https://github.com/SYLoop/zephyr.git
cd zephyr
deploy/install.sh        # puts the zephyr CLI in ~/.local/bin, then starts the setup wizard
```

The wizard (`zephyr init`) asks for the one folder the agent may work in, signs in your AI
accounts, sets up the channels you pick, and asks how much the agent may do without asking you.
It ends with `zephyr doctor`, which checks everything. Running it again with Enter at every prompt
changes nothing.

Then talk to it:

```sh
zephyr attach            # the terminal UI
zephyr status            # is it up, and is anything waiting?
```

[docs/install.md](docs/install.md) has every option: installing without the script, the wizard
step by step, unattended setup, upgrading and removal.

## Everyday use

| You want to | Do |
|---|---|
| Talk to the agent | `zephyr attach`, or message it on any channel you set up |
| See what it is doing, or did | `/activity` in any channel |
| Approve or refuse what it asks | `/ok N` or `/no N` (the web and phone apps have buttons) |
| Stop it now | `/stop` (`/pause` and `/resume` hold it and let it go) |
| See or change a setting | `/settings` and `/set KEY VALUE`, or `zephyr config` |
| Check its health | `zephyr doctor` |
| Upgrade | `zephyr upgrade` |

`/help` in any channel lists every command; [docs/commands.md](docs/commands.md) is the full
reference.

## Documentation

| Page | What is in it |
|---|---|
| [Installing and running](docs/install.md) | Requirements, the installer and wizard, providers, upgrading, settings for self-hosters |
| [Commands](docs/commands.md) | Every `zephyr` command and chat command, and the terminal UI's keys |
| [Settings and limits](docs/settings.md) | `/set`, budgets and limits, standing rules, goals and persona |
| [Approvals](docs/approvals.md) | Presets, what waits for you and how, and what you are told |
| [Web app](docs/web-app.md) | The tailnet web app: passkeys, notifications, sending files, watching and taking over the desktop |
| [Channels](docs/channels.md) | Telegram, Signal, sending files, voice notes, phone calls |
| [Phone app](mobile/README.md) | The Android and iOS app: building it, enrolling, notifications |
| [Skills and connectors](docs/skills-and-connectors.md) | Teaching the agent skills and giving it MCP servers |
| [Browser and desktop](docs/browser-and-desktop.md) | The agent's browser and desktop, and watching it work |
| [Vault and cards](docs/vault-and-cards.md) | Logins, tokens and virtual cards the agent uses without seeing |
| [Network](docs/network.md) | What the agent can reach, and how to allow more |
| [Troubleshooting](docs/troubleshooting.md) | Where your data lives, backups, and what to do when something breaks |
| [Building the image](docs/building.md) | Your own image, smaller variants, voice and Signal |
| [Concepts](docs/concepts.md) | The terms these pages use |
| [Design](DESIGN.md) | How it works inside: the spec the code follows |

## Contributing and security

[CONTRIBUTING.md](CONTRIBUTING.md) covers the layout of the code, the tests and the checks a
change must pass; maintainers' release and CI notes are in [docs/maintainers.md](docs/maintainers.md).
Report a vulnerability as [SECURITY.md](SECURITY.md) says, not in a public issue.

The Claude provider runs Anthropic's Claude Agent SDK with your own subscription token; check that
unattended use fits Anthropic's terms ([more](docs/install.md#claude-subscription)).

## License

Zephyr is licensed under the [GNU Affero General Public License v3.0](LICENSE)
(AGPL-3.0-only). Versions up to commit `86f22fe` were released under the MIT
license and remain available under those terms; this change applies from the
commit that introduced it onward.

If the AGPL does not fit your use — for example, offering Zephyr as a hosted
service without publishing your modifications — a commercial license is
available. Contact <dev@sbyoon.com>.

The Zephyr name and logo are trademarks of Seongbin Yoon and are not licensed
under the AGPL. Forks must use a different name.

Contributions are accepted under the [Contributor License Agreement](CLA.md).
