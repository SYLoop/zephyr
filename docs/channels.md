# Channels, files, voice and calls

[← README](../README.md)

## Telegram

Zephyr can be a Telegram bot that talks to you in a private chat. Make a bot of zephyr's own with
@BotFather (`/newbot`), and send it `/setjoingroups` → Disable, so nobody can add it to a group (if
one does, it leaves at once). Then `zephyr channel add telegram` asks for the token (hidden, into
`secrets.env`), writes the table and prints a pairing code: send `/pair CODE` to the bot from your
own Telegram account within 10 minutes, and you are its owner. A code is good once; ask for another
with `/pair telegram` in `zephyr chat` or `zephyr attach`. Every owner channel is told who paired,
and `/unpair telegram ID` takes it back. Anyone else who messages the bot gets no answer, and their
files are never fetched.

```toml
[telegram]
token_env = "ZEPHYR_TELEGRAM_TOKEN"   # the variable in secrets.env that holds the bot token
# progress = true                     # as [discord]: typing, and a progress note after 20 s
# progress_after_secs = 20

[owners]
telegram = ["123456789"]              # Telegram user ids, written by /pair; never a name
```

`zephyr doctor` checks that the bot answers. Replies are plain text: Markdown shows as typed. A
message you edit or delete after sending is not seen; send it again. One bot token serves one
zephyr: a second one polling the same bot (a side container) waits until the first stops.

## Signal

Zephyr can talk to you over Signal on **a number of its own**: a second SIM or eSIM, or a VoIP or
landline number (`--voice` takes the code by call). **Never your own Signal account**: a device
linked to it receives every conversation you have, and its keys speak as you to all of your
contacts. (Linked to your own account by mistake, zephyr hears nothing: it takes only direct
messages from other accounts.)

`zephyr channel add signal` asks for the number and whether to register it (you paste the
`signalcaptcha://` token from signalcaptchas.org, then type the SMS or call code) or to link it to
an account on a spare phone (it shows a QR code to scan). It then writes the table and prints a
pairing code: send `/pair CODE` to zephyr's number from your own Signal account within 10 minutes,
and that account is the owner. `/pair signal` in `zephyr chat` or `zephyr attach` gives a new code.

```toml
[signal]
account = "+821012345678"   # zephyr's own number; not a secret

[owners]
signal = ["7f3c…"]          # your ACI (Signal's account UUID), written by /pair; never a number
```

