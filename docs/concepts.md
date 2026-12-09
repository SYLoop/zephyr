# Concepts

[← README](../README.md)

The words the other pages use, in plain terms. [DESIGN.md](../DESIGN.md) has the exact rules.

| Term | What it means |
|---|---|
| **rpi** | The coding agent zephyr runs ([pi-rust](https://github.com/bigfish1913/pi-rust)), as a child process in RPC mode (`rpi --mode rpc`). Zephyr adds everything around it; the model calls and tools are rpi's. |
| **The daemon** | `zephyr run` inside the container: it keeps rpi running, reads every channel and does the scheduling. The `zephyr` command on your machine (the host CLI) sets it up and talks to it. |
| **`main`** | The one long conversation all your channels share. A message from Discord and one from the terminal land in the same conversation, tagged with where they came from. |
| **Owner** | You: the people allowed to talk to the agent on each channel. Anyone else is ignored. |
| **Account** and **failover** | One sign-in with an AI provider. With several, zephyr moves to the next when one is rate limited or its provider fails. |
| **Task** and **job** | A task is background work the agent starts itself and reports on; a job runs on a schedule you or the agent set. |
| **Approvals**, **card** and **`/ok`** | Before the agent sends a message, posts or pays, zephyr can hold the action and show you a card with a number. `/ok N` lets it go, `/no N` refuses it. |
| **Preset** | How much is held: `manual` (everything consequential waits), `semi`, or `full` (nothing waits). See [Approvals](approvals.md). |
| **Strong channel** | A channel trusted to loosen a protection, by default the terminal (`zephyr attach`, `zephyr chat`) and a passkey-signed decision in the web or phone app. A chat app alone cannot turn a protection off. |
| **Private facts** | Values you list (a phone number, an address) that zephyr checks every outgoing message for, and holds or blocks. |
| **Vault** | Logins and API tokens you save for the agent. It uses them by name and never sees the value. See [Vault and cards](vault-and-cards.md). |
| **Surrogate** (`zsur_…`) | The stand-in the agent holds in place of a vault token. zephyr's proxy swaps in the real value only on the way to the host the token is bound to. |
| **Network floor** | The container's network rules: the agent's processes reach the internet only through zephyr's proxy, which refuses private addresses and unlisted ports. See [Network](network.md). |
| **Skill** and **connector** | A skill is instructions the agent may follow; a connector is an MCP server that gives it tools. The agent can draft either, and you approve them. See [Skills and connectors](skills-and-connectors.md). |
| **Passkey** | How the web and phone apps prove it is you: a key on your device that signs each sign-in and approval. |
