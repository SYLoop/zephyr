// The real server for the browser tests: the ignored test `serve_for_e2e` in
// crates/zephyr/tests/web.rs (the router, the web listener, the fake child and a passkey enrolled
// through the test authenticator), and in front of it a TLS proxy that answers as
// https://zephyr.test and adds what `tailscale serve` adds, so the app runs as in production.
const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const http = require("http");
const https = require("https");
const net = require("net");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const HOST = "zephyr.test";
const LOGIN = "owner@github";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The headers `tailscale serve` sends on to the listener.
const forward = (headers) => ({ ...headers, host: HOST, "tailscale-user-login": LOGIN });

// A TLS front on 127.0.0.1 (a free port) for the listener on `backend`.
function proxy(backend, key, cert) {
  const server = https.createServer({ key, cert }, (req, res) => {
    const up = http.request({ host: "127.0.0.1", port: backend, path: req.url, method: req.method, headers: forward(req.headers) }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on("error", () => res.destroy());
    req.pipe(up);
  });
  server.on("upgrade", (req, sock, head) => {
    const up = net.connect(backend, "127.0.0.1", () => {
      let text = `${req.method} ${req.url} HTTP/1.1\r\n`;
      for (const [k, v] of Object.entries(forward(req.headers))) text += `${k}: ${v}\r\n`;
      up.write(text + "\r\n");
      up.write(head);
      sock.pipe(up);
      up.pipe(sock);
    });
    up.on("error", () => sock.destroy());
    sock.on("error", () => up.destroy());
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

// Starts the server and its proxy. Resolves to {port (the proxy's), backend, cookie, dir, log,
// stop()}. `log`: where cargo's output goes (default <dir>/server.log). The first build after a
// source change takes minutes; `timeoutMs` bounds it.
async function startServer(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zephyr-e2e-"));
  const log = opts.log || path.join(dir, "server.log");
  const out = fs.openSync(log, "a");
  const args = ["test", "-p", "zephyr", "--test", "web", "--locked", "--", "--ignored", "--exact", "serve_for_e2e"];
  const child = spawn("cargo", args, {
    cwd: opts.root || ROOT,
    env: { ...process.env, ZEPHYR_E2E_DIR: dir },
    stdio: ["ignore", out, out],
  });
  let exited = null;
  child.on("exit", (code, signal) => { exited = { code, signal }; });
  const deadline = Date.now() + (opts.timeoutMs || 30 * 60 * 1000);
  while (!fs.existsSync(path.join(dir, "port"))) {
    if (exited) throw new Error(`the server exited (${JSON.stringify(exited)}) before it served; see ${log}:\n` + tail(log));
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error("the server did not start in time; see " + log);
    }
    await sleep(250);
  }
  const backend = Number(fs.readFileSync(path.join(dir, "port"), "utf8"));
  const cookie = fs.readFileSync(path.join(dir, "cookie"), "utf8").trim();
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(dir, "key.pem"),
    "-out", path.join(dir, "cert.pem"), "-days", "2", "-subj", "/CN=" + HOST, "-addext", "subjectAltName=DNS:" + HOST], { stdio: "ignore" });
  const front = await proxy(backend, fs.readFileSync(path.join(dir, "key.pem")), fs.readFileSync(path.join(dir, "cert.pem")));
  const port = front.address().port;
  async function stop() {
    front.close();
    fs.writeFileSync(path.join(dir, "done"), "");
    for (let i = 0; i < 120 && !exited; i++) await sleep(250);
    if (!exited) child.kill("SIGKILL");
    fs.closeSync(out);
  }
  return { port, backend, cookie, dir, log, host: HOST, origin: "https://" + HOST, stop };
}

function tail(file) {
  try {
    return fs.readFileSync(file, "utf8").split("\n").slice(-30).join("\n");
  } catch (_) {
    return "";
  }
}

module.exports = { startServer };
