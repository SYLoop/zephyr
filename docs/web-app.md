# The web app

[← README](../README.md)

## Web app

A phone-first app the daemon serves itself, reached over your tailnet through `tailscale serve`
(never `tailscale funnel`). It has:

- **Chat** with the live status line (`working · 0:24 · bash · 3 tools`), the reply as it is
  written (`code`, **bold** and links shown as such), a turn's tools folded into one line, "take
  back" for a message still waiting, and Stop. On a phone Enter starts a new line and Send sends;
  while zephyr cannot be reached a banner says so and Send waits. **File** sends a photo or a
  document (25 MB each) for the agent: it is saved as on the other channels and its
  `[attached …]` line goes into your message, which you then send. Audio is saved as a plain
  file, not transcribed; send voice notes on Telegram, Signal, Discord or iMessage. The phone apps
  do the same with their **+** button (Attach a file).
- **Approvals**: the same cards your other channels get, in full. Approvals are made on the
  card: a `/ok` typed into the app's chat is refused. Approve and Approve once take
  your passkey, and what you sign is that exact card: if it changes before you sign, the signature
  is refused and you are shown the new one. Deny needs no passkey. The agent's own stated reason
  is folded away under "the agent's reason (not checked)".
- **Activity**: zephyr's own record of what ran, what left the machine, what waited and what was
  refused, and the standing grants, each with a Revoke button.
