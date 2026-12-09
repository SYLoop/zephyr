# Approvals

[← README](../README.md)

## Approvals and presets

Messages, posts and payments the agent makes wait for you, as far as you want; everything else it
does on its own, and what went off the machine is listed after the turn (DESIGN §4.16). What
counts:

- **Messages**: mail sent with `himalaya`; a connector tool named for sending (`send`, `reply`,
  `message`, `email`, `dm`); in the agent's browser, a Send or Reply button, or Enter in a message box.
- **Posts**: GitHub writes through `gh` (`pr create`, `issue comment`, `release create`, `gh api -X
  POST`, ...); a connector tool that posts (`post`, `publish`, `comment`, `tweet`, `share`,
  `create_issue`, `create_pull`); a Post, Publish, Tweet, Share or Comment button, or Submit on a
  form with a text area.
- **Payments**: a connector tool that pays (`pay`, `purchase`, `order`, `checkout`, `transfer`,
  `refund`, `charge`, `subscribe`); a Buy, Pay, Place order, Checkout, Subscribe, Donate or Transfer
  button, whatever form it is in.

Buttons are read in English and Korean (`보내기`, `전송`, `게시`, `결제`, `구매`, `주문`, ...). A
search box, Enter in a login form and links are not caught (clicking a login form's "Send code" is,
as a message), and neither is a label zephyr does not know or one in another language. A click
zephyr cannot read at all waits for you whatever the mode. A connector tool goes by its name (one
whose name starts with `get`, `list`, `search` and the like is a read); `/set
mcp.NAME.classes.TOOL messages|posts|money|none` puts it in another class, and `/set
mcp.NAME.classes.TOOL off` turns that one tool off: every call to it is refused, and the agent is
told so. Turning a tool off works from any channel; turning it back on (any other class) needs a
strong channel.

Each class has a mode:

| Mode | What happens |
|---|---|
| `ask` | it waits for your `/ok` |
| `ask-new` | messages and posts: it goes at once to the recipients (or repos, or sites) you approved before, and waits for anyone new or anyone zephyr cannot read |
| `delay N` | it goes after N minutes (1 to 60) unless you `/cancel` it; in the browser the page waits at most 10 minutes |
| `auto` | it goes |
| `auto N` | payments: it goes when the amount is known, in `approvals.currency` (USD unless set), and at most N; otherwise it waits |

A preset sets them all:

| Preset | messages | posts | payments | private facts |
|---|---|---|---|---|
| `manual` (new installs) | ask | ask | ask | hold |
| `semi` | ask-new | delay 5 | ask | hold |
| `full` | auto | auto | auto | warn |

`/approvals` shows what is in effect; `/approvals manual|semi|full` picks a preset, `/approvals off`
is `full` and `/approvals on` is `manual`, and `/approvals messages|posts|money|facts MODE` sets one
class (`/approvals money auto 50`, `/approvals posts ask`). Add `for 2h` to any of them to change it
for a while. A preset never loosens a class you set yourself: picking one drops the classes you set
looser than it and keeps the stricter ones, and `/approvals` says `semi (modified)` while one
differs. These are settings like the rest (`approvals.*` in `/settings`, `[approvals]` in
`zephyr.toml`, the Approvals section of the settings panel): loosening one needs a strong channel,
and the agent can make one stricter at once but only propose the reverse. An install made before
approvals keeps sending as it did: its first start on this version writes `preset = "full"` and
tells you once.

When something waits, you get a card on the channel the agent was answering, and under Waiting in
the settings panel:

```
[zephyr] approve #7: message (email)
to: alice@example.com (new) · subject: "Invoice March"
first lines: "Hi Alice, attached is the invoice for March."
command: "himalaya message send <<'EOF' To: alice@example.com Subject: Invoice March Hi Alice, attached is the invoice for March. EOF"
the agent says: "the owner asked me to send the March invoice"
/ok 7 · /ok 7 once · /no 7 · expires in 24 h
```

