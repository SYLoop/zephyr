# Where things live, and when something goes wrong

[← README](../README.md)

## Where things live

- `~/.zephyr/` (mode 0700), seen as `/zephyr` in the container: the agent's home, with sessions,
  memory and `accounts/<name>/auth.json`. The agent runs as you, so what it makes is yours.
- `~/.zephyr-daemon/` (root's, 0700), seen as `/var/lib/zephyr`: the daemon's own files, which the
  agent cannot read or change. The daemon runs as root without file overrides (only SETUID, SETGID
  and KILL), `no-new-privileges`, at most 4096 processes. `zephyr config`, `model`, `channel` and
  the rest edit these files through the container; to read one yourself, use `sudo`.
  - `zephyr.toml`: the settings.
  - `secrets.env` (0600): `KEY=value` lines, such as bot tokens. The daemon reads it at start and
    again after a change, and a variable already set in its environment wins. The agent never sees
    them: they are removed from rpi's environment and every other process zephyr starts for it. To
    give the agent one (an API key a provider reads, say), list its name in `[agent] env = ["NAME"]`.
  - `tui.token`: the `zephyr attach` token.
  - `vault.toml` (0600): the [vault](vault-and-cards.md#the-vault)'s logins and tokens, and what each may be used
    for. `zephyr vault` edits it; comments you add by hand are kept.
  - `facts.toml` (0600): your private facts: name, kind (`text`, `digits`, `email`), value and the
    targets each may go to. `zephyr facts` edits it. A value is matched however it is written (case,
    spacing, `+1 (555) 010-2345` against `5550102345`, percent-encoded, base64); a digits fact
    needs 6 digits and a text one 4 characters or it never matches.
  - `host.toml`: the projects folder, `network` (`"bridge"`, the [network floor](network.md#the-agents-network), or `"host"` to run without it), optionally `memory = "8g"` to cap the container's memory (75% of the machine's when unset),
    `packages`: the apt packages `zephyr packages` bakes into the local image, and `offered_extensions`: the image extensions `init`, `up` and `upgrade` have already added to `zephyr.toml`, so one you remove stays removed. The first `up` after upgrading to a zephyr that keeps this record adds once any image extension removed earlier, or every one if the config lists none; after that, a removal sticks.
    Used only on the host, at `zephyr up`.
  - `state.db`: inbox, outbox, jobs, spend, the actions waiting for your approval and the
    recipients you approved, and the audit of tool calls. Rows older than 90 days
    are pruned (a held action that old keeps its number and summary, not its message); a reply
    that could not be sent for 7 days is given up as `expired`.
  - `backups/` (0700): a daily copy of `state.db`, five of the files above (`zephyr.toml`,
    `secrets.env`, `vault.toml`, `facts.toml` and `host.toml`; not `tui.token`), your rules, goals
    and persona (`RULES.md`, `GOALS.md`, `PERSONA.md`) and the memory you approved
    (`approved/USER.md` and `approved/MEMORY.md`, kept as `approved-USER.md.YYYYMMDD` and
    `approved-MEMORY.md.YYYYMMDD`), with `version.YYYYMMDD` naming the zephyr that made them; the
    newest 7 of each kept. `zephyr doctor` warns when the newest is over 2 days old. It is on the
    same disk as what it copies: copy it off the machine, encrypted, since it holds secrets
    ("Copying the backups off the machine", [below](#when-something-goes-wrong)).

`zephyr up` caps the container's logs (100 MB), open files (65536) and memory (host.toml's
`memory`, else 75% of the machine's). A daemon that hangs is restarted inside the container after 5
minutes without a heartbeat.

An install from before this layout is moved over by the next `zephyr up`.

## When something goes wrong

**The upgrade failed, or the container will not start.** `docker logs --tail 100 zephyr` shows why.
`zephyr upgrade <previous version>` goes back: it restores that version's `state.db`,
`zephyr.toml`, `vault.toml` and `host.toml` backups (works offline when the image is still local).
If `up` failed to create the new container, the old one was put back and is running.

**Restoring by hand** (the CLI itself is broken, or you want a nightly backup), here the backup
of 5 November 2026:

```sh
docker stop zephyr
Z=~/.zephyr-daemon B=~/.zephyr-daemon/backups D=20261105
sudo ls $B                                       # state-YYYYMMDD.db, zephyr.toml.YYYYMMDD, ...
sudo cat $B/version.$D                           # the zephyr that made it
sudo cp $B/state-$D.db $Z/state.db
sudo rm -f $Z/state.db-wal $Z/state.db-shm
sudo mkdir -p $Z/approved
sudo cp $B/approved-USER.md.$D $Z/approved/USER.md
sudo cp $B/approved-MEMORY.md.$D $Z/approved/MEMORY.md
# The rest; leave out any you want to keep as it is now, and vault.toml and zephyr.toml unless lost (below).
for f in zephyr.toml vault.toml facts.toml host.toml secrets.env RULES.md GOALS.md PERSONA.md; do
  sudo test -e $B/$f.$D && sudo cp $B/$f.$D $Z/$f
done
zephyr up                                        # with the CLI of the version that made the backup
```

A newer `state.db` cannot be read by an older zephyr (migrations only go forward), so restore a
backup made by the version you start, or start a newer one. Put `approved/` back before the first
start: a start that finds none takes whatever the agent's working memory (`~/.zephyr/memory`)
holds as approved. A restored `state.db` also brings back what it held that day, even what you
removed, refused or took back since: recipients you approved, actions that were waiting for `/ok`,
your jobs (one whose time has passed runs at the first tick, seconds after `zephyr up`) and the
tasks that were queued or running (they start again). A restored `vault.toml` brings back logins
and grants you took back since, and a restored `zephyr.toml` settings you made stricter since,
approvals among them: leave both out of the loop unless they are lost. Once it is up, look at
`/job list`, `/held` and `/activity grants` at once.

**Copying the backups off the machine.** `backups/` sits on the disk it backs up. A root systemd
timer running [restic](https://restic.net) keeps encrypted copies elsewhere: another disk, or any
restic repository (`sftp:`, `s3:`, `b2:`, `rclone:`). With your user name for `YOU` and your
repository for `/mnt/backup/zephyr`:

```sh
sudo apt install restic
sudo sh -c 'umask 077; head -c 32 /dev/urandom | base64 > /root/zephyr-restic.key'
sudo cat /root/zephyr-restic.key    # keep a copy off this machine: without it no copy can be read
sudo restic -r /mnt/backup/zephyr -p /root/zephyr-restic.key init
sudo tee /etc/systemd/system/zephyr-offsite.service >/dev/null <<'EOF'
[Unit]
Description=Copy zephyr's backups off this disk

[Service]
Type=oneshot
Environment=RESTIC_REPOSITORY=/mnt/backup/zephyr RESTIC_PASSWORD_FILE=/root/zephyr-restic.key
ExecStart=/usr/bin/restic backup /home/YOU/.zephyr-daemon/backups /home/YOU/.zephyr-daemon/skills /home/YOU/.zephyr/memory
ExecStartPost=/usr/bin/restic forget --keep-daily 14 --keep-weekly 8 --prune
EOF
sudo tee /etc/systemd/system/zephyr-offsite.timer >/dev/null <<'EOF'
[Timer]
OnCalendar=daily
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
EOF
sudo systemctl daemon-reload && sudo systemctl enable --now zephyr-offsite.timer
```

`skills` holds the skills you approved and `.zephyr/memory` the agent's working memory, each with
its git history. Add `/home/YOU/.zephyr` whole (conversations, sign-ins) and your projects folder
if nothing else backs them up. After losing the disk: install zephyr again with `--no-init`
([Install](install.md)), restore into a new folder only root can open, not over `/` and not a
fixed name in `/tmp`, look at what came back, then copy each folder you backed up into place
(restic keeps each file's full path, owner and mode under the target):

```sh
D=$(sudo mktemp -d /root/zephyr-restore.XXXXXX)
sudo restic -r /mnt/backup/zephyr -p KEYFILE restore latest --target "$D"
sudo ls -la "$D"/home/YOU/.zephyr-daemon/backups   # the newest day is there
sudo cp -a "$D"/home/YOU/. /home/YOU/
sudo cp -a "$D"/srv/code/. /srv/code/   # each other folder you added, e.g. projects in /srv/code
sudo rm -rf "$D"   # it holds your secrets
```

then restore from `backups/` as above.

**A token leaked.** Rotate it where it was issued, then:
- the attach token: `sudo rm ~/.zephyr-daemon/tui.token`, then `zephyr doctor --fix` writes a new one
  and `zephyr restart` applies it;
- Discord, BlueBubbles or Telegram: `zephyr channel add discord|imessage|telegram` asks for the new secret;
- a provider account: `zephyr login <provider> --account NAME`;
- a vault entry: `zephyr vault edit NAME` (grants are kept);
- a connector's secret: edit `secrets.env` through `zephyr config` or `sudo`, then `zephyr reload`.

**An account fails.** With several `[[account]]`s, zephyr moves to the next one when an account is
rate limited (until its reset, else 15 min, 1 h, then 4 h), out of credit (until you top it up
with its provider and send `/account ready NAME`) or its provider is overloaded, answers 5xx or
cannot be reached (2 minutes), and tells you which. `zephyr status` shows each account's
state and the error that cooled it. A refused sign-in moves nowhere: the reply ends with
`zephyr login <provider> --account NAME`, which signs that account in again.

**Moving to a new machine.** `zephyr down`, then copy `~/.zephyr` and `~/.zephyr-daemon`
(`sudo rsync -aHAX`, keeping owners), and the projects folder at the same path. On the new
machine: install the CLI of the same version, `zephyr up`, `zephyr doctor`.

**The disk is full.** Messages, replies and backups all write to `state.db`, so they stop with it.
zephyr says so first: once the disk holding `~/.zephyr-daemon` has under 5% or 1 GiB free, the
daemon sends you one message (it looks hourly; it tells you again only after the disk was back
over 10% and 2 GiB), `zephyr doctor` warns, and `zephyr alert` posts once. The daily backup waits
while the disk has under twice `state.db`'s size free. Look at, in this order:
`docker image prune` (keep the running release and the one before it, for going back),
`~/.zephyr-daemon/*.bak` (the newest 5 versions are kept), `~/.zephyr/sessions` (task and job
sessions go after 30 days; `main` sessions stay), `.procs` logs (50 MB each, gone 30 days after they
end), and the projects' checkpoints (50 per project).

**Hearing about outages.** `zephyr alert setup <topic>` (pick a long random topic: anyone who
knows it can read it), subscribe to the topic in the ntfy app, then `zephyr alert test`. It also
posts when the disk runs low, read on the host, so with the daemon down too.
