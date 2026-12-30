# Commands

[← README](../README.md)

## Everyday commands

| Command | What it does |
|---|---|
| `zephyr init [--non-interactive --projects DIR --provider ID.. --account NAME=PROVIDER/MODEL.. --model P/M --preset manual\|semi\|full --network bridge\|host --no-start]` | The setup wizard (see [Quick start](../README.md#quick-start)); `--preset` picks the [approvals](approvals.md#approvals-and-presets) preset to start in, and a re-run keeps the one you have unless it is given; `--network host` turns [the agent's network floor](network.md#the-agents-network) off and `--network bridge` back on (a re-run without it keeps the mode, and init prints which one runs) |
| `zephyr up [--build]` / `down` / `restart` | Start (building the image locally with `--build`), stop, restart |
| `zephyr upgrade [VERSION]` | Move to the newest release (updating this CLI from the image first), once the agent is idle, after backing up `state.db`, `zephyr.toml`, `vault.toml` and `host.toml` to `~/.zephyr-daemon/<file>.<old version>.bak` (the newest 5 versions are kept). With an older VERSION, go back to it by restoring that version's backups. A release is always its published image: a local copy is used, else it is pulled, never built |
| `zephyr status` / `logs [-f]` / `doctor [--fix]` | Container and daemon state (heartbeat, whether the agent is up, the oldest waiting message, replies pending and failed, and counts of job runs, tasks and processes over the last 90 days; exits non-zero when the daemon is down or hung), logs, checks (and repairs) |
| `zephyr alert setup TOPIC [--server URL] \| check \| test \| off` | Outage alerts: a systemd user timer on this machine checks every 5 minutes and posts to an [ntfy](https://ntfy.sh) topic when zephyr goes down, comes back, more replies fail to send, or the disk holding `~/.zephyr-daemon` runs low (under 5% or 1 GiB free). Run `loginctl enable-linger $USER` so it runs while you are logged out |
| `zephyr --version` | This CLI's version and the running container's, with a hint when they differ |
| `zephyr login <provider> [--account NAME]` | Sign in an account, then make a small test call (`--no-verify` skips it). A new NAME is `[a-z0-9][a-z0-9_-]*`, as `/login` takes it (also for `init --account NAME=MODEL`; an account already in zephyr.toml keeps its name), and `--model` is PROVIDER/MODEL; what is not is refused before anything is signed in or written |
| `zephyr accounts [list \| order NAME.. \| remove NAME]` | The failover pool |
| `zephyr model [--account NAME] [PROVIDER/MODEL]` | An account's model (or the default without accounts); with no model, pick from `rpi --list-models` |
| `zephyr channel add\|remove discord\|imessage\|telegram\|signal \| list` | Channel settings (secrets are asked for hidden); `remove` drops the channel, its owners and secrets, `list` shows them. Discord and Telegram show typing while the agent works, and a progress note after 20 s (`discord.progress`, `discord.progress_after_secs`, the same keys under `[telegram]`). `add telegram` asks for the bot token from @BotFather and `add signal` registers or links zephyr's own number in the container; both then ask the daemon for a `/pair` code and print it, which you send from your own Telegram or Signal account. `remove signal` also unregisters the number and deletes its keys |
| `zephyr channel signal trust ACI` | After an owner's Signal safety number changed (a new phone) and you compared it: signal-cli sends to them again |
| `zephyr web setup [--yes]` / `web enrol [NAME]` | Put the [web app](web-app.md#web-app) behind `tailscale serve` and add a first device; later, a one-time code for another device |
| `zephyr skill add DIR \| list \| rm NAME` | Skills the agent may use (see [Skills and connectors](skills-and-connectors.md#skills-and-connectors)); one you add is approved at once |
| `zephyr mcp add NAME (--url URL [--header K=V].. \| -- CMD ARGS..) [--secret NAME].. [--host HOST].. [--plain] \| list \| rm NAME` | Connectors (MCP servers); each `--secret` is asked for hidden and fills in `${NAME}`; `--host` names where a secret is sent, `--plain` hands the connector the real one |
| `zephyr mcp add --catalog NAME [--url URL] [--host HOST].. [--plain] \| zephyr mcp catalog` | A ready-made connector from the image's catalog, its secret asked for hidden; `catalog` lists them |
| `zephyr packages add NAME.. \| rm NAME.. \| list` | Ubuntu (apt) packages for the agent, baked into a local image (`zephyr-local:<version>-<hash>`) on the release one; `up` and `upgrade` build it, and `add`/`rm` rebuild and recreate the container once the agent is idle |
| `zephyr facts list \| add NAME --kind text\|digits\|email \| rm NAME \| allow NAME TARGET \| disallow NAME TARGET` | Private facts (a phone number, an address) that must not leave in an outgoing call; the value is asked for hidden, or read from one stdin line when piped, never taken as an argument. They are kept in `facts.toml` (0600, with the daemon's files). `/facts` in a chat lists names, kinds and allowed targets and, from `tui` or `chat` only, `rm NAME` and `allow NAME TARGET`; a chat never takes a value. The agent may add a fact (you are told its name); removing one or allowing a target is only proposed |
| `zephyr vault list \| add login NAME --site URL [--user U] [--totp] \| add token NAME [--host HOST].. \| edit NAME [--host HOST].. \| rm NAME \| revoke NAME [PROGRAM]` | Logins and tokens the agent uses by name (see [The vault](vault-and-cards.md#the-vault)); values are asked for hidden, or read one per line from stdin when piped, never taken as arguments |
| `zephyr subagent list \| add NAME [--model P/M] [--prompt TEXT] \| edit NAME [--model P/M\|default] [--prompt TEXT] \| rm NAME` | The named subagents the agent starts background tasks as (see [Background tasks](browser-and-desktop.md#the-agents-browser-and-desktop)); without `--prompt`, the prompt is read from stdin when piped |
| `zephyr config get\|set KEY [VALUE]` | Read or edit `zephyr.toml` (comments are kept; a change that would make it invalid is refused), e.g. `config set tasks.parallel 16` or `config set tasks.model PROVIDER/MODEL`. A key in the [settings list](settings.md#changing-settings) goes through the running daemon, which checks it, logs it and applies it. Any other key prints a warning that it is saved without checking, and is saved. With no daemon running, the file is edited directly, a listed key edited as the daemon edits it (`none` clears it, `model` changes the account's model as `/model` does, a preset drops looser hand-set classes; a time limit it changes is not put back), and applies at the next start |
| `/settings [SECTION\|KEY]` | From any channel: every setting by section with its value and where it came from (`default`, `you`, `agent (#N)`, `until HH:MM`); with a section or a key, its help line, what it takes and who may change it. In `zephyr attach` it opens the settings panel |
| `/set KEY VALUE [for DURATION]` | From any channel: change a setting, e.g. `/set tasks.parallel 4` or `/set budget.daily_cost_usd 10 for 1d` (`zephyr set KEY VALUE` does the same inside the container) |
| `/approvals [manual\|semi\|full\|on\|off] [for D]`, `/approvals messages\|posts\|money\|facts MODE [for D]`, `/approvals forget N` | From any channel: what waits for you before the agent sends a message, posts or pays (see [Approvals and presets](approvals.md#approvals-and-presets)). Alone it shows the modes in effect, `preset semi (modified) · messages ask-new · posts delay 5 · money ask · facts hold`; `off` is `full`, `on` is `manual`. Loosening is accepted only from a strong channel (`zephyr attach` or the chat socket, by default). `forget N` makes zephyr forget remembered recipient #N (`/activity grants` lists them), so under `ask-new` the next send to it waits for you again |
| `/account ready NAME` | From any channel: an account that ran out of credit, once you topped it up with its provider, is used again (until then it rests, and `zephyr status` says `out of credit`) |
| `/held` | The messages, posts and payments waiting for you or for their delay, newest first |
| `/hangup [N]` | End the phone call in progress, at once |
| `/activity [today\|6h\|7d] [KIND]` | Zephyr's own record of what ran, what left the machine, what waited and what was refused, newest first (the last 24 h unless a time is given, up to 90 d; at most 30 lines). KIND narrows it: `out`, `gate`, `refused`, `setting`, `proposal`, `job`, `task`, `process`, or `tool` for every tool call, which the bare list leaves out. `/activity grants` lists what still goes without asking (remembered recipients, time limits, turned-on jobs), each with the command that takes it back. Read from zephyr's tables, never written by the agent, and scrubbed of vault and fact values as it is read |
| `/web` | The [web app](web-app.md#web-app): its address, passkeys, sessions and push devices |
| `/web enrol [NAME]` | From the terminal chat or `zephyr attach` only: a one-time code (10 minutes) that adds a passkey for a phone or laptop |
| `/web rm NAME` / `/web signout` | From any channel: remove a passkey with its sessions, or end every web session (a lost phone) |
| `/pair telegram\|signal` | From the terminal chat or `zephyr attach` only: a one-time code (10 minutes). Send `/pair CODE` to the bot or to zephyr's Signal number, and whoever sent it becomes an owner there; every owner channel is told who. `zephyr channel add` asks for it at its end. Wrong codes get no answer, and five close pairing for 15 minutes |
| `/unpair telegram\|signal ID` | From any channel: that Telegram user id or Signal ACI is no longer an owner |
| `/ok N [once]` / `/no N` | Approve or drop proposal or held action #N. `/ok N` runs exactly what its card showed; under `ask-new` it also remembers the new recipients, and `/ok N once` approves without remembering them |
| `/cancel N` | Stop an action waiting out its delay (`sending at 14:05 unless /cancel 7`) before it goes |
| `/job add NAME \| SCHEDULE \| PROMPT [\| check COMMAND]`, `/job list`, `/job ok N`, `/job rm N`, `/job run N` | Scheduled jobs. SCHEDULE is a five-field cron expression (in `timezone`) or an RFC 3339 time; each run asks a fresh session PROMPT and sends you its answer, unless that is exactly `[SILENT]`. A check is a command that sends nothing (no message, post, payment or upload), drives no browser or desktop (no `agent-browser`, `xdotool` or `camoufox-python`) and gets no vault token: each run runs it first, as the agent, for at most 60 s, and asks the model only when its output (the first 64 KB) is not empty and not what it was last time, with that output. A job whose runs fail 3 times in a row, over at least an hour, is turned off and you are told; a run that could not start (every account rate-limited, say), that a pause cut or that failed on a rate limit does not count. `ok` turns on a job the agent proposed or one turned off, `run` runs one now |
| `/facts [rm NAME \| allow NAME TARGET \| disallow NAME TARGET]` | From any channel: your private facts' names, kinds and allowed targets, never a value. `rm` and `allow` loosen the check, so only a strong channel may; a value is entered only in `zephyr attach` or with `zephyr facts add` |
| `/memory show [user\|memory]` | From any channel: the memory the agent loads, as you approved it (`USER.md` and `MEMORY.md`, not a change still waiting), with vault and private-fact values scrubbed out; both together are cut at 1500 characters, a file named is shown whole. `/memory diff`, `ok`, `undo` and `log` are in [Approvals](approvals.md) |
| `zephyr attach [--stock]` | Zephyr's terminal UI on the live session: history, tool calls, what the agent is doing, the queue and today's spend; `^D` detaches and the agent keeps running. It never sends the attach token: the daemon has to prove it holds it first, so if something else holds the attach port the UI stops and says so. `--stock` runs the stock `rpi --connect` client instead, which does send the token to whatever answers: use it only while zephyr is up |
| `zephyr shell [bash\|zsh]` | A login shell in the container as the agent, in its home (`/zephyr`) and on its desktop; needs a terminal |
| `zephyr chat` | The same UI on a terminal; a line client (`< reply` per line) when piped or scripted |
| `zephyr pause` / `resume` | Stop and restart dispatch (`/pause` and `/resume` from any channel do the same; `/stop`, `/pause` and `/resume` take any case and words after them, so `/Stop now` from a phone still stops) |
| `zephyr work` | Inside a container of its own, with no daemon: reads one job on stdin, runs it, prints the report on stdout and ends; exit 0 only when the job completed. Nobody can approve anything, so what would wait for an approval is refused. For scripts that hand out single jobs: `docker run -i … zephyr work < job.txt` |
| `zephyr reload` | Apply hand edits now instead of within 5 s (`/reload` from any channel) |
| `zephyr uninstall [--keep-data]` | Remove the container and its images (the local package ones too), and `~/.zephyr` unless kept |

Sign in from the running gateway too, with no re-exec afterwards. In `zephyr attach`, `/login`
lists the providers and Enter starts the one you pick: an OAuth provider (Antigravity,
ChatGPT/Codex) prints a URL to open in a browser on your machine. After you sign in there, the
browser is sent to an address on `127.0.0.1` that it cannot open (the sign-in runs in the
container, behind the [network floor](network.md#the-agents-network)): copy that address from the address
bar and paste it into the panel's input row, or at the prompt of `zephyr login` on the host, or
send `/login paste ADDRESS` on the channel you started it from. The
others ask for a key or a token, which is typed masked, goes to the sign-in once and is never
shown or kept. From any channel, `/login PROVIDER [ACCOUNT] [MODEL]` can start a sign-in too, but
only an OAuth one: a `key` or a token provider is refused there, so use `zephyr login` on the host,
or the attach panel. `/login cancel [ID|PROVIDER]` stops a sign-in you have given up on, so its slot
in the eight that may wait at once is free again. The account joins the pool at once; `/model`
selects it.

Copying in `zephyr attach`: drag over any text and it is copied when you let go. Each code block in
a reply carries a `#n` at its right edge; click the block to copy it, `/copy N` copies block N,
`/copy` the whole last reply, and `^X` the newest block (press again for the one before; with a
drag selection, `^X` copies that). What is copied is the block's source, without the wrapping or
the indent. Copying goes through the terminal (OSC 52), so it reaches the clipboard of the machine
you are typing on, even over ssh. It works in iTerm2, Ghostty, kitty, WezTerm and Alacritty, and
inside tmux only with `set -g set-clipboard on`; macOS Terminal.app does not support it and copies
nothing. Under `NO_COLOR` a click may not find the block; `/copy N` and `^X` still work. `/quit` or
`/exit` leaves the UI like `^D`, and the agent keeps running. A double-click copies the word under
it, a triple-click the row, and Shift+click copies from your last click to this one (some terminals,
kitty and WezTerm among them, keep Shift+click for their own selection and never pass it on).

## Typing and moving around

In `zephyr attach` (`?` lists all of these):

| Key | What it does |
|---|---|
| `↑` / `↓` | Your earlier messages, from the top or bottom row of the box; editing one makes it your draft. `↑` on an empty box first brings back what `^C` cleared |
| `^R` | Search your earlier messages; Enter puts one in the box, unsent |
| `Alt+S` | Put the draft aside and clear the box; on an empty box, bring the last one back |
| `@path` | A file in the projects folder (`@~/x` in `/zephyr`, `@/x` as written); Tab completes. Sent as its full path, and an image (png, jpg, gif, webp) goes along for the agent to look at. Dragging a file from the projects folder onto the terminal types its `@path`; one from anywhere else can't be seen in the container |
| `^G` | Edit the draft in `$VISUAL` or `$EDITOR` (`nano` by default); it comes back to the box, unsent |
| `/p [name] [args]` | Saved prompts: `/p` lists them, `/p name args` puts one in the box to read and send, with `$ARGUMENTS` and `$1`..`$9` filled in. Each is a markdown file in `~/.zephyr/prompts/` (`/zephyr/prompts/` in the container), so you can ask the agent to write one |
| `Enter` mid-reply | Steers your message into the running turn |
| `Alt+Enter` | Holds the message until the reply ends, then sends it as a request of its own (when idle, the same as Enter) |
| `Alt+Up` | Take back your messages that haven't reached the agent yet (held follow-ups, or ones waiting behind `/pause`) to edit; a steered one is already the agent's |
| `Shift+Tab` | The next thinking level |
| `Ctrl+P` | The next model of the account (`Ctrl+Shift+P` the one before, where the terminal tells them apart) |
| `Esc` `Esc` | On an empty box: pick one of your messages to rewind to; it and everything after leave the agent's context (`/undo N`) and it comes back to the box to edit |
| `Ctrl+F` | Search the conversation: the newest match first, `Enter` or `Ctrl+G` the one above, `Shift+Enter` or `Ctrl+Shift+G` the one below, `Esc` closes |
| `Ctrl+Up` / `Ctrl+Down` | Jump to your previous or next message |
| `Home` / `End` | Top or bottom of the conversation, when the composer is empty |
| `/focus` | Hide tool calls and thinking (again to show them); `focus` shows in the footer |

In the settings panel (`/settings`; `?` lists these). Its Approvals section holds the preset, each
class's mode, the currency, what needs a strong channel and a row that opens Private facts, the
section after it: each fact as `name  kind · allow: targets`, never its value. Waiting lists what
waits for you, newest first, a held action as its class and summary (`message · email to
alice@example.com`) and, waiting out a delay, when it goes.

| Key | What it does |
|---|---|
| `↑` / `↓`, `→` / `←` | Choose a section, then a setting in it; `←` goes back to the sections |
| `Enter` | Edit the setting: a list for a choice or a true-or-false setting, the model picker for a model, a one-line field for a number or text. On a proposal under Waiting, the whole card; on the Approvals section's Private facts row, that section |
| `Space` | Turn a true-or-false setting over at once |
| `t` (or `Tab` in an editor) | Add a time limit (`30m`, `2h`, `1d`); the setting goes back by itself |
| `o` / `1` / `d` | Under Waiting: approve, approve once, or drop. `1` is always offered on a setting or a command, where it is the same as `o`; on an action it is offered where once differs from ok (`ask-new`), and on a message or post it approves once, without remembering its recipients, whatever mode its class was in when the list was read; on a payment or any other call it is the same as `o` |
| `c` | Under Waiting: cancel an action waiting out its delay, before it goes |
| `a` / `e` / `d` | Under Private facts: add a fact, edit one (`Enter` too; an empty value keeps the saved one), or delete one (`y` confirms); the value is typed masked, checked before it leaves, and never shown again |
| `r` | Under Grants: send the command that takes the grant back (`/approvals forget N`, `/set KEY VALUE`, `/job rm N`), as if typed here; the list reloads. Activity, beside it, is zephyr's own record (`/activity`), and moving to its last row loads older entries |
| `Esc` | Back, or close the panel |

Drafts put aside are gone when you detach; the history starts again from the messages in the conversation. The footer shows `ctx N%`, how full the model's context is after the last reply.

The window title shows `◇` idle, `✦` working and `✋` when something waits for your OK, and the tab
shows a progress bar while the agent works. When you are in another window and a reply finishes or
an OK is asked for, the terminal gets a notification (`zephyr: reply ready` or `needs your OK`, at
most one every 10 s). iTerm2, WezTerm, kitty, Ghostty and Windows Terminal show these; other
terminals just ring the bell, or nothing.