The card is zephyr's reading of the action, not the agent's account of it; only the quoted line is
the agent's. `/ok 7` carries out exactly that, once: zephyr runs the command itself and tells the
agent how it went, lets that exact connector call through once in the next 30 minutes, or lets the
browser click go on after checking the page is still the one you approved (if it changed, nothing
is clicked and you are told). Under `ask-new`, `/ok 7` also remembers the new recipients (marked
`(new)`), and `/ok 7 once` approves without remembering them. `/no 7` drops it, `/cancel 7` stops
a delayed one (`sending at 14:05 unless /cancel 7`) before it goes, and `/held` lists what waits.

- An action nobody answers expires after 24 hours (a browser click after 10 minutes), and the
  agent is told. The agent never retries a held action: it is told `held for the owner as #7`, or
  for a delay `delayed as #7 … it goes by itself in 5 min unless the owner cancels it`.
- Nothing goes late on its own: a delay that comes due while zephyr is paused, after `/stop`, or
  while it is down waits for your `/ok` again, with its card sent once more. A delay also waits
  for you again when it comes due under stricter approvals than it was held under (you typed
  `/approvals on`, or saved a private fact it holds): you are told why and get its card. `/stop`
  also refuses every browser click still waiting, and a restart ends the ones that were waiting.
  Two `/ok` for the same action, from two channels, run it once.
- The same message, post or payment a second time in one run (same kind, same recipients, same
  content) waits for your `/ok`, even where `auto`, a known recipient, a delay or your own `/ok`
  let the first one go: an agent that repeats a send by mistake does not mail or charge twice. A
  task or job that starts over on another account after a rate limit is still the same run, and
  so is a run that zephyr's restart cut and that goes on, or is sent to the agent again. Its
  card says `the same was let through at HH:MM in this run`. Only a fingerprint of each send is
  kept, for a day. Clicks on a page's Send or Post button are not compared, as they carry none of
  what they send; a Pay click with the page's total is.
- At most 3 actions wait from one run, and at most 20 held in a day that you did not approve
  with `/ok` (waiting, declined, expired, or delays that went by themselves); past either, the
  agent's further ones that would wait are refused, and you get one line about it. Sends you
  approve never count toward the day.
- A command too long for the card is cut there, and the card says how much is not shown, that
  `/ok` runs all of it, and everything the whole command sends. A command that gets vault tokens
  names them on its card.
- `[approvals] strong_only = ["loosen", "money"]` lets a payment be approved only from a strong
  channel. It is off by default, so you can approve a purchase from your phone. A loosening (of an
  approval, the currency or a private fact) needs a strong channel whatever the list says: the
  `loosen` entry names that rule and changes nothing on its own. A payment set to
  `delay N` still goes when its delay ends.
- **Private facts** (`zephyr facts`, `/facts`, the settings panel): a call that holds one waits for
  you (`hold`; the card names the fact, never its value), goes and tells you (`warn`), or is not
  checked (`off`); `/approvals facts MODE` sets which. A fact allowed for a recipient (`zephyr facts
  allow phone mum@example.com`) goes to that recipient without a check, but only when the
  command does nothing but that send: anything else beside the mail (a `curl`, a script, even an
  `echo`) is checked as if it went somewhere unknown.
- **Credentials**: an Anthropic key, an OpenAI project, service account or admin key (`sk-proj-`,
  `sk-svcacct-`, `sk-admin-`; not the older plain `sk-` keys), a GitHub, AWS or Slack key, a
  Stripe key (`sk_live_`, `rk_live_`, `sk_test_`, `rk_test_`), a Google API key (`AIza`), or a PEM or PGP private key block, in what the agent sends counts as a private fact you saved, under
  the same `hold`, `warn` or `off`: a send carrying one (a key the agent read from a config file,
  put in a mail or a comment) waits for you, and its card shows `[credential]`, never the key. A
  token saved in your vault counts too: the agent never holds its value, so one in a send came
  from elsewhere. A placeholder (`EXAMPLE`, `xxxx`) is not a key, and a key in a file a command
  sends, or in a plain download's URL, is not looked at.

