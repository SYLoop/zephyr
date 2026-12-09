# Skills and connectors

[← README](../README.md)

## Skills and connectors

**Skills** are how-tos the agent keeps: a folder with a `SKILL.md` (the agentskills.io format
Claude, Hermes and OpenClaw use: YAML frontmatter with `name` and a one-line `description`, then
the steps) and any files beside it. After a task that took many steps, the agent may draft one in
`skills/drafts/<name>/`; you are sent it once, and it is used only after `/skill ok NAME`. If it
changed after you were sent it, you are shown the new version first. The agent then sees each
approved skill's name and description, and reads the rest when a task calls for it.
`/skills` lists approved skills and drafts waiting; `/skill no NAME` drops a draft, `/skill diff
NAME` shows it, `/skill rm NAME` removes an approved skill, and `/skill undo NAME` takes back the
last change to it (again to go further back). On the host, `zephyr skill add DIR` adds a skill
folder of yours, approved at once (at most 32 files and 256 KB, regular files only).

**Starter skills** come with the image and are approved at the first start that sees them, on a
new install and on an upgrade alike, with a message saying so (and another when a later image adds or updates one): `report` (Markdown to a PDF, Korean
included), `slides` (Markdown to a 16:9 PDF, or a `.pptx` when you ask), `pdf` (read, look at,
merge, split, fill and encrypt PDFs) and `charts` (a PNG or SVG chart). Each writes files and sends
them to you with `send_file`; none uploads anything. `slides`' PowerPoint and `charts` fetch their
Python library on first use. `/skill rm NAME` (or `zephyr skill rm NAME`) removes one for good: no
later start or image brings it back, though `/skill undo NAME` does. A newer image updates a starter
skill you left as it was, never one you changed or replaced; a skill of yours with the same name
is left alone. The agent's own edits to one are drafts, approved only with `/skill ok`.

**Connectors** are MCP servers the agent may call. Add one on the host:

```sh
zephyr mcp add docs --url https://example.com/mcp --header 'Authorization=Bearer ${DOCS_TOKEN}' --secret DOCS_TOKEN --plain
zephyr mcp add files -- npx -y @modelcontextprotocol/server-filesystem /zephyr/projects
```

This writes an `[[mcp]]` table to `zephyr.toml` (`name`, then `url` and `headers`, or `command`,
`args` and `cwd`; also `env`, `timeout`, `enabled`), and the agent restarts after the reply in
progress. Adding a connector of the same name again replaces it and keeps the classes you gave its
tools. `/set mcp.NAME.classes.TOOL off` turns one tool off while the rest of the connector stays
(`mcp.NAME.enabled false` turns off the whole connector), and the agent's instructions name it so it is not tried; see [approvals](approvals.md). `${NAME}` is filled in from `secrets.env`; a connector whose secret is missing is left
out, and `zephyr doctor` and `/mcp` say so. zephyr's own secrets (`ZEPHYR_*`) and the channels' tokens can never be filled into a connector. The agent may also propose one in
`connectors/drafts/<name>.json`: `/mcp ok NAME` adds it, `/mcp no NAME` drops it, `/mcp rm NAME`
removes a connector, and `/mcp` lists them. The agent can use only these connectors: an MCP config
it writes itself, or a server named by URL, is refused.

A connector that runs a command does not hold its secrets: `mcp.json` has a stand-in for each
`${NAME}`, and zephyr's proxy sends the real one only to the connector's hosts, in the
`Authorization` header. A remote (`--url`) connector cannot work that way: its requests are made
by rpi's own MCP client, which does not trust zephyr's certificate. So a remote connector with a
secret holds the real one, which the agent can read, and only once you say so: `--plain` when you
add it (`zephyr mcp add docs --url … --header 'Authorization=Bearer ${DOCS_TOKEN}' --secret
DOCS_TOKEN --plain`), or `/set mcp.NAME.secrets plain` from a strong channel. A connector the
agent drafts that uses a secret, or changes one that does, is approved (`/mcp ok`) from a strong
channel only, and approving it never hands out the real secret by itself. Until then it is left
out, and `/mcp` and `zephyr doctor` say why. Remote connectors you had before this version keep
working: the upgrade writes `secrets = "plain"` for them and tells you. One secret cannot be a
plain connector's and another connector's stand-in at once; give each its own. A connector that runs a command and uses a secret must say where it goes, or it
is left out:
`zephyr mcp add NAME --host api.example.com ...`, or `/set mcp.NAME.hosts api.example.com`. For a
secret that is not an HTTPS header (a database password, a signing key), `--plain` or
`/set mcp.NAME.secrets plain` hands the connector the real one, which the agent can then read.

**Ready-made connectors.** The image carries a catalog of six, each with its command, the secret
it needs, the hosts that secret is sent to and the approval classes of its tools filled in
(`zephyr mcp catalog` lists them):

```sh
zephyr mcp add --catalog github          # asks for GITHUB_TOKEN, hidden
zephyr mcp add --catalog home-assistant --url https://home.example.com/api/mcp
zephyr mcp add --catalog brave-search --plain
```

`github` (the image's github-mcp-server), `notion` and `linear` hold only a stand-in for their
token; `linear` and `home-assistant` reach their remote server through `mcp-remote`, so their key
is a stand-in too. `brave-search` sends its key in a header zephyr does not swap, and a
`home-assistant` at an `http://` address is reached without TLS, so those need `--plain`, which
hands the server the real key, readable by the agent. `context7` needs no key. The npm servers are
fetched at their pinned version on first use. Adding an entry again keeps the class you gave any tool, and nothing else: its hosts are the
entry's (set others with `/set mcp.NAME.hosts`), and it holds its real key only if you say
`--plain` (or `plain`) in that add, even when it did before;
`zephyr doctor` tells you when a newer entry ships than the one you added. The agent can read the
catalog (`/opt/zephyr/connectors/`) and suggest an entry, but only you add one. In a chat or the
TUI, `/mcp catalog` lists the entries, `/mcp catalog NAME` shows the table one writes and where
its secret goes, and `/mcp catalog add NAME [URL] [plain]` adds it, from a strong channel only (it
decides where a secret goes); it never takes the secret itself, and names the host command that
sets it.
