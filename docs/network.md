# The agent's network

[← README](../README.md)

## The agent's network

The container runs on a Docker network of its own, and the agent has no direct route out of it. Its
programs reach the internet only through a proxy in the daemon (`HTTP_PROXY` and friends are set
for them): any public address on ports 80 and 443, and nothing else. Your machine's localhost, your
LAN, your tailnet, cloud metadata addresses (Azure's WireServer too) and every other port (SSH,
SMTP, IMAP, databases) are refused at once, and the agent gets no DNS of its own. `git`, `curl`,
`pip`, `npm`, `gh` and the browsers work as before; `ssh` and mail clients fail until you allow
their destination, and `ping` never works.

- **Allowing more.** `/set network.allow HOST:PORT, HOST:PORT` lists exact destinations beyond
  that, e.g. `imap.gmail.com:993, github.com:22, homeassistant.lan:8123` (see
  [Changing settings](settings.md#changing-settings)). The agent can only propose a change; `/ok N` from
  `zephyr attach` or `zephyr chat` applies it. Within a few seconds a listed destination is
  reachable two ways: through the proxy, and directly, by name, for programs that speak no proxy
  (himalaya, `ssh`, a database client). Its name is the only one the agent can look up, and its
  address is looked up again every hour. Remove the entry and both ways close. A refused request tells the agent which entry to ask
  for, and `sqlite3 ~/.zephyr-daemon/state.db "select * from audit where session = 'net'"` (with
  `sudo`) shows what it reached, once per destination and hour, and everything that was refused.
- **A model server on this machine** (Ollama, a local proxy) is no longer reachable on localhost.
  Have it listen on the Docker network's gateway address
  (`docker network inspect -f '{{(index .IPAM.Config 0).Gateway}}' zephyr`) and list that
  `ADDRESS:PORT` in `network.allow`.
- **zephyr's own ports** (the attach port, the iMessage webhook) are published on this machine's
  `127.0.0.1` only. `zephyr config set attach.port N` and `zephyr channel add|remove imessage`
  start the container again to publish the change; after a hand edit of those keys, run
  `zephyr up`.
- **iMessage.** BlueBubbles posts to your Tailscale address, so forward that to the webhook once:
  `sudo tailscale serve --bg --tcp 7791 tcp://127.0.0.1:7791`. `zephyr channel add imessage` (and
  `init`'s iMessage step) offers to run it for you when `tailscale serve status` does not show it
  yet, and prints the `sudo` form when this user may not manage serve; the `zephyr up` that moves an
  install over prints the line with your port. `[imessage] listen` keeps naming the Tailscale
  address and port.
- **Upgrading.** The first `zephyr up` or `zephyr upgrade` on a version with the network floor
  moves the container over and says so once. Until `tailscale serve` forwards the webhook, iMessage
  messages do not arrive (they are picked up from BlueBubbles when the daemon next starts).
- **Going back.** `network = "host"` in `~/.zephyr-daemon/host.toml`, then `zephyr up`, runs the
  container on the host's network as before: no proxy, no rules, and the agent can reach
  everything this machine can. `zephyr doctor` says which of the two is in effect, and under the
  floor proves it by trying the forbidden connections as the agent.
