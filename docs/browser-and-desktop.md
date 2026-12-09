# The agent's browser and desktop

[← README](../README.md)

## The agent's browser and desktop

The image gives the agent a browser and a screen of its own (DESIGN §4.11):

- **Browser.** fingerprint-chromium (ungoogled-chromium with fingerprint patches; Playwright's
  Chromium on arm64), driven by the `agent-browser` CLI. The `agent-browser` the agent runs is
  zephyr's wrapper, which holds a click on a send, post or pay button for your approval (see
  [Approvals and presets](approvals.md#approvals-and-presets)). Its profile is `~/.zephyr/browser`, kept
  across restarts. It is the agent's, never yours, and holds only the sign-ins you give it: through
  [the vault](vault-and-cards.md#the-vault), or by hand (below).
  A site that still blocks it gets Camoufox, a stealth Firefox, which keeps no sign-ins.
- **Pacing.** The agent's navigations and clicks on one site (`www.amazon.co.uk` and
  `smile.amazon.co.uk` are one) go at least `browser.pace_ms` apart, 1500 ms unless you set it,
  plus up to half again at random, however many of its tasks browse at once: a burst of commands
  is what gets accounts flagged as bots. `/set browser.pace_ms 3000` slows it, `0` turns it off;
  the agent may slow it itself, and only propose speeding it up. With pacing on, a `batch` holds
  at most one navigation. Upgrading writes nothing for it: `[browser]` is in `zephyr.toml` only
  once you set the key, and a 0.9.0 image pinned back by hand refuses a file that has it
  (`zephyr upgrade 0.9.0` restores the file it backed up).
- **Python.** A read-only environment first on the agent's PATH (`/opt/zephyr/py`: requests,
  beautifulsoup4, pandas, pypdf, pillow, Camoufox), locked in `deploy/python/uv.lock`, plus `uv` for
  anything else (`uv run --with`, or a venv of its own; uv's cache lives in `~/.zephyr/.cache/uv`).
  To add a package for every run, edit `deploy/python/pyproject.toml`, run `uv lock` there, and
  rebuild.
- **Command-line tools.** `gh` (GitHub, once you give the agent a token), `himalaya` (mail, below),
  `jq`, `rg`, `fd`, `sqlite3`, `ssh`, `zip`/`unzip`, `tree`, `file`, `zsh`, and node with `npm` and
  `npx`. Writes through `gh` (`pr create`, `issue comment`, `api -X POST`, ...) and mail
  `himalaya` sends are posts and messages: they wait for you as your
  [approval modes](approvals.md#approvals-and-presets) say, and are in the turn's outbound list.
- **Installing.** The agent has no sudo. What it installs lands in its home and survives upgrades:
  `uv tool install`, `npm i -g` (`NPM_CONFIG_PREFIX` is `~/.zephyr/.local`) and any binary in
  `~/.zephyr/.local/bin`, which is first on its PATH. An apt package needs you:
  `zephyr packages add NAME`.
- **Mail.** The agent reads and sends mail with `himalaya`, configured in
  `/zephyr/.config/himalaya/config.toml` in its home (`~/.zephyr/.config/himalaya/config.toml` on
  the host); the agent can write that file itself. Keep the password out of it: see Vault. There
  is no mail channel: mail does not reach the agent by itself.
- **Desktop.** An Xvfb screen (1920x1080) with openbox, where the browser runs. The agent sees it
  through screenshots and drives it with `xdotool`.
- **GPU.** When Docker has the NVIDIA runtime, `zephyr up` passes the GPU in, so the browser's
  WebGL is the real card instead of software rendering, which bot checks notice.
- **Watching it, or signing it into a site.** Open the [web app](web-app.md#web-app)'s **Desktop** screen.
  **Watch** shows the screen without stopping the agent ("Watch the desktop" below that heading);
  **Take over** lets you use it, while the agent's browser waits ("Take over the desktop"). No VNC
  server listens, and none needs starting by hand. With `network = "host"` in host.toml there is no
  web app, so neither.

- **Files and jobs.** The agent's `send_file` tool sends you a file (up to 10 MB: a screenshot, a
  PDF) with its reply. Its `schedule` tool only proposes a job: you are shown it, and it runs after
  `/job ok N` (`/job rm N` drops it, though not while one of its runs is in progress; `/job list`
  marks the ones waiting). A job can carry a check, a command that sends nothing (`curl -s URL |
  jq …`) and does not run `agent-browser`, `xdotool` or `camoufox-python`, since a click there
  could send what the gate does not read as a send: each run runs it first, as the agent, and wakes the model only when its output changed,
  handing it that output. Otherwise the run ends quietly, at no cost. A check gets no vault token,
  so it suits what needs none (a public page, a tool logged in on its own), and must not carry
  one: `gh` with `GH_TOKEN` or `himalaya` with `MAIL_PASSWORD` fails there. It may write, as the
  agent can, with no checkpoint taken before it.
- **Commands.** The agent's `gateway` tool runs `/status`, `/model`, `/switch`, `/rules`,
  `/goals`, `/persona`, `/memory diff`, `/memory log`, `/job list`, `/settings`, `/approvals` or `/facts` (the facts'
  names and kinds, never a value) and reads the output in the same turn. It can save a private fact
  (`/facts add NAME KIND VALUE`; you are told its name) and propose removing one or allowing it a
  target. It
  can change a setting with `/set KEY VALUE [for D]` (stricter at once, else proposed; see
  [Changing settings](settings.md#changing-settings)), and propose `/model PROVIDER/MODEL`, `/new`, `/switch ID`,
  `/pause`, `/reload`, `/subagent …`, `/rule …`, `/goal add|done|rm …` or `/persona set …|clear`: you are asked
  (`the agent asks to run /new (#3)`), `/ok 3` runs it exactly as if you had typed it, and `/no 3`
  drops it (a proposal lapses after 24 hours). Approvals (`/ok`, `/no`, `/cancel`, `/held`,
  `/memory ok`, `/job ok`, `/login`, `/resume`) and `/stop` are never proposable, so text the agent read cannot approve
  itself. In a scheduled job it gets no answer and proposes nothing.
- **Background tasks.** You can keep talking while the agent works. It hands anything that takes
  more than a minute to a task (its `task` tool): a fresh session running beside the conversation,
  2 at once by default (`[tasks] parallel` in zephyr.toml, up to 32). The agent can run a task on
  another model of a provider you have an account on, e.g. a cheaper one for a simple lookup;
  `/task list` shows which. `[tasks] model` sets what a task runs on when the agent names no model.
  You can also name subagents for it to start tasks as, each a prompt that leads the task's brief
  and, optionally, a model, e.g. `explorer` on `claude-code/claude-haiku-5-5` told it explores and
  never edits, `implementer` on `opencode-go/deepseek-4.1-flash`:

  ```toml
  [tasks]
  parallel = 16
  model = "claude-code/claude-haiku-5-5"   # optional

  [[subagent]]
  name = "explorer"
  model = "claude-code/claude-haiku-5-5"   # optional; else [tasks] model, else the account's
  prompt = """You explore and report; you never edit files."""
  ```

  A subagent's prompt is guidance, not a limit: nothing stops `explorer` from editing a file or
  running a command if its model ignores the prompt. What holds for every task holds for it (the
  command policy, the approvals and the network floor); zephyr does not take tools away per
  subagent, since one without `bash` could do little.

  A task's model is the one the agent names, else its subagent's, else `[tasks] model`, else the
  account's own. You set these from any channel, and the agent may propose a change (a card shows
  the exact command; `/ok N` applies it only if the subagents are unchanged since): `/subagent` lists them,
  `/subagent add NAME [PROVIDER/MODEL] PROMPT`, `/subagent model NAME PROVIDER/MODEL|default`,
  `/subagent prompt NAME PROMPT` and `/subagent rm NAME` edit them, and `/task parallel N` and
  `/task model PROVIDER/MODEL|default` set the defaults (`zephyr subagent` and `zephyr config set`
  on the host). A model must be on a provider you have an account on, and rpi must list it. A task
  keeps the subagent prompt it started with, even if you edit it. The agent answers right away, and when the task ends its report comes
  back to the agent, which tells you. Ask it to cancel, or use `/task list` and `/task stop N`.
  `/stop` stops the reply and every task. A task cut off by a restart or a settings reload picks up
  where it left off in its own session, told to check what was in progress before repeating
  anything (at most 3 times; then it is reported as unfinished).
- **Talking to it while it works.** A message you send mid-run reaches the agent after the step
  it is on, and its answer comes back right away, not when the whole job is done. The agent runs
  commands through its own `exec` tool: when you send a message during a long command (or after
  10 minutes, or for a server it starts), the command moves to the background without being
  stopped, the agent answers you, and you get its result as a message when it exits.
  `/process list` and `/process stop N` show and stop them; `/stop` stops them too, along with any
  process the agent detached (`setsid`, `nohup ... &`), and says how many. Each command's log stops
  at 50 MB with a note of what was dropped. A settings
  reload or a daemon crash keeps them running (the daemon is started again inside the container);
  a container restart ends them, and they are reported. A stopped task reports how far it got.
  Old job and task sessions and process logs are deleted after 30 days. A run that makes
  no progress for 10 minutes (20 inside a command) is stopped and you are told.
- **Earlier conversations.** The agent can search what was said before `/new` with its `recall`
  tool, and read around a hit. Task and scheduled job runs are left out unless it asks for them.
- **Undoing file changes.** Before each run (a message, a task, a job) zephyr takes a checkpoint of
  every git repo in your projects folder that changed since the last one (folders without `.git` are left out) (`node_modules/`,
  `target/`, `.venv/`, `dist/`, `build/`, `*.log`, `.env*` and what a project's `.gitignore`
  ignores are skipped). `/rollback` lists the newest 10, `/rollback diff N` shows what changed
  since checkpoint N, and `/rollback N [PROJECT]` puts the files back as they were then: changed
  and deleted files return, new ones are removed, ignored ones are left alone. It is refused while
  the agent, a task or an `exec` command is running (`/stop` them first), and it takes a checkpoint
  first, so `/rollback 1` undoes it. The newest 50 per project are kept, in `~/.zephyr/.checkpoints`;
  the agent can reach them, so this is an undo, not a guard. A container from before this needs
  `zephyr up` once.

A site's terms may forbid automated use; a site that catches the agent can flag the account it is
signed in as.