- **Upcoming**: scheduled jobs and delayed sends.
- **Goals**: your goals, with Add, Done and Remove.
- **Meeting**: a helper to keep open beside a video call: your cue cards for a coffee chat, your
  own story cards for an interview, or a built-in practice problem for a coding test, with notes
  and a short wrap-up after. Hints and answers are only for practice, and say so on screen; real
  mode gives only your own notes (and, if a proctor allowed it, aids that never give answers). No
  audio, no AI. A coffee chat's follow-up is copied, opened in your mail app, or sent from your
  server once you confirm it with your passkey ([below](#sending-a-follow-up)). A meeting
  is in English unless you pick Korean; press "Call started" when the call begins and the clock
  counts from then; a coding test can take the real problem's requirement lines instead of a
  built-in problem; an ended meeting can be resumed for 30 minutes. Meetings
  are kept 90 days, or until you delete one; the daily backup of `state.db` can keep a deleted one
  up to 7 days more.
- **Settings**, with an optional time limit; a protected setting is saved with your passkey.
- **Private facts** and the **Vault**, names only. Secrets are never typed in the app.
- **Devices**: notifications, sign out, remove a passkey.

**Setting it up.** The web app needs the network floor (the default; `network = "host"` in
`host.toml` turns the app off, and `zephyr status` says so). You need
[Tailscale](https://tailscale.com/download) on this machine, with
HTTPS certificates turned on for your tailnet (admin console, DNS, HTTPS Certificates). Then:

```sh
zephyr web setup
```

It asks before each step: it writes `[web]` to `zephyr.toml` with this machine's tailnet name, runs
`tailscale serve --bg http://127.0.0.1:7793` (if that is refused, it prints the `sudo` form, or
`sudo tailscale set --operator=$USER` to let your user manage serve), restarts zephyr, and prints
a link with a one-time code. Open the link on your phone to add it. Once a passkey exists it
offers to make payments wait for a passkey or the terminal (`approvals.strong_only =
loosen,money`), so Discord or iMessage alone can no longer approve one.

**Never point `tailscale funnel` at this port.** Serve keeps the app on your tailnet; a funnel
would put it on the internet. The app refuses funnel traffic, but do not rely on that alone.
`zephyr status` says whether `tailscale serve` forwards to the app.

By hand, the app is off until `zephyr.toml` has a `[web]` table:

```toml
[web]
host = "box.tail1234.ts.net"       # this machine's tailnet name, alone: no https://, port or path
port = 7793                        # the default; the daemon listens on 127.0.0.1 only
# tailnet_users = ["owner@github"] # optional: only these tailnet logins get past the front door
```

The daemon refuses any request whose `Host` is not that name, that did not come through
`tailscale serve`, or (for anything that changes something) that does not come from the app's own
page. `zephyr status` says `web: listening`, and `zephyr doctor` checks the listener and the
push key, and in its `desktop` line whether the app can take the agent's desktop over.

**Signing in.** The app has no password. Each device signs in with a passkey (Face ID, a
fingerprint, the device PIN), and a new device needs a one-time code that only you can make:

1. Type `/web enrol phone` in `zephyr chat` or `zephyr attach` (not Discord or iMessage), or run
   `zephyr web enrol phone` on the host. The reply is a link, `https://HOST/#enrol=ABCDE-FGHJK`.
2. Open the link on the phone within 10 minutes, or open the app and type the code. It works once.
3. You are told on your usual channel that `passkey phone was added`. If you did not do that,
   `/web rm phone` at once.

A session lasts 30 days, or 7 days unused. `/web` lists the passkeys and sessions, `/web rm NAME`
removes a passkey and signs its devices out (from any channel: use it for a lost phone), and
`/web signout` ends every session. Five failed sign-in attempts in ten minutes close sign-in for
15 minutes and you are told; devices already signed in keep working.

<a id="sending-a-follow-up"></a>
**Sending a follow-up.** After a coffee chat, step 3 of the wrap-up has **Send**: it shows who the
mail goes to, takes your passkey over exactly that recipient, subject and text, and the daemon hands
it to `himalaya`, once. Nothing goes without the passkey, the agent is not told, and a mail that
went cannot be sent again from there. When a send does not finish in 45 seconds the screen says it
may have gone: look in your sent mail first. No copy is saved to a Sent folder (some providers keep
one themselves); the meeting keeps what was sent.

It uses the mail account the agent has ([Mail](vault-and-cards.md#the-vault)): himalaya's config
with an `smtp` part, the password in the vault as a `raw` token allowed for `himalaya`, and the mail
server in `network.allow`. Then name the sender in `zephyr.toml` and `zephyr restart`:

```toml
[mail]
from = "My Name <me@example.org>"
```

**Notifications.** On the app's Devices screen, "Turn on notifications" subscribes that device
(on an iPhone, add the app to the Home Screen first: iOS offers notifications only there). You
then get a push when something waits for your approval, and when a reply arrives while the app
is closed. A push says no more than a Discord message would: the kind of action and its summary,
or the first 120 characters of a reply; never the agent's stated reason. On Android and desktop a
card's notification has buttons: **Deny** always, and **Approve** only for a message or a post
that your other channels could approve too. A payment, or anything that loosens a protected
setting, opens the app, where approving takes your passkey. Up to 10 devices; `/web rm NAME`
removes a passkey's devices with it. Swiping a card's notification away denies it, on Android only.

**Phone app (Android and iOS).** `mobile/` is a native app (Expo, React Native) for the same
screens: chat, approvals, activity. It is its own passkey: `/web enrol phone` gives the code, and
the phone makes a P-256 key in its Keystore (Android) or Secure Enclave (iOS) that signs only after
a fingerprint, face or screen lock, for each sign-in and approval. Build and test steps are in
`mobile/README.md`.

**Android app notifications (FCM).** The native Android app gets the same pushes through Firebase
Cloud Messaging. The message is encrypted for the app the way a web push is; Google carries
ciphertext only. To enable it: create a Firebase project and add the Android app; in Project
settings, Service accounts, generate a private key (a JSON file); then on the host run
`zephyr vault add service fcm --provider google` and paste `base64 -w0 THAT_FILE.json` at the
hidden prompt (the file needs `project_id`, `client_email` and `private_key`). `zephyr doctor`
checks that Google gives the account an access token. Without the service, the app's
subscriptions are kept and nothing is sent to them.

**iPhone app notifications (APNs).** The daemon sends to Apple itself. The alert says only
"zephyr: approve #N" or "New reply"; what the card asks and the reply's text never go to Apple, and
you read them in the app. To enable it: in the Apple Developer site, Keys, make a key with Apple Push
Notifications service and download its `.p8` file (note its Key ID and your Team ID); then on the
host run `zephyr vault add service apns --provider apple --account TEAMID.KEYID.io.github.yansigit.zephyr`
(the last part is the app's bundle id) and paste `base64 -w0 AuthKey_KEYID.p8` at the hidden
prompt. Development and App Store builds both work: a token the production service does not know
is tried on Apple's sandbox.

**Take over the desktop.** The menu's **Desktop** screen (there when the agent has a desktop)
lets you use the agent's screen yourself: tap **Take over** and approve with your passkey. While
you hold it the agent's browser and `xdotool` commands wait, and each one that waited is refused
when you hand back, since the page may have changed under it; the agent is told to take a fresh
look first. **Hand back** returns the desktop. It also goes back by itself after 10 minutes
without a key or a tap, after 60 minutes, or a minute after the app closes, and you are told. On
a phone, **Keyboard** opens a field, and what you type in it is typed on the agent's screen. One
device at a time; another can still hand it back. When the agent reaches a step only a person can do (a code
sent to your phone, "approve on your phone", a CAPTCHA), it asks you to take over here and waits: hand back, then tell it to go on.

**Watch the desktop.** To see what the agent is doing without stopping it, tap **Watch** on the
Desktop screen and approve with your passkey. You only look: taps and keys do nothing, and the
agent's browser goes on working. The view closes when you tap **Stop watching**, when anyone takes
over, when the vault or a card starts filling in a page (a card number would be on screen), and
after 60 minutes. One device watches at a time.

The screen is the agent's: it sees what is shown and can read what you type there. Sign in to
sites through [the vault](vault-and-cards.md#the-vault) rather than by typing a password. The picture comes through
the app's own connection; nothing listens for a VNC viewer, inside the container or out.

**Before a release that touches `crates/zephyr/assets/web/`**, check by hand, on iOS Safari as a
Home Screen app and on Android Chrome (a real browser is not part of the tests): enrol with
`/web enrol`, sign in, chat, send a photo with **File**, approve a held message with the passkey, deny one from a
notification, swipe one away on Android (it is denied), watch the desktop while the agent browses, take over the desktop, type into the
agent's browser with **Keyboard** (English and Korean), hand back, and `/web rm` from another
channel signs the phone out. The browser's console must show no Content-Security-Policy errors,
on the Desktop screen too, with a photo on the agent's screen.
