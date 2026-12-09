# Settings, limits and standing rules

[← README](../README.md)

## Changing settings

Changes apply by themselves; nothing needs `zephyr restart`. The commands above, and hand edits to
`zephyr.toml` or `secrets.env` (seen within 5 s), go to the running daemon, which says what it did:

| Change | Applies |
|---|---|
| Budget, owners, time zone, `[auth]`, `[tasks]`, the pool order | at once |
| The model, on the same provider | at once, or after the reply in progress (rpi's `set_model`) |
| A model on another provider, the active account, extensions, connectors (`[[mcp]]`), subagents (`[[subagent]]`), a re-login | the agent restarts after the reply in progress; the conversation carries on |
| Discord, iMessage, Telegram, Signal, `[attach]`, `[web]`, `[agent]`, a secret | the daemon restarts itself in place once idle; waiting messages are kept |
| The attach port, the iMessage webhook's port | `zephyr config set` and `zephyr channel` start the container again to publish it; after a hand edit you are told, a minute later, to run `zephyr up` |

A file that does not load is not applied, and the daemon keeps its current settings.

Most settings are in one registry, so the same change works from a command, the panel in
`zephyr attach` (`/settings`), `zephyr config set` and the agent. `/settings` lists them; `/set KEY
VALUE` changes one, and `/set KEY VALUE for 2h` changes it for a while (30 seconds to 30 days): it
goes back by itself and you are told. The agent can read all of them. What it may change:

| Setting | The agent may |
|---|---|
| `tasks.parallel`, `browser.pace_ms` (raise it), `mcp.NAME.enabled` (a connector off), `settings.strong_channels` (remove a channel), the `budget.*` limits, the `approvals.*` modes and preset, `approvals.strong_only` (add `money`), `mcp.NAME.classes.TOOL` (put a tool in a class) | make it stricter at once (lower, off, fewer channels, a limit where there was none, a stricter mode or preset); you are told and `/set KEY OLD` puts it back. Its `/set` takes one word, so it can tighten approvals to `ask` but not to `delay 10` |
| `model`, `thinking`, `tasks.model`, `timezone`, `auth.*`, `approvals.currency`, `network.allow`, subagents, rules, removing a private fact or allowing it a target, and any change of the above that loosens | propose it: a card shows `KEY old → new` (or the exact `/subagent` or `/rule` text, up to 1500 characters), and `/ok N` applies it, `/no N` drops it |
| `owners`, `[discord]`, `[imessage]`, `[telegram]`, `[signal]`, `[attach]`, `[web]`, `[agent]`, `extensions`, `policy_plugin`, `rpi`, `home`, `state`, the `[[account]]` pool | nothing; edit `zephyr.toml` |

The agent may also save a new private fact at once (it only makes the check stricter); you are told
its name, and `/facts rm NAME` removes it.

`network.allow` lists what the agent may reach beyond public addresses on ports 80 and 443, which
need no entry: exact `HOST:PORT` pairs, comma separated, with no wildcards, e.g.
`/set network.allow imap.gmail.com:993, github.com:22, homeassistant.lan:8123`. A listed name may
be on your LAN or tailnet; loopback, link-local addresses (cloud metadata) and the container itself
are refused even when listed. The value is the whole list, so include the entries you keep. A
change applies to the next connection.

The `budget.*` limits, `network.allow`, `settings.strong_channels`, the `approvals.*` settings (the currency too: it
changes what an `auto N` cap lets through), the connector tool classes and the private facts are
protected: raising a limit, adding a channel, changing the currency, or loosening an approval or a
fact is accepted only from a strong channel, by default `zephyr
attach` and the chat socket that `zephyr chat` and the host CLI use (`[settings] strong_channels`;
the TUI can't be removed).
From Discord or iMessage it is refused, and a proposal that needs one stays waiting for it, so a
stolen chat session can lower a limit but not lift it. An approval is checked when you give it: if
the setting changed since the card was made, `/ok` says so and drops the proposal, and a waiting
`/subagent` or `/rule` proposal goes stale when the subagents or the rules change. The agent never
removes or replaces a time limit you set.

From any channel: `/model` shows the models, `/model PROVIDER/MODEL` switches (to the account on that
provider), `/thinking` shows how hard the model thinks and `/thinking LEVEL` or `/thinking next`
changes it from the next request (kept until the daemon restarts), `/status` shows the agent's account and model, `/reload` re-reads the files, and `/new` (or `/clear`)
starts a fresh conversation (memory and rules carry over; the old one stays in `sessions/`), and
`/switch` lists the earlier ones (with their names and first words) and `/switch ID` goes back to
one. `/rename NAME` names the current one; `zephyr attach` shows the name in its header.
`/fork` copies the conversation as it stands and carries on in the copy (the original stays, for
`/switch`). `/export` writes the conversation as markdown to
`<projects>/zephyr-exports/<session>-<YYYYmmdd-HHMM>.md`, owned by you on the host.
`/btw QUESTION` asks a side question about the conversation, even mid-reply: a throwaway agent with
no tools answers it as `[btw] …` from a copy of the conversation, which is left as is.
`/undo` takes your last message and its reply out of the agent's context (files it changed stay
changed, see `/rollback`; another `/undo` goes one further back), `/undo N` the last N (up to 20),
`/retry` does that and sends the message again, and `/compact [INSTRUCTIONS]` has rpi summarise the
conversation so far to make room and tells you how much it kept. These and `/fork` wait for the
agent to finish (or `/stop` it). `/usage [DAYS]` lists
the spend per day and per account over the last 7 days, or `DAYS`.
`/help` lists these commands on any channel (in the terminal chat it opens the help panel).
`/login` signs an account in from here: `/login` lists the provider ids, `/login PROVIDER [ACCOUNT]
[MODEL]` starts an OAuth sign-in and needs no re-exec (a key or a token is refused — it is typed in
`zephyr attach`, which masks it), `/login paste ADDRESS` finishes yours with the `127.0.0.1` address
the browser could not open (never a token), and `/login cancel [ID|PROVIDER]` stops the ones you
gave up on.
The first account of an empty install does restart the agent once, when idle: there is nothing for
it to start on until that account exists.

In `zephyr attach` only: `!COMMAND` runs `bash -c COMMAND` as the agent in its home (60 s at
most, the first 50 KB of output kept) and shows the output and exit code; it goes to the agent in
front of your next message (not a `/` command), and Esc on an empty composer drops it instead.
`/shell [zsh]` opens an interactive login shell as the agent in place of the UI; exit it to come back.
Esc twice on an empty composer, with the agent idle, opens a rewind list of your messages in this
conversation, newest first: picking one sends `/undo N` back to before it and puts it in the
composer to edit and send again.

`ZEPHYR_CONTAINER` (default `zephyr`) and `ZEPHYR_IMAGE` choose another container or image, for
example to test beside a live install.

## Limits

`[budget]` in `zephyr.toml`, all optional: `daily_tokens` and `daily_cost_usd` pause the gateway
for the rest of the UTC day, also when you lower one under what the day has spent already.
`daily_cost_usd` counts only the cost a provider reports; one that reports none (the Cursor
provider, for one) adds nothing to it, so give such a model `daily_tokens` as well. `zephyr
status` and `zephyr doctor` point out usage it misses: an account's, with `[[account]]`s, else
the day's, on the `spend:` line.
`/resume` of that pause overrides the limits it was paused over, as they are, until midnight UTC;
changing one of them ends its override, and raising a limit over the day's spend ends the pause
by itself; `run_turns` and `run_minutes` stop one run that
goes on too long, and you are told why. A job run also stops after 30 minutes. Neither is set
by default, and a main run that repeats a step without getting anywhere (not the same failing
call, which zephyr stops after 5 tries) is bounded only by them: `/set budget.run_minutes 30`
caps every run at half an hour.

## Standing rules

`/rule never push to main` adds a rule the agent sees first in every session, above its memory,
from the next message on. `/rules` lists them, `/rule rm 2` removes one. The agent can propose a
rule or a removal; it never takes effect until you `/ok` the card, which shows the rule whole. Rules live with the
daemon, out of the agent's reach, and do not fade when a long conversation is summarised the way
instructions given in chat can. `/new` starts a fresh conversation; rules and memory carry over, and `/switch` goes back to an earlier one.

## Goals and persona

`/goal add Ship zephyr 0.8` gives the agent a goal it keeps in mind in every run, from the next
message on (at most 20, each up to 500 characters). `/goals` lists them; `/goal done 2` marks one
done and `/goal rm 2` removes one, and both take it off the list. `/persona set TEXT` (several
lines are fine, up to 4000 characters) says who the agent is with you; `/persona` shows it and
`/persona clear` removes it. The persona comes before your rules, which still win. The agent can
propose a goal, that one is done, or a persona, through a card you `/ok`; it never changes them
itself. Both live with the daemon, beside the rules.

`/set review.at 21:30` turns on a daily review at that time (in `timezone`): zephyr sends your
goals, what was done since the last review, the day's activity and the memory changes, then the
agent's short check-in on the goals (none when you have no goals). It goes to the channel you last
wrote from. `/job list` shows it as a built-in job; `/job run N` sends one now, and
`/set review.at none` turns it off.

`/set memory.notify digest` (with `review.at` set) stops the memory notice after each run: the
daily review lists every memory change since the last one, where each came from, and what is still
waiting, and `/memory ok` after it keeps that. `/set memory.notify each` goes back.
