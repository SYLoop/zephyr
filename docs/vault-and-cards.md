# The vault and virtual cards

[← README](../README.md)

## The vault

Logins and tokens you save for the agent live in `vault.toml` in the daemon's own folder, where
the agent cannot read them (DESIGN §4.15). The agent uses them by name and never sees a value:

- **A login** (a website's username, password and, optionally, a TOTP seed for one-time codes).
  The agent opens the login page and asks zephyr to fill it; zephyr types the values in only when
  the page is on the login's own site (scheme, host and port exactly), so a look-alike page gets
  nothing. The first fill of each login waits for your OK.
- **A token** (an API token, a mail password). The agent runs a command with it (`exec` with
  `secrets: ["NAME"]`), and the token is set as the environment variable `NAME` for that command
  only. Each program a token is used with needs your OK once (`gh` for `GH_TOKEN`, say); after
  that the same use runs without asking. Wherever the value shows up in what the command prints,
  the agent gets `[vault:NAME]` instead.
- **A token goes only to the hosts you bind it to.** The command does not get the token: it gets
  a stand-in (`zsur_…`), and zephyr's proxy swaps the real token in only in HTTPS requests to the
  hosts you named, exactly (`api.github.com` does not cover `github.com`; no wildcards). Sent
  anywhere else the stand-in is worthless, and where zephyr can see it the request is refused and
  you are told. A token bound to no host cannot be used.

When the agent wants to use one, you are asked: `the agent asks to use the token GH_TOKEN with gh
(#4); /ok 4 allows it from now on, /no 4 drops it`. When one is missing, the agent asks you to
save it and names the exact command. Save and manage entries:

- In `zephyr attach`, `/vault` opens a panel: `a` adds a login, `t` a token, `e` edits, `d`
  deletes, `r` takes back what an entry is allowed for. `/vault add login NAME SITE` and
  `/vault add token NAME` open the form filled in. Values are typed masked; a token's form
  ends with the hosts it is sent to. Each save shows a
  card of what was saved and what it may be used for, never the value. A new entry saved here is
  told to the agent, so it can carry on.
- On the host, `zephyr vault add login github --site https://github.com --user me [--totp]`,
  `zephyr vault add token GH_TOKEN --host api.github.com --host github.com` (asked for when
  left out; `edit NAME --host ..` replaces them; `--header X-Api-Key` names a header it is
  swapped in besides `Authorization`), `list`, `edit`, `rm` and `revoke NAME [PROGRAM]`. The agent
  is not told of these: tell it.
- `/vault bind GH_TOKEN api.github.com github.com` binds a token to hosts (`HOST` or `HOST:PORT`).
  The token is put into the `Authorization` header only; for an API that wants it elsewhere,
  `/vault header NAME X-Api-Key` adds a header (`/vault unheader NAME [HEADER]` takes it back).
  In any other header the request is refused and you are told.
  `/vault url NAME on` also swaps it in a request's path and query, for APIs that want the token
  in the URL (a server may repeat its URL back, so it is off by default). `/vault raw NAME on`
  hands the real token to the command as before: for a token used in a request body, for signing
  (AWS, webhooks), for gRPC, for a host with a private certificate or plain HTTP, or for a program
  that does not use the proxy (`himalaya`, `ssh`). `bind`, `header`, `url on` and `raw on` need a strong channel (`tui`,
  `chat` or a passkey unless you changed `settings.strong_channels`; in the web app always a
  passkey), also as the `/ok` of the agent's request;
  `/vault unbind NAME [HOST]`, `/vault url NAME off` and `/vault raw NAME off` work anywhere. The
  agent can ask for a binding (`the agent asks to send the token GH_TOKEN to api.github.com (#5)`).
- From any channel, `/vault` lists the names, `/vault rm NAME` deletes one, and `/vault revoke
  NAME [PROGRAM]` takes back a grant. A chat never takes a value: `/vault add` there is refused.
  Never paste a password into a chat.

**A certificate error on a bound host.** For the hosts tokens are bound to, zephyr's proxy
answers in the host's place, with a certificate from a CA that exists only in this container and
that the agent's tools are set up to trust (`zephyr doctor` lists the hosts and checks the CA). A
program that brings its own roots or pins certificates fails there at once, and nothing leaks.
For such a program mark the token `raw`, or bind it to a host that program does not use. If one
that used to work fails after a long uptime, restart with `zephyr up`: the CA is renewed only
when the container starts, and zephyr tells you once a day in its last 30 days. Never bind a token to a model provider's host: the agent's own
connection to the provider would stop.

Names: a login is lowercase (`github`, `my-bank`), a token is an environment variable name
(`GH_TOKEN`). The vault is for the main conversation; background tasks and jobs cannot use it.
The file is not encrypted (a passphrase would stop unattended restarts), and the daemon reads it
on every use, so an edit needs no reload. `[agent] env` still works, but hands a secret to every
command the agent runs; the vault is the better place for one.

What it protects against: credentials stay out of chats, transcripts and the model's context in
normal use; a login is filled only on its own site; and each new use needs your OK. What it does
not: an agent set on misusing a login, or a token you marked `raw`, can still read it (a filled
field read back, its own command's log under `.procs/`, a program that prints its environment to
a file; what a command prints is scrubbed from its log, what it writes to a file of its own is
not). A bound token it cannot read: if the host sends the token back (an echo or debug endpoint,
an error page), zephyr turns it into the stand-in again before the agent's program sees the
reply (as it is, in base64 as `curl -u` sends it, JSON-escaped or percent-encoded), and what a command prints reaches its log
already scrubbed. What is left: a host that sends the token back in another form (another case, HTML
entities, hex, a hash) is not caught; a bound host that needs a websocket, a range request or a compressed reply cannot
be used (the request fails, nothing leaks); a remote connector's secret is still in `mcp.json`; and the agent can still *use* a bound token on the hosts you bound. So
bind a token only to the API it is for, and grant it only to programs you trust with it.

<a id="mail"></a>
**Mail.** There is no mail channel, but the agent can read and send mail with `himalaya`. Save the
password as a token (`zephyr vault add token MAIL_PASSWORD`, then `/vault raw MAIL_PASSWORD on`:
himalaya speaks IMAP, which the proxy cannot swap a stand-in in) and have the agent write
`/zephyr/.config/himalaya/config.toml` with the password taken from the environment:

```toml
[accounts.me]
default = true
imap.server = "imaps://imap.example.com:993"
imap.sasl.plain.username = "me@example.com"
imap.sasl.plain.password.command = ["printenv", "MAIL_PASSWORD"]
# or "smtp://smtp.example.com:587" with smtp.starttls = true
smtp.server = "smtps://smtp.example.com:465"
smtp.sasl.plain.username = "me@example.com"
smtp.sasl.plain.password.command = ["printenv", "MAIL_PASSWORD"]
```

Both servers go in `network.allow` (`imap.example.com:993, smtp.example.com:465`), and a message
needs a `From:` header. The first `himalaya` command run with `secrets: ["MAIL_PASSWORD"]` asks you to allow
`MAIL_PASSWORD` for `himalaya`.

## Virtual cards

At a checkout the agent can ask for a virtual card instead of using a card of yours (DESIGN
§4.25). It is off until you pick a provider. Set your currency first: the cap and the limits
count in it.

What keeps a card safe is its own limit, not secrecy. A number typed into the agent's browser
can be read back by an agent that turns hostile or is fooled by a page, and no scrubbing stops
that. So every card is single use or holds at most the amount you approved, and the payment
window caps all money; hiding the number from the agent is a second line, not the first.

```sh
zephyr config set approvals.currency CAD
zephyr config set approvals.strong_only loosen,money    # needed for manual
zephyr config set cards.provider manual                 # or link
```

- **What you approve.** The card names what it pays by its address, the thing zephyr checks
  when it fills the card, and shows the agent's name for the shop on a line of its own:

  ```
  [zephyr] approve #7: payment (virtual card)
  pays: https://www.amazon.ca · the number is filled only there
  card: one you make for this purchase · up to 42.50 CAD · forgotten 15 min after you enter it
  merchant (the agent's words): "Amazon.ca"
  the agent says: "the 2 kg bag of rice from your list"
  window: 1 of 5 payments in the last 10 min
  /ok 7 · /no 7 · expires in 10 min · this one needs tui or chat or passkey
  ```

- **`manual`**: after your `/ok` (from the TUI, the host or the web app's passkey), make a
  card for this purchase in your own card app, and only a bounded one: a single-use card (a
  one-time card, such as Wise's), or a prepaid card with at most the approved amount on it.
  zephyr refuses any other card, your main card above all: it cannot limit a card it did not
  issue, and the agent could read the number back from its browser, so the card's own limit is
  what bounds it. Enter it on the host with `zephyr card put 7 single-use` or
  `zephyr card put 7 prepaid 42.50`, which asks for the number, the expiry and the code without
  showing them.
  The number stays in zephyr's memory, is typed only into a page on the approved address, and
  is forgotten after `cards.minutes` (15). zephyr sees no charge on such a card: check your card
  app, delete the card there, then `/card done 7` (it reminds you once a day until you do).
- **`link`** (Stripe's Link Agent Wallet): `zephyr vault add service cards --provider link
  --account CLIENT_ID`, then `zephyr card link` to sign in. Each card is then a request you
  approve in Link with your fingerprint or passkey: zephyr checks it first (the cap, the address,
  the payment window) and sends you Link's approval link, with no `/ok` of its own. The card is
  single use and closed when Link reports the charge. This provider is built from Link's
  published documents and has not yet been run with a real account.
- **The number never reaches the agent.** Wherever the number, its code or its expiry would show
  in a command's output, its log or a reply, it reads `[card:#7]`. zephyr types the card into
  the page itself, only into fields of the approved address's own page, or of a card frame
  that Stripe (`js.stripe.com` and its `*.js.stripe.com` frames) or Braintree
  (`assets.braintreegateway.com`) puts directly in that page. It checks the frame where it
  types: the frame's own origin, that its parent is the page, and that the page is on the
  approved address. No other frame is filled (an Adyen or Shopify checkout's card fields are
  not, for now), and the card closes if the page moves away while it types. Until an hour after
  the card closed, the agent's browser refuses to read that page back, a frame in it included (a
  field's value, the HTML, a script, a screenshot), and a `snapshot` of the page it typed into
  is refused until the page moves on. `/card` lists your
  cards; `/card close 7` (or `/card done 7`) closes one early, at the issuer too. `/stop` and
  `/pause` close every open card and stop a fill in hand.
- **One purchase per card.** The card lets one Pay click through, on the page zephyr filled it
  in, for a total the page shows within the cap. A Pay click with no fill before it is asked
  about like any payment. A second click there is asked about like any payment.
- **Limits** (`/settings`): `cards.max` (100) is the most one card may be for. The **payment
  window** covers every payment, not only cards: past `approvals.window.effects` payments (5)
  or `approvals.window.amount` (your `auto N` cap, when you set one) in
  `approvals.window.seconds` (600), the next payment waits for a strong channel whatever your
  approval mode, so a purchase split into several small ones is caught. A payment whose amount
  zephyr could not read is not counted against the amount: it waits for an ordinary `/ok`, as
  before. An install from before this version is told of the window once.
- `CDN$`, `CA$` and `C$` are Canadian dollars, and `$45 USD` is US dollars. A total written with a
  bare `$` is read as US dollars when your `approvals.currency` is USD, and as Canadian dollars
  when it is CAD and the shop's address ends in `.ca`. Anywhere else (a `.com` shop under CAD,
  for one) a bare `$` total counts as unread, so its Pay click is asked about rather than let
  through on the card.