What it does not stop: an agent set on getting around it, which can run a copy of the real browser,
send from a Python script or reach a mail API with `curl`. It stops a confused or misled agent
using its usual tools; general network traffic is not limited. A fact's allowed recipient is the
same: himalaya's and gh's config files are in the agent's home, so an agent set on it can point
either elsewhere.

## What you are told

- After a turn that ran a command sending data off the machine (curl or wget with a body, ssh, scp,
  rsync to a host, nc, `git push`, ...), zephyr lists them: `[zephyr] outbound this turn: ...`.
  Jobs report theirs on the job's channel. Plain downloads are not listed. In the agent's browser,
  typing, uploading and running script on a page count (`agent-browser fill`, `type`, `keyboard`,
  `upload`, `eval`); plain browsing does not.
- When the agent sends a message, posts or pays and your approval modes say to wait, you get its
  card (see [Approvals and presets](#approvals-and-presets)); under `warn`, a call holding a private
  fact tells you `[zephyr] the agent sent your private fact NAME to …` (or `a credential …` for a
  key).
- When the agent repeats a tool call that keeps failing the same way, zephyr tells it after 3 tries
  to change approach, and after 5 stops the run: `[zephyr] stopped a run that repeated a failing …
  call 5 times`. Jobs and background tasks end `failed` the same way.
- Notices go to the channel you last wrote from. Under `zephyr attach` they appear as messages in
  the conversation, or at your next attach if none is open.
- When the agent changes its memory (`memory/USER.md`, `MEMORY.md`), you get the diff. The change
  reaches the agent's context only after `/memory ok` (if it changed after you were sent the diff,
  you are shown the new one first); `/memory undo` drops it, `/memory diff` shows
  it again, `/memory log` lists commits, and `/memory show` shows the memory you approved. A web
  page cannot plant a lasting "preference" without you.
- Every memory change waits for `/memory ok`, and its notice says where it came from (`from
  your message`, `from task #7`, `from this conversation, which used exec at 14:02`). You can
  have zephyr save a change at once when it saw the change came from you alone: `/set
  memory.auto owner`, from the TUI or `zephyr chat` (Discord and iMessage cannot turn it on; the
  agent can only turn it off). We recommend leaving it off. With it on, a change is saved without
  asking only in a conversation started with `/new` that has read nothing but your messages (no
  web page, command, file you sent, task report or tool other than reading and editing
  `memory/USER.md` and `MEMORY.md`), with nothing else of the agent's running or alive, and
  nothing waiting; you are still told (`[zephyr] memory saved from your message; /memory undo
  drops it`), and `/memory undo` takes it back. Once a conversation has read anything else it
  stays that way until the next `/new`; after the agent used its browser, `/stop` then `/new`.
  What it cannot see: a program you start as the agent yourself (a `zephyr shell`, which reads
  the agent's `~/.profile`; `docker exec -u agent x11vnc`, which reads `~/.x11vncrc`) runs what
  the agent left there, and on a host whose `kernel.yama.ptrace_scope` is 0 an agent process can
  attach to the desktop's programs. Leave it off if either applies.
  For the same reason rpi skills are off, only the image's extensions load, and a `SYSTEM.md`, `APPEND_SYSTEM.md`, `CLAUDE.md` or
  extra `AGENTS*.md` the agent writes is renamed `*.ignored-by-zephyr` before the next start.
- `/forget TEXT` removes every memory line holding TEXT (at least 3 characters, any case), saves
  that at once and lists what went; `/memory undo` puts it back. The reply says where the text is
  still kept (the memory's git history, past conversations, the message log, the daily backups
  (7 days), your rules, goals or persona). `/memory squash yes` then drops the memory's git
  history, keeping the files as they are; `/memory undo` cannot go back past it.
- When the agent drafts a skill or a connector, you get its diff the same way (below).