Group messages, stories, reactions and edits are ignored; files you send are saved as on Discord.
signal-cli runs as root in the container, its keys in `/var/lib/zephyr/signal` (0700, out of the
agent's reach, not backed up: if it is lost, register or link again). `zephyr doctor` checks that
it is running and holds the account. When your safety number changes (a new phone), replies to you
stop and you are told once on your other channels; compare it, then
`zephyr channel signal trust <ACI>`. `zephyr channel remove signal` unregisters the number and
deletes the keys. In an image built with `SIGNAL=0`, or on arm64, there is no Signal.

**A gap:** signal-cli confirms a message to Signal's server when it reads it, before zephyr has
saved it, so a message that arrives in the instant the daemon dies is lost. Send it again if no
reply comes.

## Sending the agent files

Images and files you send on Discord, iMessage, Telegram or Signal are saved for the agent in
`~/.zephyr/inbox/` (`/zephyr/inbox/` in the container), and your message tells it each file's path;
it opens images with `read`. A message with only a photo works. Up to 10 files a message, 25 MB
each (20 MB on Telegram, its limit for bots): anything beyond is listed but not downloaded. Only
owners' files are downloaded. iPhone photos arrive as JPEG (BlueBubbles converts HEIC). Files are deleted after 30 days.

The [web app](web-app.md)'s **File** button does the same, one file at a time, 25 MB each: the
file's line goes into your draft, and you send it. Audio sent there is saved as a file and not
transcribed. The phone apps' **+** (Attach a file) button does the same.

## Voice

A voice note you send on Discord, iMessage, Telegram or Signal is saved like any file and transcribed on the
machine itself, by whisper.cpp (the `small` model; nothing leaves the container). The agent
reads it as two lines under your caption, if you typed one:

```
[attached audio: /zephyr/inbox/discord-55-1.ogg (voice note, audio/ogg, 0:12, 18 KB)]
[transcript of the voice note above, by zephyr (ko), may be wrong: "내일 아침 9시 회의 알려줘"]
```

- A transcript is not your typed text. Speech never runs a command: saying "slash ok 3"
  approves nothing, so approvals stay typed. A command typed as a voice note's caption is not
  run either (the whole message goes to the agent): send the command as a message of its own.
- A note longer than `voice.max_secs` (300) is saved but not transcribed. One note is
  transcribed at a time; a minute of speech takes about 11 s on CPU. A phone call with
  `calls.speech = local` has a voice of its own, so a note sent during one is heard at once.
- A conversation that took in a voice note is no longer yours alone: with `memory.auto owner`,
  its memory changes wait for `/memory ok` until `/new`.
- Settings (`[voice]` in `zephyr.toml`, or `/set`): `voice.transcribe` (`true`),
  `voice.languages` (`ko, en`; whisper's codes, and a note heard as another language is
  transcribed again as the first), `voice.max_secs` (10 to 900). The agent can only propose a
  change to them.
- The reply to a voice note is also spoken (Piper, also on the machine): the text comes first,
  then a voice message. `/set voice.reply always` speaks every reply on Discord, iMessage, Telegram and Signal,
  `off` none. Notices, approval cards, replies with code and replies over 1500 characters are
  never spoken. Korean replies are spoken only by an image built with `--build-arg KO_VOICE=1`
  (that voice's licence is CC BY-NC-SA 4.0, non-commercial).
- `zephyr status` says `voice: whisper small on CPU`, and `zephyr doctor` checks the models and
  transcribes a silent sample.
- Voice needs the network floor (`network = "bridge"` in host.toml, the default): the programs
  that read your audio get no network there. With `network = "host"` notes are saved but not
  transcribed, nothing is spoken, and `zephyr status` says so.
- An image built with `--build-arg VOICE=0` has no voice: notes are saved as files only.

## Phone calls

The agent can ask zephyr to phone a Canadian business for you (book a table, ask a question). You
approve every call; zephyr places it, tells the other party an AI is calling for you, and sends you
what is said as it is said.

- **Every call waits for you**, whatever your approvals preset. The card shows the number and its
  province, the line the call opens with, and the agent's stated purpose; `/ok N` places it and
  `/no N` drops it. Outside the calling hours where the number is (9:00 to 21:30 on weekdays,
  10:00 to 18:00 on weekends, their time) `/ok` answers when it can go and the call keeps waiting.
- **Only Canadian local and toll-free numbers.** Never an emergency or short code (911, 811, 988),
  a 900 number, a US or Caribbean number, or anything the agent says is a hospital, clinic or
  pharmacy: make those calls yourself. Toll-free numbers are refused too (they are shared with
  the US and many are crisis or health lines) unless you turn them on yourself:
  `/set calls.toll_free true` in the TUI or `zephyr chat`. Calls are in English, French or Korean.
- **During the call** you get the transcript on the channel you asked on, a few lines at a time:
  `[call #9 0:42] them: "Seven is full, we have seven thirty" · agent: "Seven thirty, please."`.
  `/hangup` (or `/hangup 9`) ends it at once from any channel; so do `/stop` and `/pause`. A call
  also ends by itself after `calls.max_minutes` (5 by default), after 20 seconds of silence, and
  when the other side hangs up.
- **Private facts are not said.** A sentence holding one of your private facts is replaced by
  "That is something I can't share on this call", and you are told which fact. To let one be said
  to a number: `/facts allow NAME tel:+14165550123`.
- **Speech is Telnyx's by default** (`calls.speech = provider`): it transcribes the other party
  and speaks zephyr's lines, quickly, and so hears the call. Every line still passes through
  zephyr as text first. `/set calls.speech local` keeps speech on this machine (whisper and
  Piper: English, Korean with `KO_VOICE=1`, no French). Each call keeps its own whisper and Piper
  loaded, so a turn takes about 1.7 to 1.9 s on a quiet machine, before the model's own time.
- **Nothing is recorded.** zephyr keeps no audio and never asks Telnyx to record; only the text is
  kept, for `calls.keep_days` (30). What the other party said is treated like a file someone sent
  you: the agent reads it as data, and a memory change after a call waits for `/memory ok`.

**Not yet tried on a real call.** The Telnyx side is built from Telnyx's published documents and
tested only against a stand-in for Telnyx; no real call has been placed with it yet. Make your
first call one you can watch, and check that the transcript starts at all (Telnyx sends the call's
events to `calls.port`, and zephyr reads them), that the opening line is spoken in the voice for
its language, that the `them:` lines are the other party and not zephyr's own lines, and, with
`calls.speech = local`, that both sides hear each other clearly (the audio's framing).

Setting it up, once:

1. A [Telnyx](https://telnyx.com) account, a Canadian number on it, and a Voice API (Call
   Control) application. In Telnyx's portal, forward the number's incoming calls to your own
   phone, so the caller id the business sees reaches you.
2. On the host: `zephyr vault add service calls --provider telnyx --account CONNECTION_ID --from
   +1NUMBER --public-key KEY` (the application's connection id, your number, and the account's
   public key from the portal's API keys page; the API key is asked for at a hidden prompt).
   To change one of them later, give only that flag; `zephyr vault add service calls` with none
   changes the key alone.
3. Telnyx connects to zephyr from the internet, so one port must be reachable: `zephyr config set
   calls.port 7794`, front it on the host with `sudo tailscale funnel --bg 7794` (or your own
   HTTPS front), and `zephyr config set calls.media_url wss://YOUR-HOST.ts.net`. That port answers only Telnyx's signed requests.
4. `/set calls.provider telnyx`, `/set calls.caller_name Your Name`, `/set calls.contact_phone
   416-555-0199` and `/set calls.contact_email you@example.com` (or `calls.contact_address`):
   every business hears them in the opening line. `zephyr doctor` lists what is still missing.
