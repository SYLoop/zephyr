// The zephyr web app (DESIGN §4.3.3): chat, approvals, settings, devices, the meeting helper and the agent's desktop
// (noVNC, from /novnc/) over the attach protocol on a WebSocket. Plain ES2020, no build step. Everything the daemon sends is put on
// the page as text (`textContent`), never as markup.
"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const state = {
    ws: null,
    next: 1,
    pending: new Map(), // request id → {resolve, reject}
    backoff: 1000,
    timer: null,
    snapshot: null,
    proposals: [],
    sheet: null, // the open card: {id, card (as received), hash}
    held: null, // a card to open once the proposals are in (`#held/ID`, a notification tap)
    turn: null, // the running turn's tool line
    live: null, // the assistant message being streamed
    pushKey: null,
    models: null,
  };

  // ---- small helpers ----

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = clean(String(text));
    return node;
  }

  // Control and direction marks are dropped for display, so text cannot hide or reorder what
  // is on a card. Hashes are always made from the text as received.
  function clean(text) {
    return text.replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/g, "");
  }

  function b64(buffer) {
    let text = "";
    for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
    return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function unb64(text) {
    const raw = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  async function sha256hex(text) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function span(secs) {
    const s = Math.max(0, Math.floor(secs));
    if (s < 60) return s + "s";
    if (s < 3600) return Math.floor(s / 60) + "m";
    if (s < 86400) return Math.floor(s / 3600) + "h";
    return Math.floor(s / 86400) + "d";
  }

  function clock(unix) {
    return new Date(unix * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
  }

  async function api(method, path, body) {
    const init = { method, credentials: "same-origin", headers: {} };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const res = await fetch(path, init);
    let data = {};
    try {
      data = await res.json();
    } catch (_) {
      // no body
    }
    return { ok: res.ok, status: res.status, body: data };
  }

  const said = (error) => (error && error.message) || "that did not work; try again";

  // ---- the socket ----

  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      const ws = state.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject({ message: "not connected; trying again" });
        return;
      }
      const id = state.next++;
      state.pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params: params || {} }));
    });
  }

  function retry() {
    clearTimeout(state.timer);
    state.timer = setTimeout(connect, state.backoff);
    state.backoff = Math.min(state.backoff * 2, 30000);
  }

  async function connect() {
    clearTimeout(state.timer);
    if (document.hidden || state.ws) return;
    // A browser cannot read a refused upgrade's status, so the session is checked first.
    let key;
    try {
      key = await api("GET", "/api/push/key");
    } catch (_) {
      // Unreachable: show the app as it was, marked offline, never a blank page.
      showApp();
      linked(false);
      retry();
      return;
    }
    if (key.status === 401) {
      showSignin("");
      return;
    }
    state.pushKey = key.ok ? key.body.key : null;
    showApp();
    if (state.ws) return;
    const scheme = location.protocol === "https:" ? "wss://" : "ws://";
    const ws = new WebSocket(scheme + location.host + "/api/ws");
    state.ws = ws;
    ws.onopen = async () => {
      state.backoff = 1000;
      try {
        const sub = await rpc("zephyr.subscribe", {});
        renderHistory(sub.messages || []);
        linked(true);
        await loadProposals();
        syncPush();
        meetingOnline();
      } catch (_) {
        // the close handler reconnects
      }
    };
    ws.onmessage = (frame) => onFrame(frame.data);
    ws.onclose = () => {
      if (state.ws === ws) state.ws = null;
      for (const waiter of state.pending.values()) waiter.reject({ message: "the connection closed; try again" });
      state.pending.clear();
      linked(false);
      if (!document.hidden) retry();
    };
  }

  // Whether the socket is up: the banner says so and Send waits for it.
  function linked(up) {
    $("offline").hidden = up;
    $("send").disabled = !up;
  }

  function onFrame(text) {
    let frame;
    try {
      frame = JSON.parse(text);
    } catch (_) {
      return;
    }
    if (frame.id !== undefined && frame.id !== null) {
      const waiter = state.pending.get(frame.id);
      state.pending.delete(frame.id);
      if (!waiter) return;
      if (frame.error) waiter.reject(frame.error);
      else waiter.resolve(frame.result);
    } else if (frame.method === "event" && frame.params) {
      onEvent(frame.params.event || {});
    }
  }

  // A hidden app closes its socket, so replies are pushed instead of sent to a page nobody
  // is looking at; it reconnects when it is shown again.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      clearTimeout(state.timer);
      if (state.ws) state.ws.close();
    } else {
      state.backoff = 1000;
      connect();
    }
  });

  // ---- sign-in ----

  function showSignin(note) {
    $("app").hidden = true;
    $("signin").hidden = false;
    $("signin-note").textContent = note;
  }

  function showApp() {
    $("signin").hidden = true;
    $("app").hidden = false;
  }

  function assertion(credential) {
    const r = credential.response;
    return {
      id: b64(credential.rawId),
      clientDataJSON: b64(r.clientDataJSON),
      authenticatorData: b64(r.authenticatorData),
      signature: b64(r.signature),
      userHandle: r.userHandle ? b64(r.userHandle) : null,
    };
  }

  // What `navigator.credentials.get` takes, from the daemon's options (base64url → bytes).
  function request(options) {
    const publicKey = {
      challenge: unb64(options.challenge),
      rpId: options.rpId,
      timeout: options.timeout,
      userVerification: options.userVerification,
    };
    if (options.allowCredentials) {
      publicKey.allowCredentials = options.allowCredentials.map((c) => ({ type: c.type, id: unb64(c.id) }));
    }
    return { publicKey };
  }

  async function signIn() {
    $("signin-note").textContent = "";
    try {
      const start = await api("POST", "/api/login/start", {});
      if (!start.ok) throw { message: start.body.error };
      const credential = await navigator.credentials.get(request(start.body.publicKey));
      const body = Object.assign({ challengeId: start.body.challengeId }, assertion(credential));
      const done = await api("POST", "/api/login/finish", body);
      if (!done.ok) throw { message: done.body.error };
      connect();
    } catch (error) {
      $("signin-note").textContent = said(error);
    }
  }

  async function enrol() {
    $("signin-note").textContent = "";
    try {
      const start = await api("POST", "/api/enrol/start", { code: $("enrol-code").value });
      if (!start.ok) throw { message: start.body.error };
      const o = start.body.publicKey;
      const credential = await navigator.credentials.create({
        publicKey: {
          rp: o.rp,
          user: { id: unb64(o.user.id), name: o.user.name, displayName: o.user.displayName },
          challenge: unb64(o.challenge),
          pubKeyCredParams: o.pubKeyCredParams,
          authenticatorSelection: o.authenticatorSelection,
          attestation: o.attestation,
          timeout: o.timeout,
          excludeCredentials: o.excludeCredentials.map((c) => ({ type: c.type, id: unb64(c.id) })),
        },
      });
      // The browser reads the attestation, so the daemon parses no CBOR.
      const r = credential.response;
      const body = {
        challengeId: start.body.challengeId,
        id: b64(credential.rawId),
        clientDataJSON: b64(r.clientDataJSON),
        authenticatorData: b64(r.getAuthenticatorData()),
        publicKey: b64(r.getPublicKey()),
        alg: r.getPublicKeyAlgorithm(),
      };
      const name = $("enrol-name").value.trim();
      if (name) body.name = name;
      const done = await api("POST", "/api/enrol/finish", body);
      if (!done.ok) throw { message: done.body.error };
      $("enrol-code").value = "";
      connect();
    } catch (error) {
      $("signin-note").textContent = said(error);
    }
  }

  // ---- the transcript ----

  function textOf(message) {
    if (!message) return "";
    if (typeof message.text === "string") return message.text; // a user turn, tag removed
    const content = message.content;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.filter((part) => part && part.type === "text").map((part) => part.text || "").join("");
  }

  const role = (message) => (message && (message.kind || message.role)) || "";

  function scrollDown() {
    const box = $("transcript");
    box.scrollTop = box.scrollHeight;
  }

  // Text with ``` fences: prose as paragraphs, code in <pre> with a copy button.
  function fill(node, text) {
    node.replaceChildren();
    const parts = text.split(/^```.*$/m);
    parts.forEach((part, i) => {
      if (i % 2 === 0) {
        if (part.trim()) node.append(inline(el("p", "prose"), part.trim()));
        return;
      }
      const code = part.replace(/^\n/, "").replace(/\n$/, "");
      const block = el("div", "code");
      const copy = el("button", "copy", "copy");
      copy.type = "button";
      copy.addEventListener("click", () => navigator.clipboard.writeText(code));
      block.append(copy, el("pre", "", code));
      node.append(block);
    });
  }

  // `code`, **bold**, [text](https://...) and bare http(s) links, as text nodes and elements
  // only: nothing the agent wrote is ever parsed as HTML.
  const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/g;

  function inline(node, text) {
    let at = 0;
    for (const m of text.matchAll(INLINE)) {
      node.append(clean(text.slice(at, m.index)));
      if (m[1] !== undefined) node.append(el("code", "", m[1]));
      else if (m[2] !== undefined) node.append(el("strong", "", m[2]));
      else {
        const link = el("a", "", m[3] !== undefined ? m[3] : m[5]);
        link.href = m[4] !== undefined ? m[4] : m[5];
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        node.append(link);
      }
      at = m.index + m[0].length;
    }
    node.append(clean(text.slice(at)));
    return node;
  }

  function addUser(message) {
    const row = el("div", "msg user");
    const origin = message.origin || {};
    row.append(el("div", "band", origin.channel || "you"));
    row.append(el("p", "prose", textOf(message)));
    $("transcript").append(row);
    scrollDown();
  }

  function addAssistant(text) {
    const row = el("div", "msg agent");
    fill(row, text);
    $("transcript").append(row);
    scrollDown();
    return row;
  }

  function addNotice(text, command) {
    const row = el("div", "msg notice");
    if (command) row.append(el("div", "band", command));
    row.append(el("pre", "", text));
    $("transcript").append(row);
    scrollDown();
  }

  function renderHistory(messages) {
    $("transcript").replaceChildren();
    state.live = null;
    state.turn = null;
    for (const message of messages) {
      const text = textOf(message);
      if (role(message) === "user") addUser(message);
      else if (role(message) === "assistant" && text.trim()) addAssistant(text);
    }
  }

  // A turn's tools, folded into one line: `▸ 3 tools  bash, read ×2 ✓ 4.1s`.
  function toolLine(done) {
    const turn = state.turn;
    if (!turn) return;
    const counts = new Map();
    for (const name of turn.names) counts.set(name, (counts.get(name) || 0) + 1);
    const names = Array.from(counts, ([name, n]) => (n > 1 ? name + " ×" + n : name)).join(", ");
    let line = "▸ " + turn.names.length + (turn.names.length === 1 ? " tool  " : " tools  ") + names;
    if (done) line += (turn.failed ? " ✗ " : " ✓ ") + ((Date.now() - turn.started) / 1000).toFixed(1) + "s";
    turn.node.textContent = clean(line);
  }

  function onEvent(event) {
    switch (event.type) {
      case "zephyr_status":
        onSnapshot(event.snapshot || {});
        break;
      case "zephyr_reply":
        addNotice(String(event.text || ""), event.command);
        if (String(event.command || "").startsWith("/goal") && !$("goals").hidden) loadGoals();
        // A reply to an approval or a `/web` command changes what the lists show.
        loadProposals();
        break;
      case "agent_start":
        state.turn = null;
        state.live = null;
        break;
      case "message_start":
      case "message_update":
      case "message_end": {
        const message = event.message;
        if (role(message) === "user") {
          if (event.type === "message_end") addUser(message);
          break;
        }
        if (role(message) !== "assistant") break;
        const text = textOf(message);
        if (!state.live && text.trim()) state.live = addAssistant(text);
        else if (state.live) fill(state.live, text);
        if (event.type === "message_end") state.live = null;
        scrollDown();
        break;
      }
      case "tool_execution_start":
        if (!state.turn) {
          state.turn = { node: el("div", "tools"), names: [], started: Date.now(), failed: false };
          $("transcript").append(state.turn.node);
        }
        state.turn.names.push(String(event.toolName || "tool"));
        toolLine(false);
        scrollDown();
        break;
      case "tool_execution_end":
        if (state.turn && event.isError) state.turn.failed = true;
        break;
      case "agent_settled":
      case "agent_end":
        toolLine(true);
        state.turn = null;
        state.live = null;
        break;
      default:
        break;
    }
  }

  // ---- the status line, the queue, the composer ----

  function statusText() {
    const snap = state.snapshot || {};
    const run = snap.run || {};
    if (!run.busy) return snap.model ? "idle · " + snap.model : "idle";
    const secs = run.since_unix_ms ? Math.max(0, Math.floor((Date.now() - run.since_unix_ms) / 1000)) : 0;
    const parts = ["working", Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0")];
    if (run.current_tool) parts.push(run.current_tool);
    if (run.tools_done) parts.push(run.tools_done + (run.tools_done === 1 ? " tool" : " tools"));
    return parts.join(" · ");
  }

  function onSnapshot(snapshot) {
    const before = state.snapshot ? state.snapshot.proposals : -1;
    state.snapshot = snapshot;
    $("status").textContent = clean(statusText());
    $("paused").hidden = !snapshot.paused;
    const waiting = snapshot.proposals || 0;
    $("waiting").hidden = waiting === 0;
    $("waiting").textContent = waiting + " waiting";
    $("stop").hidden = !(snapshot.run && snapshot.run.busy);
    const mine = (snapshot.queue || []).filter((q) => q.channel === "web");
    $("queue").hidden = mine.length === 0;
    $("queue-text").textContent = clean(mine.length + " waiting: " + (mine[0] ? mine[0].preview : ""));
    renderUpcoming();
    renderDesktop();
    if (waiting !== before) loadProposals();
  }

  setInterval(() => {
    if (state.snapshot && state.snapshot.run && state.snapshot.run.busy) {
      $("status").textContent = clean(statusText());
    }
  }, 1000);

  async function sendDraft() {
    const text = $("draft").value.trim();
    if (!text) return;
    const command = { type: "prompt", content: text };
    if ($("follow").checked) command.followUp = true;
    try {
      await rpc("send", { sessionId: "main", command });
      $("draft").value = "";
    } catch (error) {
      addNotice(said(error));
    }
  }

  // "File": each file goes up on its own (`/api/upload`), saved for the agent, and its line
  // joins the draft, which the owner then sends like anything typed.
  async function attachFiles() {
    const input = $("attach-file");
    const files = Array.from(input.files || []);
    input.value = "";
    $("attach").disabled = true;
    for (const file of files) {
      try {
        if (file.size > 25 * 1024 * 1024) throw { message: "over 25 MB" };
        const res = await fetch("/api/upload", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/octet-stream", "X-Zephyr-Name": encodeURIComponent(file.name) },
          body: file,
        });
        let data = {};
        try {
          data = await res.json();
        } catch (_) {
          // no body
        }
        if (!res.ok || !data.line) throw { message: data.error || "the file was not sent" };
        $("draft").value = $("draft").value ? $("draft").value + "\n" + data.line : data.line;
      } catch (error) {
        addNotice(clean(file.name + ": " + said(error)));
      }
    }
    $("attach").disabled = false;
  }

  // A command sent for the owner (`/web rm NAME`): its reply comes back as a notice.
  function sendCommand(text) {
    return rpc("send", { sessionId: "main", command: { type: "prompt", content: text } });
  }

  async function takeBack() {
    try {
      const back = await rpc("zephyr.dequeue", {});
      const texts = (back.texts || []).join("\n");
      if (texts) $("draft").value = $("draft").value ? $("draft").value + "\n" + texts : texts;
    } catch (error) {
      addNotice(said(error));
    }
  }

  // ---- the drawer: approvals and upcoming ----

  function openDrawer(tab) {
    $("drawer").hidden = false;
    for (const name of ["approvals", "activity", "upcoming"]) $(name).hidden = name !== tab;
    for (const button of document.querySelectorAll("#drawer [data-tab]")) {
      button.setAttribute("aria-selected", String(button.dataset.tab === tab));
    }
    if (tab === "activity") loadActivity();
  }

  // ---- the drawer: activity (the daemon's own record) and the standing grants ----

  // A grant's revoke only takes away, so it goes as the owner's own command. One the daemon
  // cannot offer (`revoke` null) says "set … back by hand" in its line, and gets no button.
  async function loadGrants(rows) {
    const grants = await rpc("zephyr.activity", { kind: "grants" });
    for (const grant of grants.entries || []) {
      const item = el("li", "row");
      item.append(el("span", "what", grant.line));
      if (typeof grant.revoke === "string" && grant.revoke.startsWith("/")) {
        const revoke = el("button", "", "Revoke");
        revoke.type = "button";
        revoke.addEventListener("click", async () => {
          if (!confirm("Send " + clean(grant.revoke) + " ?")) return;
          await sendCommand(grant.revoke).catch((error) => addNotice(said(error)));
          loadActivity();
        });
        item.append(revoke);
      }
      rows.append(item);
    }
  }

  // One page of the record; `before` is the last page's `next`. The "older" row asks for the
  // next page when it scrolls into view, or on a tap.
  async function loadPage(rows, before) {
    const page = await rpc("zephyr.activity", before ? { before } : {});
    for (const entry of page.entries || []) {
      rows.append(el("li", entry.kind === "tool" ? "row tool" : "row", entry.line));
    }
    if (!page.next) return;
    const item = el("li");
    const older = el("button", "row", "older");
    older.type = "button";
    const more = () => {
      item.remove();
      loadPage(rows, page.next).catch(() => null);
    };
    older.addEventListener("click", more);
    item.append(older);
    rows.append(item);
    if ("IntersectionObserver" in window) {
      const seen = new IntersectionObserver((hits) => {
        if (hits.some((hit) => hit.isIntersecting) && item.isConnected) {
          seen.disconnect();
          more();
        }
      });
      seen.observe(older);
    }
  }

  async function loadActivity() {
    const rows = $("activity");
    rows.replaceChildren();
    try {
      await loadGrants(rows);
      await loadPage(rows, null);
      if (!rows.firstChild) rows.append(el("li", "empty", "nothing in the last 24 hours"));
    } catch (error) {
      // A daemon without the record: no tab.
      if (error && error.code === -32601) {
        document.querySelector('#drawer [data-tab="activity"]').hidden = true;
        openDrawer("approvals");
      } else {
        rows.append(el("li", "empty", said(error)));
      }
    }
  }

  function firstLine(card) {
    return String(card || "").split("\n")[0];
  }

  async function loadProposals() {
    let list;
    try {
      list = (await rpc("zephyr.proposals", {})).proposals || [];
    } catch (_) {
      return;
    }
    state.proposals = list;
    const rows = $("approvals");
    rows.replaceChildren();
    const waiting = list.filter((p) => p.status !== "scheduled");
    if (waiting.length === 0) rows.append(el("li", "empty", "nothing waits for you"));
    for (const p of waiting) {
      const button = el("button", "row");
      button.type = "button";
      const what = p.class ? p.class + " · " + (p.summary || "") : firstLine(p.card);
      button.append(el("span", "what", "#" + p.id + " " + what));
      button.append(el("span", "when", span(p.age_secs) + " ago · expires in " + span(p.expires_in_secs)));
      button.addEventListener("click", () => openSheet(p));
      const item = el("li");
      item.append(button);
      rows.append(item);
    }
    renderUpcoming();
    await checkSheet();
    if (state.held !== null) {
      const held = list.find((p) => p.id === state.held);
      state.held = null;
      if (held) openSheet(held);
    }
  }

  function renderUpcoming() {
    const rows = $("upcoming");
    rows.replaceChildren();
    for (const p of state.proposals.filter((p) => p.status === "scheduled")) {
      const button = el("button", "row");
      button.type = "button";
      button.append(el("span", "what", "#" + p.id + " " + (p.class || "") + " · " + (p.summary || firstLine(p.card))));
      button.append(el("span", "when", "goes by itself " + (p.due_at ? clock(p.due_at) : "soon")));
      button.addEventListener("click", () => openSheet(p));
      const item = el("li");
      item.append(button);
      rows.append(item);
    }
    for (const job of (state.snapshot && state.snapshot.jobs) || []) {
      const item = el("li", "row");
      item.append(el("span", "what", job.name), el("span", "when", clock(job.next_unix)));
      rows.append(item);
    }
    if (!rows.firstChild) rows.append(el("li", "empty", "nothing is scheduled"));
  }

  // ---- the card sheet ----

  // What the sheet shows and a passkey signs: the card without its countdown, which changes
  // by itself and is shown apart, in the title.
  const signedText = (p) => String(p.signed !== undefined ? p.signed : p.card || "");

  async function openSheet(p) {
    const text = signedText(p);
    // The hash is of the text as received: what the daemon will compare.
    state.sheet = { id: p.id, hash: await sha256hex(text), strong: !!p.strong };
    const lines = text.split("\n");
    const at = lines.findIndex((line) => line.startsWith("the agent says: "));
    const reason = at >= 0 ? lines.splice(at, 1)[0] : null;
    const left = p.status === "scheduled" ? "" : " · expires in " + span(p.expires_in_secs);
    $("sheet-title").textContent = "#" + p.id + left;
    $("sheet-card").textContent = clean(lines.join("\n"));
    $("sheet-reason").hidden = reason === null;
    $("sheet-reason").open = false;
    $("sheet-reason-text").textContent = clean(reason || "");
    $("sheet-note").textContent = "";
    $("sheet").classList.remove("stale");
    $("sheet-once").hidden = !p.once;
    $("sheet-cancel").hidden = p.status !== "scheduled";
    for (const id of ["sheet-ok", "sheet-once", "sheet-no", "sheet-cancel"]) $(id).disabled = false;
    if (!$("sheet").open) $("sheet").showModal();
  }

  function staleSheet(note) {
    $("sheet").classList.add("stale");
    $("sheet-note").textContent = clean(note);
    for (const id of ["sheet-ok", "sheet-once", "sheet-no", "sheet-cancel"]) $(id).disabled = true;
  }

  // An open sheet is never rebuilt. If its proposal is gone or its card differs, it greys out.
  async function checkSheet() {
    const sheet = state.sheet;
    if (!sheet || !$("sheet").open || $("sheet").classList.contains("stale")) return;
    const now = state.proposals.find((p) => p.id === sheet.id);
    const same = now && (await sha256hex(signedText(now))) === sheet.hash;
    if (!same && state.sheet === sheet) staleSheet("this card changed or was handled; close and look again");
  }

  // Signs `op` with this session's passkey: the challenge commits to what is on screen.
  async function sign(op) {
    const made = await rpc("zephyr.web_challenge", op);
    const credential = await navigator.credentials.get(request(made.publicKey));
    return { challengeId: made.challengeId, assertion: assertion(credential) };
  }

  async function decide(verb) {
    const sheet = state.sheet;
    if (!sheet) return;
    $("sheet-note").textContent = "";
    try {
      let params = { id: sheet.id, verb };
      if (verb === "ok" || verb === "once") {
        const signed = await sign({ op: "decide", id: sheet.id, verb, card_sha256: sheet.hash });
        params = Object.assign(params, signed);
      }
      const done = await rpc("zephyr.decide", params);
      if (done.ok) staleSheet(String(done.text || "done"));
      else $("sheet-note").textContent = clean(String(done.text || ""));
    } catch (error) {
      $("sheet-note").textContent = clean(said(error));
    }
    loadProposals();
  }

  // ---- settings ----

  function editor(row) {
    let kind = row.kind || {};
    if (kind.type === "optional" && kind.inner) kind = kind.inner;
    let options = null;
    if (kind.type === "bool") options = ["true", "false"];
    else if (Array.isArray(kind.options)) options = kind.options.map(String);
    else if (kind.type === "model" && state.models) options = state.models;
    if (!options) {
      const input = el("input");
      input.value = row.value === null || row.value === undefined ? "" : String(row.value);
      input.setAttribute("aria-label", row.label);
      return input;
    }
    const select = el("select");
    select.setAttribute("aria-label", row.label);
    const current = row.value === null || row.value === undefined ? "" : String(row.value);
    for (const option of options.includes(current) ? options : [current].concat(options)) {
      const item = el("option", "", option);
      item.value = option;
      item.selected = option === current;
      select.append(item);
    }
    return select;
  }

  async function saveSetting(row, value, until, note) {
    note.textContent = "";
    try {
      let params = { key: row.key, value };
      if (until) params.until = until;
      // A protected setting is always signed: unsigned, the cookie alone could not loosen it.
      if (row.strong) params = Object.assign(params, await sign(Object.assign({ op: "set" }, params)));
      const done = await rpc("zephyr.settings_set", params);
      if (done.outcome === "changed") {
        loadSettings();
      } else if (done.outcome === "proposed") {
        note.textContent = "proposed as #" + done.id;
      } else {
        note.textContent = clean(String(done.reason || "refused"));
      }
    } catch (error) {
      note.textContent = clean(said(error));
    }
  }

  async function loadSettings() {
    const list = $("settings-list");
    let settings;
    try {
      settings = await rpc("zephyr.settings", {});
      if (!state.models) {
        const models = await rpc("zephyr.models", {}).catch(() => null);
        const all = ((models && models.accounts) || []).flatMap((a) => a.models || []);
        state.models = Array.from(new Set(all));
      }
    } catch (error) {
      $("settings-note").textContent = clean(said(error));
      return;
    }
    $("settings-note").textContent = "";
    list.replaceChildren();
    for (const section of settings.sections || []) {
      list.append(el("h3", "", section.name));
      for (const row of section.settings || []) {
        const box = el("details", "setting");
        const head = el("summary");
        const value = row.value === null || row.value === undefined ? "unset" : row.value;
        head.append(el("span", "what", row.label), el("span", "when", value + " · " + row.source));
        box.append(head, el("p", "hint", row.key + ": " + (row.help || "")));
        if (row.access !== "read-only") {
          const input = editor(row);
          const until = el("input");
          until.placeholder = "for 2h (optional)";
          until.setAttribute("aria-label", "time limit");
          const note = el("p", "note");
          note.setAttribute("role", "status");
          const save = el("button", "primary", row.strong ? "Save with passkey" : "Save");
          save.type = "button";
          save.addEventListener("click", () => saveSetting(row, input.value, until.value.trim(), note));
          const fields = el("div", "buttons");
          fields.append(input, until, save);
          box.append(fields, note);
        }
        list.append(box);
      }
    }
  }

  // ---- facts, vault, devices ----

  async function loadList(method, key, into, line) {
    const rows = $(into);
    rows.replaceChildren();
    try {
      const got = await rpc(method, {});
      for (const item of got[key] || []) rows.append(el("li", "row", line(item)));
      if (!rows.firstChild) rows.append(el("li", "empty", "none"));
    } catch (error) {
      rows.append(el("li", "empty", said(error)));
    }
  }

  const loadFacts = () =>
    loadList("zephyr.facts_list", "facts", "facts-list", (f) => {
      const allow = (f.allow || []).length ? " · allowed: " + f.allow.join(", ") : "";
      return f.name + " · " + f.kind + allow;
    });

  const loadVault = () =>
    loadList("zephyr.vault_list", "entries", "vault-list", (e) => {
      const where = e.site ? " · " + e.site : "";
      const programs = (e.programs || []).length ? " · " + e.programs.join(", ") : "";
      return e.name + " · " + e.kind + where + (e.granted ? " · granted" : " · not granted") + programs;
    });

  async function loadDevices() {
    let devices;
    try {
      devices = await rpc("zephyr.web_devices", {});
    } catch (error) {
      $("devices-note").textContent = clean(said(error));
      return;
    }
    const used = (at) => (at ? "used " + span(Date.now() / 1000 - at) + " ago" : "never used");
    const keys = $("passkeys-list");
    keys.replaceChildren();
    for (const key of devices.passkeys || []) {
      const item = el("li", "row");
      const remove = el("button", "", "Remove");
      remove.type = "button";
      remove.addEventListener("click", async () => {
        if (!confirm("Remove passkey " + key.name + " and sign its devices out?")) return;
        await sendCommand("/web rm " + key.name).catch((error) => addNotice(said(error)));
        loadDevices();
      });
      item.append(el("span", "what", key.name), el("span", "when", used(key.last_used_at)), remove);
      keys.append(item);
    }
    const sessions = $("sessions-list");
    sessions.replaceChildren();
    for (const s of devices.sessions || []) {
      const line = (s.passkey || "?") + (s.this ? " (this one)" : "") + " · seen " + span(Date.now() / 1000 - s.seen_at) + " ago";
      sessions.append(el("li", "row", line));
    }
    const push = $("push-list");
    push.replaceChildren();
    for (const p of devices.push || []) push.append(el("li", "row", (p.passkey || "?") + " · since " + clock(p.created_at)));
    if (!push.firstChild) push.append(el("li", "empty", "no device gets notifications"));
    const sub = await subscription();
    $("push-on").hidden = !!sub;
    $("push-off").hidden = !sub;
  }

  // ---- goals ----

  // Read with `zephyr.goals`; changed with the owner's `/goal` commands, whose replies come
  // back as notices and reload the list. A done goal has no number, so nothing acts on it.
  async function goalCommand(text) {
    $("goals-note").textContent = "";
    await sendCommand(text).catch((error) => {
      $("goals-note").textContent = clean(said(error));
    });
  }

  async function loadGoals() {
    const rows = $("goals-list");
    let goals;
    try {
      goals = (await rpc("zephyr.goals", {})).goals || [];
    } catch (error) {
      // A daemon without goals: no screen.
      if (error && error.code === -32601) {
        document.querySelector('#screens [data-screen="goals"]').hidden = true;
        showScreen("chat");
      } else {
        $("goals-note").textContent = clean(said(error));
      }
      return;
    }
    rows.replaceChildren();
    for (const goal of goals) {
      const open = !goal.done && Number.isInteger(goal.n);
      const item = el("li", open ? "row" : "row done");
      item.append(el("span", "what", (open ? goal.n + ". " : "") + goal.text));
      if (open) {
        for (const [label, verb] of [["Done", "done"], ["Remove", "rm"]]) {
          const button = el("button", "", label);
          button.type = "button";
          button.addEventListener("click", () => actOnGoal(goal, verb));
          item.append(button);
        }
      }
      rows.append(item);
    }
    if (!rows.firstChild) rows.append(el("li", "empty", "no goals yet"));
  }

  // `/goal done N` and `/goal rm N` name a position, and the list may have changed since it
  // was drawn (another device, the agent's proposal). So the list is read again first, and the
  // command is sent only if goal N is still the one that was tapped.
  async function actOnGoal(goal, verb) {
    let now;
    try {
      now = (await rpc("zephyr.goals", {})).goals || [];
    } catch (error) {
      $("goals-note").textContent = clean(said(error));
      return;
    }
    const same = now.some((g) => !g.done && g.n === goal.n && g.text === goal.text);
    if (!same) {
      await loadGoals();
      $("goals-note").textContent = "the list changed; look again";
      return;
    }
    goalCommand("/goal " + verb + " " + goal.n);
  }

  function addGoal() {
    // One line: the command is the whole message.
    const text = $("goal-text").value.replace(/\s+/g, " ").trim();
    if (!text) return;
    $("goal-text").value = "";
    goalCommand("/goal add " + text);
  }

  // ---- notifications ----

  async function subscription() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
    const registration = await navigator.serviceWorker.getRegistration();
    return registration ? registration.pushManager.getSubscription() : null;
  }

  async function subscribe() {
    const registration = await navigator.serviceWorker.ready;
    const sub = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: unb64(state.pushKey),
    });
    const json = sub.toJSON();
    const keys = { p256dh: json.keys.p256dh.replace(/=+$/, ""), auth: json.keys.auth.replace(/=+$/, "") };
    const saved = await api("POST", "/api/push", { endpoint: json.endpoint, keys });
    if (!saved.ok) {
      await sub.unsubscribe();
      throw { message: saved.body.error || "this push service is not one zephyr sends to" };
    }
  }

  async function unsubscribe() {
    const sub = await subscription();
    if (!sub) return;
    await api("DELETE", "/api/push", { endpoint: sub.endpoint });
    await sub.unsubscribe();
  }

  // Asked for on the tap: iOS gives permission only then, and only to a Home Screen app.
  async function pushOn() {
    const note = $("devices-note");
    note.textContent = "";
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !state.pushKey) {
        throw { message: "no notifications here; on an iPhone, add the app to the Home Screen first" };
      }
      if ((await Notification.requestPermission()) !== "granted") {
        throw { message: "notifications are blocked for this site" };
      }
      await subscribe();
    } catch (error) {
      note.textContent = clean(said(error));
    }
    loadDevices();
  }

  // On each open: a subscription made with another key (the daemon's was remade) is renewed.
  async function syncPush() {
    try {
      const sub = await subscription();
      if (!sub || !state.pushKey) return;
      const key = sub.options && sub.options.applicationServerKey;
      if (key && b64(key) !== state.pushKey) {
        await unsubscribe();
        await subscribe();
      }
    } catch (_) {
      // the Devices screen shows the state
    }
  }

  async function signOut() {
    await unsubscribe().catch(() => null);
    await api("POST", "/api/logout", {});
    if (state.ws) state.ws.close();
    showSignin("signed out");
  }

  // ---- the agent's desktop ----

  const desk = { RFB: null, rfb: null, watching: false };

  // noVNC, loaded when the screen is first used. The page's CSP (img-src 'self') refuses the
  // `data:` images noVNC builds for JPEG and PNG tiles and for the pointer's shape, so the
  // server is asked for none: tiles come lossless, and it draws the pointer into the screen.
  async function loadRFB() {
    if (!desk.RFB) {
      const RFB = (await import("/novnc/core/rfb.js")).default;
      const send = RFB.messages.clientEncodings;
      const dataImage = (e) => e === 21 || e === -260 || e === -239 || e === 0x574d5664 || (e >= -32 && e <= -23);
      RFB.messages.clientEncodings = (sock, encodings) => send(sock, encodings.filter((e) => !dataImage(e)));
      desk.RFB = RFB;
    }
    return desk.RFB;
  }

  function renderDesktop() {
    const desktop = state.snapshot ? state.snapshot.desktop : null;
    document.querySelector('#screens [data-screen="desktop"]').hidden = !desktop;
    const held = Boolean(desktop && desktop.owner);
    // The daemon closes the socket at the hand back, which clears `desk.rfb`.
    const shown = Boolean(desk.rfb);
    const watching = shown && desk.watching;
    $("desktop-take").hidden = shown && !watching;
    $("desktop-watch").hidden = shown || held;
    $("desktop-unwatch").hidden = !watching;
    $("desktop-give").hidden = !held;
    $("desktop-keys").hidden = !shown || watching;
    $("desktop-typed").hidden = !shown || watching;
    const taken = "taken over since ";
    if (held) {
      const since = new Date(desktop.since_unix * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      $("desktop-note").textContent = taken + since + "; the agent's browser waits";
    } else if ($("desktop-note").textContent.startsWith(taken)) {
      $("desktop-note").textContent = "";
    }
  }

  // "Take over" and "Watch" are each signed with the passkey; the ticket opens the socket, once.
  // A Watch only looks (the daemon's x11vnc takes no input from it) and holds nothing, so the
  // agent's browser goes on; a take, a vault or card fill, or an hour closes it.
  async function openDesktop(verb) {
    $("desktop-note").textContent = "";
    try {
      const RFB = await loadRFB();
      if (desk.rfb) desk.rfb.disconnect();
      const signed = await sign({ op: "desktop", verb });
      const got = await rpc("zephyr.desktop", Object.assign({ verb }, signed));
      const scheme = location.protocol === "https:" ? "wss://" : "ws://";
      const rfb = new RFB($("desktop-screen"), scheme + location.host + "/api/vnc", {
        wsProtocols: ["zephyr-vnc", "zt." + got.ticket],
      });
      rfb.viewOnly = verb === "watch";
      rfb.scaleViewport = true;
      rfb.addEventListener("disconnect", () => {
        if (desk.rfb === rfb) {
          desk.rfb = null;
          if (desk.watching) $("desktop-note").textContent = "the view closed";
        }
        renderDesktop();
      });
      desk.rfb = rfb;
      desk.watching = verb === "watch";
      if (desk.watching) $("desktop-note").textContent = "watching; the agent goes on working";
      renderDesktop();
    } catch (error) {
      const failed = verb === "watch" ? "the desktop could not be watched" : "the desktop was not taken over";
      $("desktop-note").textContent = clean(String((error && error.message) || failed));
    }
  }

  async function giveDesktop() {
    try {
      await rpc("zephyr.desktop", { verb: "give" });
    } catch (error) {
      $("desktop-note").textContent = clean(String((error && error.message) || "the desktop was not handed back"));
    }
  }

  // A phone has no keys until a text field has the focus: what is typed into this one goes out
  // as key presses, a composed character (Hangul, an accent) once it is whole.
  const KEYSYMS = {
    Enter: 0xff0d,
    Backspace: 0xff08,
    Tab: 0xff09,
    Escape: 0xff1b,
    Delete: 0xffff,
    ArrowLeft: 0xff51,
    ArrowUp: 0xff52,
    ArrowRight: 0xff53,
    ArrowDown: 0xff54,
  };

  function sendTyped() {
    const field = $("desktop-typed");
    if (desk.rfb) {
      for (const char of field.value) {
        const point = char.codePointAt(0);
        // X11's keysym for a character: Latin-1 as it is, the rest by its Unicode number.
        desk.rfb.sendKey(point < 0x100 ? point : 0x01000000 + point, null);
      }
    }
    field.value = "";
  }

  function wireDesktop() {
    const field = $("desktop-typed");
    $("desktop-take").addEventListener("click", () => openDesktop("take"));
    $("desktop-watch").addEventListener("click", () => openDesktop("watch"));
    $("desktop-unwatch").addEventListener("click", () => {
      if (desk.rfb && desk.watching) desk.rfb.disconnect();
    });
    $("desktop-give").addEventListener("click", giveDesktop);
    $("desktop-keys").addEventListener("click", () => field.focus());
    field.addEventListener("input", (event) => {
      if (!event.isComposing) sendTyped();
    });
    field.addEventListener("compositionend", sendTyped);
    field.addEventListener("keydown", (event) => {
      const keysym = KEYSYMS[event.key];
      if (!keysym || event.isComposing || !desk.rfb) return;
      event.preventDefault();
      desk.rfb.sendKey(keysym, null);
    });
  }

  // ---- screens and wiring ----

  // ---- the meeting helper (DESIGN §4.27) ----
  // M0: no audio and no model in the meeting. What 막혔어 shows comes from this meeting's own cards
  // and notes, at once; only the practice ladder asks the daemon, which refuses it unless 답·힌트 is
  // on. The rules are the daemon's; this mirrors them and keeps their labels on screen. Nothing is
  // sent anywhere: the follow-up is copied, or opened in the user's own mail window.

  const MARK_GAP_MS = 1500;
  const FADE_MS = 20000;
  const BREAK_SECS = 20 * 60;
  const SOON_SECS = 5 * 60;
  const RESUME_SECS = 30 * 60;
  const MAX_REQS = 12;
  const CAT_ORDER = ["main", "they_ask", "my_q", "close", "if_blank", "say", "check", "promise"];
  // Cards that no list steps through: they come up at their own moment, in the desktop HUD.
  const CAT_ASIDE = ["promise", "if_blank", "say", "check"];

  // The meeting screen's words, in the meeting's own language: "ko" is Korean, "en" and "mix"
  // English. The list of meetings and the banner, outside any one meeting, are English like the
  // rest of the app. A missing English word falls back to the Korean one.
  const MT = {
    ko: {
      KIND: { chat: "커피챗 · 회의", interview: "면접", coding: "코딩테스트" },
      KIND_SUB: { chat: "상대와 할 말을 큐카드로", interview: "내 이야기 카드로 연습이나 실전", coding: "연습 문제, 또는 실제 문제의 요구사항 줄" },
      PHASE: { prep: "준비 중", live: "진행 중", wrap: "정리" },
      TITLE_WORD: { chat: "커피챗", interview: "면접", coding: "코딩테스트" },
      RUNG: ["살짝", "힌트", "답"],
      CODE_RUNG: ["살짝", "방법", "수도코드", "코드 뼈대", "답"],
      mix: "섞어서",
      labelAssist: "연습 모드 · 답·힌트 켜짐 · 화면을 공유하면 상대도 볼 수 있어요",
      labelAccom: "편의 지원 모드 · 감독관 허락 · 답·힌트 없음",
      consent: "○ 내 메모만",
      listenOff: "○ 듣기 꺼짐",
      accomOffLong: "편의 지원 모드 · 감독관이 허락했을 때만 켜세요",
      assistOff: "답·힌트 꺼짐",
      assistOn: "답·힌트 켜짐",
      accomOn: "편의 지원 켜짐",
      accomOff: "편의 지원 꺼짐",
      noAssistInReal: "실전에서는 답·힌트를 켤 수 없어요.",
      noAccomInPractice: "편의 지원은 실전용이에요. 연습에서는 답·힌트 스위치를 써요.",
      min: (n) => n + "분",
      minOf: (a, b) => a + " / " + b + "분",
      minLeft: (n) => n + "분 남음",
      minLeftPlain: (n) => "남은 " + n + "분",
      minOver: (n) => "+" + n + "분",
      timeUp: "계획한 시간이에요",
      minIn: (n) => n + "분 지남",
      offline: "연결이 끊겼어요. 다시 이어지면 눌러 주세요.",
      tryAgain: "잘 안 됐어요. 다시 눌러 주세요.",
      undo: "되돌리기",
      // prep
      prep: "준비",
      prepHead: (i, n, kind) => "준비 " + i + "/" + n + (kind ? " · " + kind : ""),
      prepClose: "준비 닫기 · 목록으로",
      qKind: "무엇을 준비할까요?",
      langLabel: "회의 언어 · 화면도 이 말로 보여요",
      qWhoChat: "누구와, 무엇 때문에 만나나요?",
      qWhoIv: "어디 면접인가요?",
      personChat: "상대 이름",
      personIv: "회사 · 면접관",
      personChatPh: "예: 김OO",
      personIvPh: "예: OO회사 1차",
      purposeChat: "이번 목적 한 줄",
      purposeIv: "지원한 자리 한 줄",
      purposeChatPh: "예: 추천 부탁하기",
      purposeIvPh: "예: 백엔드 개발자",
      nameHint: (t) => "이름이 비어 있어요. 이대로면 제목이 「" + t + "」이 돼요. 괜찮으면 다음을 한 번 더 눌러요.",
      qProblem: "어떤 문제로 할까요?",
      loadingProblems: "문제를 읽는 중…",
      problemsAria: "연습 문제",
      ownProblem: "실제 문제",
      ownProblemSub: "문제는 고르지 않아요 · 요구사항 줄만 붙여넣어도 돼요 (안 해도 돼요)",
      reqsField: "요구사항 줄 · 한 줄에 하나, 12줄까지",
      reqsPh: "예: 빈 배열이면 0을 돌려준다\n[2, 7, 11], 목표 9 → [0, 1] (화살표가 있는 줄은 예시가 돼요)",
      qTimeCode: "시간은 얼마나 쓸까요?",
      qTime: "얼마나 할까요?",
      lengthAria: "길이",
      customMin: "직접 적기 (분)",
      planAt: "시작 시각 (선택)",
      customMinAria: "길이 (분, 5–240)",
      qCardsChat: (p) => (p ? p + wa(p) + " 할 말" : "할 말"),
      qCardsIv: "내 이야기 카드",
      qCardsCode: "내 메모 (안 써도 돼요)",
      cardsSubIv: "내 이야기를 짧게 적어 두면 연습에서 쓰고, 실전에서는 이 메모만 보여요.",
      cardsSubChat: "막혔어를 누르면 지금 차례 줄이 바로 보여요.",
      cardsSubCode: "연습이나 편의 지원 때 진행 화면에 그대로 보여요.",
      aiNote: "AI가 쓴 줄엔 [AI]가 붙어요. 지금은 모두 내가 쓴 줄이에요.",
      pasteTip: "여러 줄을 붙여넣으면 줄마다 카드가 돼요. 아래 칸은 모두 안 써도 돼요.",
      cat: { main: "큐카드", they_ask: "상대가 물을 것", my_q: "내 질문", close: "끝맺는 말", if_blank: "머리가 하얘지면", say: "쓰면서 할 말", check: "내기 전 확인", promise: "약속·할 일" },
      catIv: { main: "내 이야기" },
      catCode: { main: "내 메모" },
      catSub: { they_ask: "질문: 내 짧은 답, 한 줄로", my_q: "끝에 물어볼 것", close: "마지막에 할 말 한 줄", if_blank: "그때 할 말 한 줄. HUD에서 ⌥⇧/를 누르면 보여요.", say: "코드를 쓰는 동안 HUD에 작게 보여요.", check: "세 개면 충분해요. 비우면 기본 셋이 보여요.", promise: "진행 중 맨 위에 고정되고, 끝나면 할 일에 들어가요." },
      cardPh: { chat: "예: 근황: 이직 후 팀 분위기", interview: "예: 상황 / 할 일 / 한 일 / 결과", coding: "예: 내 순서: 빈 사전 만들기", they_ask: "예: 왜 우리 회사?: 결제 규모가 커서", my_q: "예: 팀이 요즘 가장 고민하는 것은?", close: "예: 오늘 링크 보낼게요. 고맙습니다.", if_blank: "예: 잠시 생각해 볼게요.", say: "예: 지금은 …를 해 보고 있어요. 왜냐하면 …", check: "예: 빈 목록으로 돌려 보기", promise: "예: 이력서 보내기" },
      me: "[나]",
      cardAria: (n) => "카드 " + n,
      kwPh: "굵게 볼 말 (선택)",
      kwAria: (n) => "카드 " + n + " 핵심어",
      cardDel: (n) => "카드 " + n + " 지우기",
      addLine: "+ 한 줄 추가",
      tooMany: (n) => "카드는 " + n + "장까지라 나머지는 넣지 않았어요.",
      qStart: "이대로 시작할까요?",
      fWith: "상대",
      fPurpose: "목적",
      fLength: "길이",
      fCards: "큐카드",
      notSet: "적지 않음",
      nCards: (n) => n + "장",
      nPromises: (n) => " · 약속 " + n + "개",
      startConsent: " · 상대 음성은 듣지 않아요. 막혔어를 누르면 내 큐카드와 메모만 보여요.",
      qMode: "연습인가요, 실전인가요?",
      modeAria: "연습 또는 실전",
      practice: "연습",
      real: "실전",
      practiceSubIv: "친구와 모의면접, 혼자 연습",
      practiceSubCode: "혼자 또는 같이 푸는 연습",
      realSubIv: "미리 쓴 메모만 보여요. AI와 듣기는 꺼져요",
      realSubCode: "힌트가 꺼지고 남은 시간이 보여요",
      assistSubOn: "끄면 라벨도 사라져요",
      assistSubOff: '켜면 "답·힌트 켜짐"이 화면에 계속 보여요. 힌트를 누르면 그때 쓰는 내 카드, 요구사항, 에러가 AI(Claude)로 가요.',
      accomSubIv: "시간, 내 메모, 어디까지 했지, 쉬는 알림. 허락받을 때 모두 말하세요. 답·힌트는 없어요.",
      accomSubCode: "시간, 쉬는 알림, 미리 쓴 내 순서와 메모, 어디까지 했지, 읽기 도움, 요구사항 체크, 문제에 있는 예시, 쓰면서 할 말, 내기 전 확인 목록. 감독관에게 이 항목을 모두 허락받으세요. 답·힌트는 없어요.",
      titleField: (t) => "제목 (비우면 「" + t + "」)",
      back: "이전",
      list: "목록",
      next: "다음",
      start: "시작",
      startHint: "통화가 시작되면 누르세요",
      savedAt: (t) => "저장됨 · " + t,
      saveFail: "저장하지 못했어요. 다시 눌러 주세요.",
      problemsFail: "연습 문제를 못 읽었어요.",
      startedRealAccom: "실전 · 편의 지원으로 시작해요. 답·힌트는 켤 수 없어요.",
      startedReal: "실전으로 시작해요. 답·힌트는 켤 수 없어요.",
      started: "시작해요. 통화가 시작되면 통화 시작을 눌러요.",
      startFail: "시작하지 못했어요. 다시 눌러 주세요.",
      // switches
      changeFail: "바꾸지 못했어요.",
      realAssistOff: "실전으로 바꿔서 답·힌트를 껐어요.",
      offFail: "끄지 못했어요. 다시 눌러 주세요.",
      assistOnToast: '답·힌트를 켰어요. "답·힌트 켜짐"이 화면에 계속 보여요.',
      assistOffToast: "답·힌트를 껐어요.",
      accomOnToast: '편의 지원을 켰어요. "편의 지원 모드 · 감독관 허락"이 계속 보여요.',
      accomOffToast: "편의 지원을 껐어요.",
      // 막혔어
      chipSay: "지금 할 말",
      chipRecallChat: "어디까지 했지 · 내 메모",
      chipThisNote: "지금 메모",
      chipRecall: "어디까지 했지",
      chipNextNote: "다음 메모",
      chipRest: "쉬어 가기",
      chipNextAnswer: "다음 단계 · 답",
      chipNextHint: "다음 단계 · 힌트",
      chipEnable: "답·힌트 켜기",
      chipStory: "내 이야기",
      chipThey: "상대가 물은 것…",
      chipMyQ: "내 질문",
      close: "닫기",
      lastStep: "마지막 단계예요",
      fromStart: "처음부터",
      nextItem: "다음 항목 ›",
      prevItem: "‹ 이전",
      doneItem: "했어요",
      cueN: (n) => "큐카드 " + n,
      cueBasis: (n, ai) => "근거: 큐카드 " + n + (ai ? " (AI가 쓴 줄)" : " (내가 쓴 줄)"),
      noCue: "큐카드가 없어요",
      cueBasisNone: "근거: 내 큐카드",
      noteN: (i, n) => "내가 쓴 메모 " + i + "/" + n,
      noteBasis: "출처: 내가 쓴 메모 · AI 없음",
      noNotes: "준비한 메모가 없어요",
      noNotesBasis: "메모 추가로 한 줄 적어 두면 여기 보여요",
      recall: "어디까지 했지",
      recallAccom: "편의 지원 · 어디까지 했지",
      reqsKofN: (k, n) => "요구사항 " + k + "/" + n,
      recallAccomBasis: "근거: 내 메모와 시계 · 풀이 힌트 없음",
      lastMemo: (t, s) => "마지막 메모 " + t + ": " + s,
      noOwnNotes: "적어 둔 메모는 없어요",
      recallCode: (title, r) => title + " · 열어 본 힌트 " + r + "/5단계 · ",
      passed: " 지남",
      fromNote: (t) => "근거: 내 메모 " + t,
      fromClock: "근거: 시작 시각과 연 단계",
      notesPre: "내 메모 ",
      notesPost: (mark) => "까지 봤어요" + (mark ? " · 마지막 표시 " + mark : ""),
      notesBasis: "근거: 내가 넘긴 메모와 표시 · AI 없음",
      nowOn: (n) => " · 지금 " + n + "번",
      memoAt: (t) => "내 메모 " + t,
      lastMemoPre: "마지막 메모: ",
      memoBasis: (t, k) => "근거: 내 메모 " + t + " · 체크한 큐카드 " + k + "개",
      doneCards: (k) => "체크한 큐카드 " + k + "개",
      doneBasisMark: (t) => "근거: 체크한 큐카드 · 마지막 표시 " + t,
      doneBasis: "근거: 체크한 큐카드 · 메모 없음",
      restLabel: "편의 지원 · 쉬는 알림",
      restPre: "잠깐 쉬어 가기 · ",
      restKw: "1분",
      restPost: " · 숨 세 번, 물 한 모금",
      restBasis: "풀이와 상관없는 알림이에요 · 20분마다 한 번",
      calmLabel: "숨 고르기",
      calmKw: "숨 한 번",
      calmPost: " · 다시 말해 달라고 해도 괜찮아요",
      calmBasis: "막혔을 때 쓰는 말 · AI 없음",
      offLabel: "연습 · 답·힌트 꺼짐",
      offKw: "답·힌트가 꺼져 있어요",
      ladderLabel: (n, of, name) => "연습 " + n + "/" + of + " · " + name,
      ladderBasisCode: "연습 문제 전용 · 실전에서는 켤 수 없어요",
      ladderBasisAi: "AI(Claude)가 만듦 · 틀릴 수 있어요 · 실전에서는 켤 수 없어요",
      noModel: "이 서버에는 AI 힌트가 연결되어 있지 않아요",
      errorField: "에러 붙여넣기",
      errorPh: "예: IndexError: list index out of range",
      errorAsk: "쉬운 말로 보기",
      ladderBasisIv: "내 이야기 카드로 만듦 · 실전에서는 켤 수 없어요",
      writeStoryFirst: "이야기 카드를 먼저 써 주세요",
      hintFail: "힌트를 못 불러왔어요",
      // live
      nowN: (n, s) => "지금 " + n + " · " + s,
      noCardsMemo: "큐카드 없음 · 메모만",
      ivRealAccom: "내 메모 · AI와 듣기 꺼짐",
      ivReal: "내 메모만 · AI와 듣기 꺼짐",
      codeRealReqs: (k, n) => "요구사항 " + k + "/" + n + " · 힌트 없음",
      codeRealNotes: "내 메모 · 힌트 없음",
      timerOnly: "힌트 꺼짐 · 시간만",
      storyN: (i, n, s) => "내 이야기 " + i + "/" + n + " · " + s,
      noStories: "내 이야기 카드 없음",
      stepN: (r) => " · 단계 " + r + "/5",
      island: "힌트 아일랜드",
      stuck: "막혔어",
      endChat: "회의 끝 · 정리",
      endOther: "끝 · 돌아보기",
      endQ: "회의를 끝낼까요?",
      endYes: "끝내기",
      endNo: "계속하기",
      endConfirm: "회의 끝내기 확인",
      finished: "끝났어요",
      endPhone: "종료",
      mark: "★ 지금 표시",
      markAria: "지금 시간에 표시 남기기",
      widgets: "위젯",
      widgetsOpen: "위젯 열기 (⌥⇧G)",
      widgetsClose: "위젯 닫기 (Alt+Shift+G)",
      widgetBar: "위젯 바",
      keysLine: "Space 막혔어 · ⌥⇧G 위젯 · 화면 공유에도 그대로 보여요.",
      memo: "메모",
      wCards: "큐카드",
      wConsent: "동의",
      wMyNotes: "내 메모",
      wReqs: "문제 · 요구사항",
      wReqsOnly: "요구사항",
      wStories: "내 이야기 카드",
      wSteps: "문제 · 힌트 단계",
      callStart: "통화 시작",
      callStartSub: "통화가 시작되면 눌러요. 시계가 0부터 다시 가요.",
      callReset: "시계 다시 맞추기",
      clockSet: "시계를 0부터 다시 셌어요.",
      clockFail: "시계를 맞추지 못했어요. 다시 눌러 주세요.",
      cardList: "카드 목록",
      promise: "약속",
      moveFail: "넘기지 못했어요.",
      doneSr: "했음",
      pinned: "고정했어요. 위젯을 닫아도 남아요.",
      unpinned: "고정을 풀었어요.",
      pinAria: (t) => t + " 고정",
      closeAria: (t) => t + " 닫기",
      ivRealSubAccom: "편의 지원 · 쉬는 알림 20분마다. 미리 쓴 메모만 보여요. AI 없음, 듣지 않음.",
      ivRealSub: "미리 쓴 메모만 보여요. AI 없음, 듣지 않음, 화면 공유에 보임.",
      noCards: "준비한 카드가 없어요.",
      addNote: "메모 추가",
      noNotesNudge: "준비한 메모가 없어요 ·",
      addNotePh: "예: 결제 장애, 3일 만에 복구",
      addNoteAria: "내 메모 한 줄",
      save: "저장",
      cancel: "취소",
      noteAdded: "메모를 넣었어요.",
      noteAddFail: "메모를 넣지 못했어요.",
      readAid: "읽기 도움 · 글 크게, 줄 간격 넓게",
      readAidSub: "편의 지원에서만 · 문제 글, 요구사항 줄, 내 메모 · 풀이는 없어요",
      readAidOn: "글을 크게, 줄 간격을 넓게 했어요.",
      readAidOff: "읽기 도움을 껐어요.",
      reqs: "요구사항",
      reqAria: (n, r) => "요구사항 " + n + ": " + r,
      reqNext: "다음 줄 체크",
      reqChecked: (n) => "요구사항 " + n + "번을 체크했어요.",
      reqFail: "체크하지 못했어요.",
      reqsPaste: "요구사항 줄 붙여넣기 · 한 줄에 하나",
      reqsSaved: "요구사항 줄을 저장했어요.",
      hintSteps: "힌트 단계",
      rungOpened: "열었어요",
      rungAnswer: "답 코드 봤어요",
      rungNotYet: "아직 안 열었어요",
      rungOff: "꺼져 있어요",
      rungNext: "다음 단계 열기",
      oneStep: "한 번에 한 단계씩 열려요.",
      realCodeSub: "문제 글을 줄로 나눠 적기만 해요. 풀이는 없어요. 쉬는 알림은 20분마다.",
      myNotes: "내 메모",
      consentTitle: "○ 상대 음성은 듣지 않아요",
      consentSub: "지금은 소리를 쓰지 않아요. 내가 쓴 카드와 메모만 써요. 아무것도 밖으로 보내지 않아요.",
      consentM3: "상대에게 동의 받기 · M3",
      markTime: "지금 표시 · 시간만 남김",
      memoPh: "덧붙일 말 (안 써도 돼요)",
      memoField: "한 줄 덧붙이기",
      noteDel: (t) => t + " 메모 지우기",
      noMemos: "아직 메모가 없어요.",
      markLine: (n) => n + "분 · ★ 표시",
      bareMarks: (n) => (n > 1 ? n + "줄" : "한 줄") + "은 ★ 표시뿐이에요. 무엇이었는지 적거나 지워요.",
      bareDel: (n) => (n > 1 ? n + "줄 모두 지우기" : "지우기"),
      justMarked: "방금 표시했어요.",
      marked: (t) => t + "에 표시했어요.",
      lblMissed: "질문 놓침",
      lblFollow: "나중에",
      markFail: "표시하지 못했어요.",
      markOnly: "지금 표시만 눌러도 돼요.",
      memoSaved: (t) => "메모 저장됨 · " + t,
      memoFail: "메모를 저장하지 못했어요.",
      deleted: "지웠어요.",
      deleteFail: "지우지 못했어요.",
      endFail: "끝내지 못했어요. 다시 눌러 주세요.",
      breakToast: "20분 지났어요. 잠깐 쉬어 가요.",
      // wrap
      saving: "저장 중…",
      saved: "저장됨",
      notSaved: "저장 못 함",
      wrapSaveFail: "저장하지 못했어요. 고친 내용은 화면에 남아 있어요.",
      savedToList: "저장됨 · 아무것도 보내지 않았어요.",
      wrapChat: (t) => "회의 정리 · " + t,
      lookBack: (mode, what) => mode + " 돌아보기 · " + what,
      wrapClose: "닫기 · 저장하고 목록으로",
      steps: ["1 요약", "2 할 일", "3 초안"],
      stepsAria: "단계",
      sumQ: "요약이 맞나요?",
      sumEmpty: "적은 메모가 없어서 비어 있어요. 한 줄 적어도 되고 비워 둬도 돼요.",
      sumAria: (n) => "요약 " + n,
      sumDel: (n) => "요약 " + n + " 지우기",
      saveToList: "저장 · 목록으로",
      looksRight: "맞아요",
      todos: "할 일",
      todoCap: "할 일은 3개까지예요. 적을수록 실제로 하게 돼요.",
      noTodos: "찾은 할 일이 없어요. 하나 적어 둘까요?",
      todoOn: (n) => "할 일 " + n + " 넣기",
      todoPh: "할 일",
      duePh: "언제 · 미정",
      todoAria: (n) => "할 일 " + n,
      dueAria: (n) => "할 일 " + n + " 언제",
      todoDel: (n) => "할 일 " + n + " 지우기",
      addTodo: "+ 할 일 추가",
      draftTo: (p) => (p ? p + "에게 " : "") + "보낼 초안",
      to: "받는 사람",
      toPh: "메일 주소 (안 써도 돼요)",
      subject: "제목",
      draft: "초안",
      openMail: "메일 앱에서 열기",
      mailNote: "보내기는 이 서버의 himalaya로 보내요. 복사하거나 메일 앱을 열어 직접 보내도 돼요.",
      send: "보내기",
      sendAria: "보내기 확인",
      sendQ: (to) => to + "에게 이대로 보낼까요? 패스키로 확인해요.",
      sendYes: "서명하고 보내기",
      sending: "보내는 중…",
      sentTo: (to, at) => at + "에 " + to + "에게 보냈어요.",
      sendUnsure: "끝까지 확인하지 못했어요. 이미 갔을 수 있으니 보낸 편지함을 먼저 확인해요.",
      sendFail: (why) => "보내지 못했어요: " + why,
      copy: "복사",
      copied: "초안을 복사했어요. 보내기는 직접 해요.",
      copyFail: "복사하지 못했어요. 글을 골라 두었으니 직접 복사해 주세요.",
      timeUsed: "시간",
      usedOfPlan: (a, b) => a + "분 사용 (계획 " + b + "분)",
      hintsOpened: "열어 본 힌트",
      rungsN: (n, of) => n + "/" + of + "단계",
      hints: "답·힌트",
      wasOff: "꺼져 있었어요",
      answerCode: "답 코드",
      seen: "봤어요",
      notSeen: "안 봤어요",
      reqsChecked: "요구사항 체크",
      marksN: "★ 표시",
      realWrapSub: "실전에서는 아무것도 듣거나 적지 않았어요. 기억날 때 한 줄만 남겨 두세요.",
      oneLine: "한 줄 남기기",
      nextOne: "다음에 해 볼 것 하나",
      promiseQ: "무엇을 약속했나요?",
      promisePh: "예: 이력서 보내기 (없으면 비워 두세요)",
      promiseSub: "할 일에 들어가요.",
      againPick: "다시 연습할 이야기 하나",
      again: (t) => "다시 연습: " + t,
      longest: "가장 오래 머문 곳",
      stageTook: (stage, n) => ({ Read: "읽기", Example: "예시", Plan: "방법 고르기", Code: "코드 쓰기", Test: "확인" }[stage]) + " · " + n + "분",
      STAGE_NEXT: { Read: "한 문장씩 소리 내어 읽기", Example: "작은 예시 하나만 손으로 풀기", Plan: "3분 안에 방법 고르기", Code: "쓰기 전에 단계부터 적기", Test: "더 일찍 돌려 보기" },
      nextOnePh: "예: 내일 답 없이 다시 풀기",
      retryNoHints: "내일 답 없이 다시 풀기",
      nothingSentChat: "직접 보내기를 누르고 패스키로 확인하기 전에는 아무것도 보내지 않아요.",
      nothingSent: "아무것도 보내지 않아요. 나만 보는 기록이에요.",
      resume: "다시 이어가기",
      resumeSub: "끝낸 지 30분 안에는 이어갈 수 있어요. 답·힌트와 편의 지원은 다시 켜야 해요.",
      resumed: "다시 이어가요.",
      resumeFail: "이어가지 못했어요. 끝낸 지 30분이 지났을 수 있어요.",
      // delete
      // the list and the banner
      listTitle: "회의",
      newPrep: "새로 준비",
      listSub: "소리를 듣지 않고, 내가 확인하지 않으면 아무것도 보내지 않아요. 내가 쓴 카드와 메모만 써요.",
      phoneSwitch: "폰 리모컨 화면",
      phoneSwitchSub: "큰 막혔어 버튼을 아래에 둬요. 폰에서는 저절로 켜져요.",
      loadingList: "읽는 중…",
      noMeetings: "아직 회의가 없어요. 새로 준비를 눌러 시작해요.",
      emptyPrep: "빈 준비",
      clearEmpty: (n) => "빈 준비 지우기 · " + n + "개",
      clearedEmpty: (n) => "빈 준비 " + n + "개를 지웠어요.",
      clearEmptyFail: "빈 준비를 다 지우지 못했어요.",
      listFail: "회의 목록을 못 읽었어요.",
      openFail: "그 회의를 못 열었어요.",
      liveNow: (t) => "진행 중인 회의 · " + t,
      liveOpen: "열기",
      liveAria: (t) => "진행 중인 회의 " + t + " 열기",
      // the clock reset, the pickers, hints without a problem
      resetQ: "통화 시계를 다시 맞출까요?",
      resetYes: "다시 맞추기",
      resetNo: "그대로",
      resetAria: "통화 시계 다시 맞추기 확인",
      pickThey: "상대가 물은 것 · 골라요",
      pickMyQ: "내 질문 · 골라요",
      pickBasis: "고른 카드가 지금 차례가 돼요",
      noProblemHints: "답·힌트는 연습 문제를 고르거나 요구사항 줄을 붙여넣으면 쓸 수 있어요",
      realWrapSubIv: "실전 면접에서는 내 메모만 보였고, 아무것도 듣지 않았어요. 기억날 때 한 줄만 남겨 두세요.",
      realWrapSubCode: "실전 테스트에서는 힌트가 꺼져 있었고, 아무것도 듣지 않았어요. 기억날 때 한 줄만 남겨 두세요.",
      nextOnePhIv: "예: 이야기마다 결과부터 말하기",
      nextOnePhIvReal: "예: 결제 장애 이야기를 더 짧게",
      nextOnePhCodeReal: "예: 코드 쓰기 전에 조건부터 읽기",
      del: "이 회의 기록 지우기",
      delAria: "지우기 확인",
      delQ: "카드, 메모, 정리까지 모두 바로 지워요. 되돌릴 수 없어요.",
      delYes: "지우기",
      delDone: "회의 기록을 지웠어요.",
    },
    en: {
      KIND: { chat: "Coffee chat · meeting", interview: "Interview", coding: "Coding test" },
      KIND_SUB: { chat: "Cue cards for what to say", interview: "Your story cards, practice or real", coding: "A practice problem, or the real problem's requirement lines" },
      PHASE: { prep: "Preparing", live: "Live", wrap: "Wrap-up" },
      TITLE_WORD: { chat: "Coffee chat", interview: "Interview", coding: "Coding test" },
      RUNG: ["Nudge", "Hint", "Answer"],
      CODE_RUNG: ["Nudge", "Method", "Steps", "Skeleton", "Answer"],
      mix: "Mixed",
      labelAssist: "Practice mode · hints on · shows if you share your screen",
      labelAccom: "Accommodation mode · approved by proctor · no hints or answers",
      consent: "○ My notes only",
      listenOff: "○ Not listening",
      accomOffLong: "Accommodation mode · turn on only if the proctor approved",
      assistOff: "Hints off",
      assistOn: "Hints on",
      accomOn: "Accommodation on",
      accomOff: "Accommodation off",
      noAssistInReal: "Hints can't be turned on in a real session.",
      noAccomInPractice: "Accommodation mode is for real sessions. In practice, use the hints switch.",
      min: (n) => n + " min",
      minOf: (a, b) => a + " / " + b + " min",
      minLeft: (n) => n + " min left",
      minLeftPlain: (n) => n + " min left",
      minOver: (n) => "+" + n + " min",
      timeUp: "Planned time reached",
      minIn: (n) => n + " min in",
      offline: "Disconnected. Press again once it reconnects.",
      tryAgain: "That didn't work. Press again.",
      undo: "Undo",
      prep: "Prep",
      prepHead: (i, n, kind) => "Prep " + i + "/" + n + (kind ? " · " + kind : ""),
      prepClose: "Close prep · back to the list",
      qKind: "What are you preparing for?",
      langLabel: "Meeting language · the screen uses it too",
      qWhoChat: "Who are you meeting, and why?",
      qWhoIv: "Where is the interview?",
      personChat: "Their name",
      personIv: "Company · interviewer",
      personChatPh: "e.g. Sam Lee",
      personIvPh: "e.g. Acme, first round",
      purposeChat: "The purpose, in one line",
      purposeIv: "The role, in one line",
      purposeChatPh: "e.g. Ask for a referral",
      purposeIvPh: "e.g. Backend developer",
      nameHint: (t) => "No name yet, so the title will be “" + t + "”. Press Next again if that's fine.",
      qProblem: "Which problem?",
      loadingProblems: "Loading problems…",
      problemsAria: "Practice problems",
      ownProblem: "The real problem",
      ownProblemSub: "No built-in problem · paste its requirement lines if you like (optional)",
      reqsField: "Requirement lines · one per line, up to 12",
      reqsPh: "e.g. Return 0 for an empty array\n[2, 7, 11], goal 9 → [0, 1]  (a line with an arrow becomes your example)",
      qTimeCode: "How long is the test?",
      qTime: "How long is the call?",
      lengthAria: "Length",
      customMin: "Other (minutes)",
      planAt: "Starts at (optional)",
      customMinAria: "Length (minutes, 5–240)",
      qCardsChat: (p) => (p ? "What to say with " + p : "What to say"),
      qCardsIv: "My story cards",
      qCardsCode: "My notes (optional)",
      cardsSubIv: "Short lines about your own stories: used in practice; in a real interview only these show.",
      cardsSubChat: "Press Stuck and the current line shows at once.",
      cardsSubCode: "Shown on the live screen in practice or with accommodation.",
      aiNote: "Lines written by AI are marked [AI]. Right now every line is yours.",
      pasteTip: "Paste several lines and each becomes a card. Every section below is optional.",
      cat: { main: "Cue cards", they_ask: "They may ask", my_q: "My questions", close: "To end", if_blank: "If I go blank", say: "Say while coding", check: "Before I hand in", promise: "Promises" },
      catIv: { main: "My stories" },
      catCode: { main: "My notes" },
      catSub: { they_ask: "Question: your short answer, in one line", my_q: "To ask near the end", close: "One line to finish with", if_blank: "One line to say then. In the HUD, Option+Shift+/ shows it.", say: "Shown small in the HUD while you write code.", check: "Three are enough. Leave empty for the usual three.", promise: "Pinned at the top during the call; they become to-dos after." },
      cardPh: { chat: "e.g. Catch-up: how's the new team", interview: "e.g. Situation / task / action / result", coding: "e.g. My step: make an empty map", they_ask: "e.g. Why us?: your payments scale", my_q: "e.g. What's the team's biggest problem now?", close: "e.g. I'll send the link today. Thank you.", if_blank: "e.g. Let me think about that for a second.", say: "e.g. I'm trying … because …", check: "e.g. Try an empty list", promise: "e.g. Send my resume" },
      me: "[Me]",
      cardAria: (n) => "Card " + n,
      kwPh: "Word to bold (optional)",
      kwAria: (n) => "Card " + n + " keyword",
      cardDel: (n) => "Delete card " + n,
      addLine: "+ Add a line",
      tooMany: (n) => "Cards are capped at " + n + "; the rest were left out.",
      qStart: "Ready to start?",
      fWith: "With",
      fPurpose: "Purpose",
      fLength: "Length",
      fCards: "Cue cards",
      notSet: "Not set",
      nCards: (n) => String(n),
      nPromises: (n) => " · " + n + (n === 1 ? " promise" : " promises"),
      startConsent: " · Not listening to them. Stuck shows only your own cards and notes.",
      qMode: "Practice or real?",
      modeAria: "Practice or real",
      practice: "Practice",
      real: "Real",
      practiceSubIv: "Mock interview with a friend, or alone",
      practiceSubCode: "Solving alone or with someone",
      realSubIv: "Only your own notes show. AI and listening are off",
      realSubCode: "Hints off; the time left shows",
      assistSubOn: "Turning it off removes the label",
      assistSubOff: 'Turn on and "hints on" stays on screen. When you press for a hint, the card, the requirement lines or the error it is made from goes to an AI (Claude).',
      accomSubIv: "Time, your notes, where-was-I, break reminders. Name them all when you ask. No hints or answers.",
      accomSubCode: "Time, break reminders, your own steps and notes written before, where-was-I, reading aid, requirement checklist, the problem's own example, your sentence to say while coding, your check list before handing in. Ask the proctor to approve every one of these. No hints or answers.",
      titleField: (t) => "Title (empty = “" + t + "”)",
      back: "Back",
      list: "List",
      next: "Next",
      start: "Start",
      startHint: "Press when the call starts",
      savedAt: (t) => "Saved · " + t,
      saveFail: "Couldn't save. Press again.",
      problemsFail: "Couldn't load the practice problems.",
      startedRealAccom: "Real, with accommodation. Hints can't be turned on.",
      startedReal: "Real session. Hints can't be turned on.",
      started: "Started. Press Call started when the call begins.",
      startFail: "Couldn't start. Press again.",
      changeFail: "Couldn't change it.",
      realAssistOff: "Switched to real, so hints are off.",
      offFail: "Couldn't turn it off. Press again.",
      assistOnToast: 'Hints on. "Practice mode · hints on" stays on screen.',
      assistOffToast: "Hints off.",
      accomOnToast: 'Accommodation on. "Accommodation mode · approved by proctor" stays on screen.',
      accomOffToast: "Accommodation off.",
      chipSay: "What to say",
      chipRecallChat: "Where was I · my notes",
      chipThisNote: "This note",
      chipRecall: "Where was I",
      chipNextNote: "Next note",
      chipRest: "Take a break",
      chipNextAnswer: "Next step · answer",
      chipNextHint: "Next step · hint",
      chipEnable: "Turn hints on",
      chipStory: "My story",
      chipThey: "They asked…",
      chipMyQ: "My questions",
      close: "Close",
      lastStep: "That's the last step",
      fromStart: "From the start",
      nextItem: "Next item ›",
      prevItem: "‹ Back",
      doneItem: "Done",
      cueN: (n) => "Cue card " + n,
      cueBasis: (n, ai) => "From cue card " + n + (ai ? " (an AI line)" : " (your line)"),
      noCue: "No cue cards",
      cueBasisNone: "From your cue cards",
      noteN: (i, n) => "Your note " + i + "/" + n,
      noteBasis: "Source: your own note · no AI",
      noNotes: "No notes prepared",
      noNotesBasis: "Add a note and it shows here",
      recall: "Where was I",
      recallAccom: "Accommodation · where was I",
      reqsKofN: (k, n) => "requirements " + k + "/" + n,
      recallAccomBasis: "From your notes and the clock · no solution hints",
      lastMemo: (t, s) => "Last note " + t + ": " + s,
      noOwnNotes: "No notes written",
      recallCode: (title, r) => title + " · hints opened " + r + "/5 · ",
      passed: "",
      fromNote: (t) => "From your note at " + t,
      fromClock: "From the clock and the steps opened",
      notesPre: "Your notes ",
      notesPost: (mark) => " seen so far" + (mark ? " · last mark " + mark : ""),
      notesBasis: "From the notes you moved through and your marks · no AI",
      nowOn: (n) => " · now on " + n,
      memoAt: (t) => "Your note " + t,
      lastMemoPre: "Last note: ",
      memoBasis: (t, k) => "From your note at " + t + " · " + k + " cue cards done",
      doneCards: (k) => k + " cue cards done",
      doneBasisMark: (t) => "From the cards done · last mark " + t,
      doneBasis: "From the cards done · no notes",
      restLabel: "Accommodation · break reminder",
      restPre: "Short break · ",
      restKw: "1 min",
      restPost: " · three breaths, a sip of water",
      restBasis: "Not about the solution · once every 20 min",
      calmLabel: "Steady",
      calmKw: "Take a breath",
      calmPost: " · it's fine to ask them to repeat",
      calmBasis: "A steadying line · no AI",
      offLabel: "Practice · hints off",
      offKw: "Hints are off",
      ladderLabel: (n, of, name) => "Practice " + n + "/" + of + " · " + name,
      ladderBasisCode: "Practice problems only · can't be turned on in real",
      ladderBasisAi: "Made by AI (Claude) · it can be wrong · can't be turned on in real",
      noModel: "This server has no AI hints set up",
      errorField: "Paste an error",
      errorPh: "e.g. IndexError: list index out of range",
      errorAsk: "Say it in plain words",
      ladderBasisIv: "Made from your story card · can't be turned on in real",
      writeStoryFirst: "Write a story card first",
      hintFail: "Couldn't load the hint",
      nowN: (n, s) => "Now " + n + " · " + s,
      noCardsMemo: "No cue cards · notes only",
      ivRealAccom: "My notes · AI and listening off",
      ivReal: "My notes only · AI and listening off",
      codeRealReqs: (k, n) => "Requirements " + k + "/" + n + " · no hints",
      codeRealNotes: "My notes · no hints",
      timerOnly: "Hints off · time only",
      storyN: (i, n, s) => "My story " + i + "/" + n + " · " + s,
      noStories: "No story cards",
      stepN: (r) => " · step " + r + "/5",
      island: "Hint island",
      stuck: "Stuck",
      endChat: "End · wrap up",
      endOther: "End · look back",
      endQ: "End the meeting?",
      endYes: "End",
      endNo: "Keep going",
      endConfirm: "Confirm ending the meeting",
      finished: "Finished",
      endPhone: "End",
      mark: "★ Mark now",
      markAria: "Leave a mark at this time",
      widgets: "Widgets",
      widgetsOpen: "Open widgets (⌥⇧G)",
      widgetsClose: "Close widgets (Alt+Shift+G)",
      widgetBar: "Widget bar",
      keysLine: "Space Stuck · ⌥⇧G widgets · shows as it is if you share your screen.",
      memo: "Notes",
      wCards: "Cue cards",
      wConsent: "Consent",
      wMyNotes: "My notes",
      wReqs: "Problem · requirements",
      wReqsOnly: "Requirements",
      wStories: "My story cards",
      wSteps: "Problem · hint steps",
      callStart: "Call started",
      callStartSub: "Press when the call begins. The clock starts again from 0.",
      callReset: "Reset clock",
      clockSet: "Clock started from 0.",
      clockFail: "Couldn't set the clock. Press again.",
      cardList: "Card list",
      promise: "Promise",
      moveFail: "Couldn't move.",
      doneSr: "done",
      pinned: "Pinned. It stays when the widgets close.",
      unpinned: "Unpinned.",
      pinAria: (t) => "Pin " + t,
      closeAria: (t) => "Close " + t,
      ivRealSubAccom: "Accommodation · a break reminder every 20 min. Only your own notes. No AI, not listening.",
      ivRealSub: "Only your own notes. No AI, not listening, visible in a screen share.",
      noCards: "No cards prepared.",
      addNote: "Add a note",
      noNotesNudge: "No notes prepared ·",
      addNotePh: "e.g. Payment outage, fixed in 3 days",
      addNoteAria: "One note line",
      save: "Save",
      cancel: "Cancel",
      noteAdded: "Note added.",
      noteAddFail: "Couldn't add the note.",
      readAid: "Reading aid · larger text, wider lines",
      readAidSub: "Accommodation only · problem text, requirement lines, your notes · no solutions",
      readAidOn: "Larger text and wider lines on.",
      readAidOff: "Reading aid off.",
      reqs: "Requirements",
      reqAria: (n, r) => "Requirement " + n + ": " + r,
      reqNext: "Check the next line",
      reqChecked: (n) => "Checked requirement " + n + ".",
      reqFail: "Couldn't check it.",
      reqsPaste: "Paste requirement lines · one per line",
      reqsSaved: "Requirement lines saved.",
      hintSteps: "Hint steps",
      rungOpened: "Opened",
      rungAnswer: "Saw the answer code",
      rungNotYet: "Not opened yet",
      rungOff: "Off",
      rungNext: "Open the next step",
      oneStep: "Opens one step at a time.",
      realCodeSub: "Only splits the problem into lines. No solutions. A break reminder every 20 min.",
      myNotes: "My notes",
      consentTitle: "○ Not listening to the other person",
      consentSub: "No audio is used. Only your own cards and notes. Nothing is sent anywhere.",
      consentM3: "Ask for consent · M3",
      markTime: "Mark now · time only",
      memoPh: "Anything to add (optional)",
      memoField: "Add a line",
      noteDel: (t) => "Delete the note at " + t,
      noMemos: "No notes yet.",
      markLine: (n) => n + " min · ★ mark",
      bareMarks: (n) => (n > 1 ? n + " lines are" : "One line is") + " only a ★ mark. Type what it was, or delete it.",
      bareDel: (n) => (n > 1 ? "Delete all " + n : "Delete it"),
      justMarked: "Just marked.",
      marked: (t) => "Marked at " + t + ".",
      lblMissed: "Missed question",
      lblFollow: "Follow up",
      markFail: "Couldn't mark.",
      markOnly: "Mark now works without words too.",
      memoSaved: (t) => "Note saved · " + t,
      memoFail: "Couldn't save the note.",
      deleted: "Deleted.",
      deleteFail: "Couldn't delete.",
      endFail: "Couldn't end. Press again.",
      breakToast: "20 minutes in. Take a short break.",
      saving: "Saving…",
      saved: "Saved",
      notSaved: "Not saved",
      wrapSaveFail: "Couldn't save. Your edits are still on screen.",
      savedToList: "Saved · nothing was sent.",
      wrapChat: (t) => "Follow-up · " + t,
      lookBack: (mode, what) => mode + " look back · " + what,
      wrapClose: "Close · save and go to the list",
      steps: ["1 Summary", "2 To-dos", "3 Draft"],
      stepsAria: "Steps",
      sumQ: "Is the summary right?",
      sumEmpty: "No notes, so it's empty. Add a line or leave it.",
      sumAria: (n) => "Summary " + n,
      sumDel: (n) => "Delete summary " + n,
      saveToList: "Save · to the list",
      looksRight: "Looks right",
      todos: "To-dos",
      todoCap: "Up to 3 to-dos: fewer get done more often.",
      noTodos: "No to-dos found. Add one?",
      todoOn: (n) => "Include to-do " + n,
      todoPh: "To-do",
      duePh: "When · open",
      todoAria: (n) => "To-do " + n,
      dueAria: (n) => "When for to-do " + n,
      todoDel: (n) => "Delete to-do " + n,
      addTodo: "+ Add a to-do",
      draftTo: (p) => (p ? "Draft to " + p : "Draft"),
      to: "To",
      toPh: "Email address (optional)",
      subject: "Subject",
      draft: "Draft",
      openMail: "Open in my mail app",
      mailNote: "Send goes out through himalaya on your server. Or copy it, or open your mail app, and send it yourself.",
      send: "Send",
      sendAria: "Confirm sending",
      sendQ: (to) => "Send this as it is to " + to + "? You confirm with your passkey.",
      sendYes: "Sign and send",
      sending: "Sending…",
      sentTo: (to, at) => "Sent to " + to + " at " + at + ".",
      sendUnsure: "The send did not finish, so it may have gone. Check your sent mail before sending again.",
      sendFail: (why) => "Not sent: " + why,
      copy: "Copy",
      copied: "Draft copied. You send it yourself.",
      copyFail: "Couldn't copy. The text is selected, so copy it yourself.",
      timeUsed: "Time",
      usedOfPlan: (a, b) => a + " min used (planned " + b + ")",
      hintsOpened: "Hints opened",
      rungsN: (n, of) => n + " of " + of + " steps",
      hints: "Hints",
      wasOff: "Off",
      answerCode: "Answer code",
      seen: "Seen",
      notSeen: "Not seen",
      reqsChecked: "Requirements checked",
      marksN: "★ marks",
      realWrapSub: "Nothing listened or wrote anything during the real session. Leave one line while you remember.",
      oneLine: "One line to remember",
      nextOne: "One thing to try next",
      promiseQ: "What did you promise?",
      promisePh: "e.g. Send my resume (leave empty if nothing)",
      promiseSub: "It goes to your to-dos.",
      againPick: "One story to practice again",
      again: (t) => "Practice again: " + t,
      longest: "Longest on",
      stageTook: (stage, n) => ({ Read: "Reading", Example: "The example", Plan: "Picking a method", Code: "Writing code", Test: "Testing" }[stage]) + " · " + n + " min",
      STAGE_NEXT: { Read: "Read it aloud, a sentence at a time", Example: "Work one small example by hand", Plan: "Pick a method within 3 minutes", Code: "Write the steps before the code", Test: "Run it earlier" },
      nextOnePh: "e.g. Solve it again tomorrow without hints",
      retryNoHints: "Solve it again tomorrow without hints",
      nothingSentChat: "Nothing is sent until you press Send and confirm it with your passkey.",
      nothingSent: "Nothing is sent. This record is yours alone.",
      resume: "Resume",
      resumeSub: "You can resume within 30 min of ending. Hints and accommodation need turning on again.",
      resumed: "Resumed.",
      resumeFail: "Couldn't resume. It may be more than 30 min since it ended.",
      listTitle: "Meetings",
      newPrep: "New prep",
      listSub: "Nothing listens, and nothing is sent unless you confirm it. Only your own cards and notes.",
      phoneSwitch: "Phone remote layout",
      phoneSwitchSub: "A big Stuck button at the bottom. On a phone it is on by itself.",
      loadingList: "Loading…",
      noMeetings: "No meetings yet. Press New prep to start.",
      emptyPrep: "Empty prep",
      clearEmpty: (n) => "Clear empty preps · " + n,
      clearedEmpty: (n) => "Cleared " + n + (n === 1 ? " empty prep." : " empty preps."),
      clearEmptyFail: "Couldn't clear every empty prep.",
      listFail: "Couldn't load the meetings.",
      openFail: "Couldn't open that meeting.",
      liveNow: (t) => "Live meeting · " + t,
      liveOpen: "Open",
      liveAria: (t) => "Open the live meeting " + t,
      resetQ: "Reset the call clock?",
      resetYes: "Reset",
      resetNo: "Keep",
      resetAria: "Confirm resetting the call clock",
      pickThey: "They asked · pick one",
      pickMyQ: "My questions · pick one",
      pickBasis: "The one you pick becomes the current card",
      noProblemHints: "Pick a practice problem, or paste your own problem's lines, to use hints",
      realWrapSubIv: "A real interview: only your own notes were on screen, and nothing listened. Leave one line while you remember.",
      realWrapSubCode: "A real test: hints were off, and nothing listened. Leave one line while you remember.",
      nextOnePhIv: "e.g. Start each story with the result",
      nextOnePhIvReal: "e.g. Tell the outage story in half the time",
      nextOnePhCodeReal: "e.g. Read the constraints before writing code",
      del: "Delete this meeting",
      delAria: "Confirm delete",
      delQ: "Deletes the cards, notes and wrap-up right away. This can't be undone.",
      delYes: "Delete",
      delDone: "Meeting deleted.",
    },
  };

  // The open meeting's language for its screen: the meeting read, else the prep draft. "ko" is
  // Korean, "en" and "mix" English; no meeting open (the list) is English, as the app is.
  function mlang() {
    const l = meet.m ? meet.m.lang : meet.d ? meet.d.lang : null;
    return l === "ko" ? "ko" : "en";
  }

  function tx(key, ...args) {
    const table = MT[mlang()];
    const v = key in table ? table[key] : MT.ko[key];
    return typeof v === "function" ? v(...args) : v;
  }

  const kindName = (kind) => tx("KIND")[kind];

  const meet = {
    list: null,
    m: null, // the open Meeting, as the daemon last returned it
    problems: {}, // the built-in problems by language ("ko", "en"), once read
    problemsLoading: {},
    d: null, // the prep draft
    step: 0,
    hint: null, // {src, label, pre, kw, post, code, basis, lines, empty}
    basis: false,
    faded: false,
    chip: "next",
    seen: new Set(), // what 막혔어 has shown this call (press), for the calm line
    rung: 0, // the ladder rung on screen for this card or problem
    rungCard: -1, // interview: the card `rung` belongs to; another card starts at its first rung
    confirmReset: false, // "통화 시계를 다시 맞출까요?" asked
    overlay: false,
    open: { list: true, memo: true, consent: false },
    pinned: { list: false, memo: false, consent: false },
    pinFor: null, // pins belong to one meeting
    want: null, // a meeting id from the address (#meeting/12), opened once connected
    lastMark: 0,
    adding: false, // the one-line card input of an interview with no cards
    addText: "",
    nameHint: false,
    memoText: "",
    reqsText: null, // the live requirement-lines editor, while it is being typed in
    readAid: false,
    phone: matchMedia("(pointer: coarse)").matches,
    breaks: 0,
    home: false, // the address asked for the Meetings screen: opened once connected
    confirmDel: false,
    confirmSend: false, // the follow-up: "send this?" asked
    sending: null, // the meeting whose follow-up is being signed and sent
    confirmEnd: null, // the data-k of the end button asking "회의를 끝낼까요?"
    live: null, // a live meeting's list row, for the banner on every screen
    saved: "",
    prepSaved: "", // the time the prep was last saved, shown as "저장됨 · 17:03"
    fadeT: null,
    toastT: null,
    saveT: null,
    times: [],
  };

  // ---- meeting: small helpers ----

  const now = () => Math.floor(Date.now() / 1000);
  // A unix time as a datetime-local input takes it, in this device's zone.
  function localTime(unix) {
    if (!unix) return "";
    const t = new Date(unix * 1000);
    const two = (n) => String(n).padStart(2, "0");
    return t.getFullYear() + "-" + two(t.getMonth() + 1) + "-" + two(t.getDate()) + "T" + two(t.getHours()) + ":" + two(t.getMinutes());
  }

  const hhmm = (unix) => new Date(unix * 1000).toTimeString().slice(0, 5);

  // "12월 11일 (금) 오후 5:03" or "Fri, Dec 11, 5:03 PM"; `noTime` leaves the time out.
  function kdate(unix, noTime) {
    const t = new Date(unix * 1000);
    if (mlang() === "en") {
      const day = t.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
      return noTime ? day : day + ", " + t.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    }
    const day = (t.getMonth() + 1) + "월 " + t.getDate() + "일 (" + "일월화수목금토"[t.getDay()] + ")";
    if (noTime) return day;
    const h = t.getHours();
    return day + " " + (h < 12 ? "오전 " : "오후 ") + (h % 12 || 12) + ":" + String(t.getMinutes()).padStart(2, "0");
  }

  // 와 after a vowel, 과 after a final consonant (받침); 와 for anything not Hangul.
  function wa(word) {
    const c = String(word || "").trim().slice(-1).charCodeAt(0) - 0xac00;
    return c >= 0 && c < 11172 && c % 28 !== 0 ? "과" : "와";
  }

  // A long label wraps only at its " · ": each part keeps to one line.
  function parts(text) {
    const out = [];
    String(text).split(" · ").forEach((part, i) => {
      if (i) out.push(document.createTextNode(" · "));
      out.push(el("span", "mz-nowrap", part));
    });
    return out;
  }

  // The open meeting lives in the address (#meeting/12), so a reload comes back to it.
  function syncHash() {
    const root = $("meeting");
    const want = meet.m && meet.m.id && root && !root.hidden ? "#meeting/" + meet.m.id : "";
    if (meet.want && !want) return; // still opening the one the address named
    if (location.hash !== want) history.replaceState(null, "", want || location.pathname + location.search);
  }

  function flags(m) {
    const chat = m.kind === "chat";
    const iv = m.kind === "interview";
    const code = m.kind === "coding";
    const real = !chat && m.play === "real";
    const practice = !chat && !real;
    return {
      chat, iv, code, real, practice,
      ladder: practice && m.assist,
      accom: real && m.accom,
      timerOnly: code && real && !m.accom, // rule 5: timer only, 막혔어 hidden
    };
  }

  // The clock counts from "통화 시작" once pressed, else from the start button.
  const clockFrom = (m) => (m.call_at !== null && m.call_at !== undefined ? m.call_at : m.started);

  function elapsed(m) {
    const from = clockFrom(m);
    if (!from) return 0;
    return Math.max(0, (m.ended || now()) - from);
  }

  const overPlan = (m) => elapsed(m) >= (m.minutes || 0) * 60;

  // The timer's words and tone: plain, then "5분 남음" in colour, then "+N분" past the end.
  function timeState(m) {
    const spent = elapsed(m);
    const left = (m.minutes || 0) * 60 - spent;
    if (left <= 0) {
      const over = Math.floor(-left / 60);
      return { text: over ? tx("minOver", over) : tx("timeUp"), cls: "over" };
    }
    if (left <= SOON_SECS) return { text: tx("minLeft", Math.ceil(left / 60)), cls: "soon" };
    if (m.kind === "coding") return { text: tx("minLeftPlain", Math.ceil(left / 60)), cls: "" };
    return { text: tx("minOf", Math.floor(spent / 60), m.minutes || 0), cls: "" };
  }

  // The requirement lines: the built-in problem's, else the ones the user pasted.
  function reqList(m) {
    if (m.problem && m.problem.reqs) return m.problem.reqs;
    return m.reqs_custom || [];
  }

  function reqCount(m) {
    if (m.problem && typeof m.problem.n_reqs === "number") return m.problem.n_reqs;
    return (m.reqs_custom || []).length;
  }

  // Pasted text as requirement lines: one per non-empty line, at most 12 of 200 characters.
  const reqLines = (text) => String(text || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    .slice(0, MAX_REQS).map((s) => s.slice(0, 200));

  // A built-in practice problem; without one the daemon's `problem` is {id: null, n_reqs, reqs}.
  const builtIn = (m) => !!(m.problem && m.problem.id);
  // Coding with neither a built-in problem nor the lines of one's own has no ladder: there is
  // nothing to make a hint from, and no switch is offered.
  const noLadder = (m) => m.kind === "coding" && !builtIn(m) && !(m.reqs_custom || []).length;

  // A card's section: a promise (todo), a question they may ask, my question, or the main list.
  const catOf = (c) => (c.todo ? "promise" : c.tag || "main");

  function catTitle(kind, cat) {
    if (cat === "main" && kind === "interview") return tx("catIv").main;
    if (cat === "main" && kind === "coding") return tx("catCode").main;
    return tx("cat")[cat];
  }

  function svg(shapes) {
    const NS = "http://www.w3.org/2000/svg";
    const root = document.createElementNS(NS, "svg");
    for (const [k, v] of [["viewBox", "0 0 24 24"], ["width", "18"], ["height", "18"], ["fill", "none"],
      ["stroke", "currentColor"], ["stroke-width", "2"], ["stroke-linecap", "round"],
      ["stroke-linejoin", "round"], ["aria-hidden", "true"], ["focusable", "false"]]) root.setAttribute(k, v);
    for (const [tag, attrs] of shapes) {
      const shape = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
      root.append(shape);
    }
    return root;
  }
  const ICON = {
    close: [["path", { d: "M6 6l12 12M18 6L6 18" }]],
    pin: [["path", { d: "M12 16v6" }], ["path", { d: "M8 3h8l-1.5 6L18 13H6l3.5-4z" }]],
    grid: [["rect", { x: 4, y: 4, width: 7, height: 7, rx: 2 }], ["rect", { x: 13, y: 4, width: 7, height: 7, rx: 2 }],
      ["rect", { x: 4, y: 13, width: 7, height: 7, rx: 2 }], ["rect", { x: 13, y: 13, width: 7, height: 7, rx: 2 }]],
    back: [["path", { d: "M15 6l-6 6 6 6" }]],
    trash: [["path", { d: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" }]],
    clock: [["circle", { cx: 12, cy: 12, r: 8 }], ["path", { d: "M12 8v4l3 2" }]],
    check: [["path", { d: "M5 12l5 5 9-10" }]],
    stop: [["rect", { x: 6, y: 6, width: 12, height: 12, rx: 2 }]],
  };

  // A button: `k` keeps keyboard focus on it across a redraw.
  function mbtn(label, cls, onClick, opts) {
    const o = opts || {};
    const b = el("button", cls || "");
    b.type = "button";
    if (o.icon) b.append(svg(ICON[o.icon]));
    if (label) b.append(document.createTextNode(clean(String(label))));
    if (o.aria) b.setAttribute("aria-label", o.aria);
    if (o.pressed !== undefined) b.setAttribute("aria-pressed", String(!!o.pressed));
    if (o.keys) b.setAttribute("aria-keyshortcuts", o.keys);
    if (o.disabled) b.disabled = true;
    if (o.k) b.dataset.k = o.k;
    b.addEventListener("click", onClick);
    return b;
  }

  function mswitch(label, on, cls, onClick, k, sub) {
    const b = el("button", "mz-switch " + (cls || ""));
    b.type = "button";
    b.setAttribute("role", "switch");
    b.setAttribute("aria-checked", String(!!on));
    b.dataset.k = k;
    const track = el("span", "mz-track");
    track.setAttribute("aria-hidden", "true");
    track.append(el("span", "mz-knob"));
    if (sub) {
      const words = el("span", "mz-col");
      words.append(el("span", "mz-card-title", label), el("span", "mz-sub", sub));
      b.append(words, track);
    } else {
      b.append(track, document.createTextNode(label));
    }
    b.addEventListener("click", onClick);
    return b;
  }

  function input(type, value, placeholder, onInput, opts) {
    const o = opts || {};
    const node = el(type === "textarea" ? "textarea" : "input");
    if (type !== "textarea") node.type = type;
    node.value = value === null || value === undefined ? "" : String(value);
    if (placeholder) node.placeholder = placeholder;
    if (o.max) node.maxLength = o.max;
    if (o.rows) node.rows = o.rows;
    if (o.k) node.dataset.k = o.k;
    if (o.aria) node.setAttribute("aria-label", o.aria);
    node.autocomplete = "off";
    node.addEventListener("input", () => onInput(node.value));
    return node;
  }

  function field(label, control) {
    const wrap = el("label", "mz-field");
    wrap.append(el("span", "", label), control);
    return wrap;
  }

  // A short line at the bottom; `undo` adds 되돌리기, `extra` more [label, onClick] buttons.
  function toast(text, undo, extra) {
    const box = $("mz-toast");
    clearTimeout(meet.toastT);
    box.setAttribute("lang", mlang());
    box.replaceChildren(el("span", "", text));
    for (const [label, act] of extra || []) box.append(mbtn(label, "", () => { box.replaceChildren(); act(); }));
    if (undo) box.append(mbtn(tx("undo"), "", () => { box.replaceChildren(); undo(); }));
    meet.toastT = setTimeout(() => box.replaceChildren(), undo || extra ? 6000 : 2800);
    placeToast();
  }

  // The toast sits above the phone's dock, or wherever it covers no button, the clock and its
  // "Call started", or the hint's words: at the bottom, else the top, else the first gap between.
  const KEEP_CLEAR = ".mz-primary, .mz-destroy, .mz-danger, .mz-foot button, .mz-quick button, .mz-pdock button, .mz-clockrow, .mz-bar, .mz-line, .mz-hintlines";
  function placeToast() {
    const box = $("mz-toast");
    if (!box || !box.childNodes.length) return;
    box.style.top = "";
    box.style.bottom = "";
    const root = $("meeting");
    if (!root || root.hidden) return;
    const dock = root.querySelector(".mz-pdock");
    if (dock) box.style.bottom = Math.max(24, window.innerHeight - dock.getBoundingClientRect().top + 8) + "px";
    const keep = Array.from(root.querySelectorAll(KEEP_CLEAR)).map((b) => b.getBoundingClientRect()).filter((q) => q.width > 0);
    const r = box.getBoundingClientRect();
    const h = r.height;
    const covers = (top) => keep.some((q) => q.bottom > top && q.top < top + h && q.right > r.left && q.left < r.right);
    if (!covers(r.top)) return;
    const tops = [12];
    for (let y = 12; y + h <= window.innerHeight - 12; y += 8) tops.push(y);
    const top = tops.find((y) => !covers(y));
    box.style.bottom = "auto";
    box.style.top = (top === undefined ? 12 : top) + "px";
  }

  // The daemon's reasons are short English; the screen says its own words.
  function failed(error, text) {
    const offline = !state.ws || state.ws.readyState !== WebSocket.OPEN;
    toast(offline ? tx("offline") : text || tx("tryAgain"));
    return error;
  }

  // ---- meeting: drawing ----

  function mrender() {
    const root = $("meeting");
    if (!root || root.hidden) return;
    const active = document.activeElement;
    const key = active && active.dataset ? active.dataset.k : null;
    meet.times = [];
    root.setAttribute("lang", mlang());
    const box = el("div", "mz-root" + (meet.phone && meet.m && meet.m.phase === "live" ? " phone" : ""));
    const m = meet.m;
    const aid = !!(m && m.phase === "live" && meet.readAid && flags(m).accom);
    if (aid) box.classList.add("aid");
    syncHash();
    if (!m) drawList(box);
    else if (m.phase === "prep") drawPrep(box, m);
    else if (m.phase === "live") drawLive(box, m);
    else drawWrap(box, m);
    const nodes = [box];
    if (m && m.phase === "live" && meet.overlay) {
      // The widgets are a dialog: the screen behind is out of reach, and out of the a11y tree.
      box.inert = true;
      const layer = drawOverlay(m);
      if (aid) layer.classList.add("aid");
      nodes.push(layer);
    }
    root.replaceChildren(...nodes);
    if (key) {
      const again = root.querySelector('[data-k="' + key + '"]');
      if (again) again.focus();
    }
    liveBar();
    placeToast();
  }

  // The banner on every screen while a meeting is live and not the one open (N1).
  function liveBar() {
    const bar = $("mz-live");
    if (!bar) return;
    const it = meet.live;
    const open = it && meet.m && meet.m.id === it.id && !$("meeting").hidden;
    if (!it || open) {
      bar.hidden = true;
      bar.replaceChildren();
      return;
    }
    // The app's chrome is English: the banner is too; the meeting's own title stays as typed.
    const name = it.title || MT.en.KIND[it.kind];
    const b = el("button", "");
    b.type = "button";
    b.append(el("span", "mz-live-dot"), el("span", "mz-live-text", MT.en.liveNow(name)), el("span", "mz-live-open", MT.en.liveOpen));
    b.setAttribute("aria-label", MT.en.liveAria(name));
    b.addEventListener("click", () => {
      meet.m = null;
      meet.d = null;
      showScreen("meeting");
      openMeeting(it.id);
    });
    bar.replaceChildren(b);
    bar.hidden = false;
  }

  // Keeps the banner's meeting in step with a meeting read or entered here.
  function trackLive(m) {
    if (m.phase === "live") meet.live = { id: m.id, title: m.title, kind: m.kind, phase: m.phase };
    else if (meet.live && meet.live.id === m.id) meet.live = null;
  }

  // The newest live meeting in a list, if any.
  function noteLive(list) {
    meet.live = (list || []).find((it) => it.phase === "live") || null;
    liveBar();
  }

  async function checkLive() {
    try {
      noteLive((await rpc("zephyr.meeting_list", {})).meetings);
    } catch (_) {
      // the banner waits for the next connect
    }
  }

  // Rules 3 and 6: shown whatever else is on screen, until switched off.
  function labels(m) {
    const row = el("div", "mz-labels");
    const pill = (cls, text) => {
      const p = el("span", "mz-pill " + cls);
      p.append(...parts(text));
      return p;
    };
    if (m.assist) row.append(pill("assist", tx("labelAssist")));
    if (m.accom) row.append(pill("accom", tx("labelAccom")));
    // Chat says "내 메모만" on its badge; here a neutral note that nothing listens, never a
    // colour that reads against "답·힌트 켜짐" or "편의 지원 모드".
    if (m.kind !== "chat") row.append(pill("off", tx("listenOff")));
    return row;
  }

  // ---- meeting: the list (English, like the rest of the app) ----

  async function loadMeeting() {
    if (meet.m) {
      try {
        meet.m = await rpc("zephyr.meeting_get", { id: meet.m.id });
        trackLive(meet.m);
      } catch (error) {
        if (error && error.code === -32000) meet.m = null;
      }
      if (meet.m && meet.m.phase === "prep" && !meet.d) startDraft(meet.m);
      // A ladder hint stays only if the meeting read again still has assist on, an accommodation
      // one only if it still has accom on.
      const live = meet.m && meet.m.phase === "live";
      if (meet.hint && meet.hint.src === "ladder" && !(live && meet.m.assist)) closeHint();
      if (meet.hint && meet.hint.src === "accom" && !(live && meet.m.accom)) closeHint();
      if (!(live && meet.m.accom)) meet.readAid = false;
      mrender();
      if (meet.m) return;
    }
    mrender();
    const draft = meet.d;
    try {
      meet.list = (await rpc("zephyr.meeting_list", {})).meetings || [];
      noteLive(meet.list);
    } catch (error) {
      failed(error, tx("listFail"));
      meet.list = meet.list || [];
    }
    // A new prep started meanwhile has no row yet, so mrender would draw the list over it.
    if (meet.d === draft) mrender();
  }

  function drawList(box) {
    const head = el("div", "mz-row");
    head.append(el("h2", "mz-grow", tx("listTitle")), mbtn(tx("newPrep"), "mz-primary", newMeeting, { k: "new" }));
    box.append(head);
    box.append(el("p", "mz-sub", tx("listSub")));
    box.append(mswitch(tx("phoneSwitch"), meet.phone, "wide", () => {
      meet.phone = !meet.phone;
      mrender();
    }, "phone", tx("phoneSwitchSub")));
    if (meet.list === null) {
      box.append(el("p", "mz-sub", tx("loadingList")));
      return;
    }
    if (!meet.list.length) {
      box.append(el("p", "mz-sub", tx("noMeetings")));
      return;
    }
    const rows = el("ul", "mz-rows");
    const empty = meet.list.filter(emptyPrep);
    for (const it of meet.list.filter((x) => !emptyPrep(x)).concat(empty)) {
      const li = el("li");
      const b = mbtn("", "mz-rowbtn", () => openMeeting(it.id), { k: "m" + it.id });
      // The row's own title stays as typed; everything around it is the list's English.
      b.append(el("span", "mz-card-title mz-grow", it.title || tx("KIND")[it.kind]));
      const play = it.play ? " · " + tx(it.play) : "";
      const phase = emptyPrep(it) ? tx("emptyPrep") : tx("PHASE")[it.phase];
      b.append(el("span", "mz-sub", tx("KIND")[it.kind] + play + " · " + phase + " · " + kdate(it.started || it.created)));
      li.append(b);
      rows.append(li);
    }
    box.append(rows);
    if (empty.length) {
      box.append(mbtn(tx("clearEmpty", empty.length), "mz-quiet mz-danger", () => clearEmpty(empty), { icon: "trash", k: "clear-empty" }));
    }
  }

  // A prep with no cards, untouched for a day: left behind, not being prepared.
  const emptyPrep = (it) => it.phase === "prep" && !it.n_cards && now() - it.created > 86400;

  async function clearEmpty(list) {
    let n = 0;
    for (const it of list) {
      try {
        await rpc("zephyr.meeting_delete", { id: it.id });
        n += 1;
      } catch (error) {
        if (error && error.code === -32000) n += 1; // already gone
        else {
          failed(error, tx("clearEmptyFail"));
          break;
        }
      }
    }
    if (n) toast(tx("clearedEmpty", n));
    loadMeeting();
  }

  async function openMeeting(id) {
    try {
      const m = await rpc("zephyr.meeting_get", { id });
      enter(m);
    } catch (error) {
      failed(error, tx("openFail"));
    }
  }

  // Shows a meeting fresh: no hint, chips and ladder for its mode.
  function enter(m) {
    meet.m = m;
    trackLive(m);
    meet.hint = null;
    meet.basis = false;
    meet.faded = false;
    meet.overlay = false;
    meet.confirmDel = false;
    meet.confirmSend = false;
    meet.confirmEnd = null;
    meet.saved = "";
    meet.readAid = false;
    meet.reqsText = null;
    meet.errorText = "";
    meet.rung = m.kind === "coding" ? m.rungs || 0 : 0;
    meet.rungCard = m.kind === "coding" ? -1 : curOf(m);
    meet.confirmReset = false;
    meet.chip = defaultChip(m);
    meet.seen = new Set(); // what 막혔어 has shown this call, for the calm line
    meet.breaks = Math.floor(elapsed(m) / BREAK_SECS);
    meet.d = null;
    meet.step = 1;
    meet.adding = false;
    meet.addText = "";
    if (meet.pinFor !== m.id) {
      meet.pinFor = m.id;
      meet.pinned = { list: false, memo: false, consent: false };
    }
    if (m.phase === "prep") startDraft(m);
    mrender();
  }

  function toList() {
    meet.m = null;
    meet.d = null;
    meet.overlay = false;
    loadMeeting();
  }

  function newMeeting() {
    meet.m = null;
    // All sessions so far are in English: the language starts there, asked on the first screen.
    meet.d = { id: null, kind: null, play: null, title: "", person: "", purpose: "", lang: "en", minutes: 30, planAt: 0, cards: [], problem_id: null, hadProblem: false, reqsText: "", reqsEdited: false, created: now() };
    meet.step = 0;
    meet.nameHint = false;
    meet.confirmDel = false;
    meet.confirmSend = false;
    meet.prepSaved = "";
    drawPrepAlone();
    focusStep();
  }

  // ---- meeting: prep, one question a screen ----

  function startDraft(m) {
    const d = {
      id: m.id, kind: m.kind, play: m.play, title: "", person: m.person || "", purpose: m.purpose || "",
      lang: m.lang || "en", minutes: m.minutes || 30, planAt: m.plan_at || 0,
      cards: (m.cards || []).map(draftCard),
      problem_id: builtIn(m) ? m.problem.id : null, hadProblem: builtIn(m),
      // The lines go back to the daemon only once edited here (a reopened prep keeps them).
      reqsText: (m.reqs_custom || []).join("\n"), reqsEdited: false, created: m.created || now(),
    };
    meet.d = d;
    // `title` holds only what the user typed; a title made for them stays made.
    if (m.title && m.title !== autoTitle(d)) d.title = m.title;
    meet.nameHint = false;
    meet.step = Math.min(meet.step || 1, prepSteps(meet.d.kind).length - 1);
  }

  function prepSteps(kind) {
    if (kind === "chat") return ["kind", "who", "time", "cards", "start"];
    if (kind === "interview") return ["kind", "who", "time", "cards", "mode"];
    if (kind === "coding") return ["kind", "problem", "time", "cards", "mode"];
    return ["kind"];
  }

  const draftCard = (c) => ({ id: c.id, text: c.text, who: c.who || "me", kw: c.kw || "", todo: !!c.todo, tag: c.tag || null });

  // The title made when none is typed: "<person> <kind>", or the kind and the day; when another
  // meeting already has it, with the day and time. A typed title is never added to.
  function autoTitle(d) {
    const word = tx("TITLE_WORD")[d.kind] || (mlang() === "en" ? "Meeting" : "회의");
    const made = d.created || now();
    const taken = (t) => (meet.list || []).some((it) => it.id !== d.id && it.title === t);
    let title = null;
    if (d.kind === "coding") {
      const p = (problemsFor(d) || []).find((x) => x.id === d.problem_id);
      if (p) title = p.title + " · " + word;
    }
    const person = (d.person || "").trim();
    if (!title && person) title = person + " " + word;
    if (title) return taken(title) ? title + " · " + kdate(made) : title;
    const day = word + " " + kdate(made, true);
    return taken(day) ? word + " " + kdate(made) : day;
  }

  // The built-in problems in the draft's language, once read.
  const problemLang = (d) => (d && d.lang === "ko" ? "ko" : "en");
  const problemsFor = (d) => meet.problems[problemLang(d)] || null;

  const titleOf = (d) => d.title.trim() || autoTitle(d);

  // Before the meeting has a row, the prep draws without one.
  function drawPrepAlone() {
    const root = $("meeting");
    const active = document.activeElement;
    const key = active && active.dataset ? active.dataset.k : null;
    root.setAttribute("lang", mlang());
    const box = el("div", "mz-root");
    drawPrep(box, null);
    root.replaceChildren(box);
    if (key) {
      const again = root.querySelector('[data-k="' + key + '"]');
      if (again) again.focus();
    }
    liveBar();
  }

  // A new prep step starts at its first field (an empty card line on the cards step), or else
  // its question (N3).
  function focusStep() {
    const root = $("meeting");
    const blank = Array.from(root.querySelectorAll(".mz-sheet .mz-text-in")).find((n) => !n.value);
    const target = root.querySelector('.mz-sheet [data-k="person"]') || blank || root.querySelector(".mz-sheet .mz-q");
    if (target) target.focus();
  }

  function redrawPrep() {
    if (meet.m) mrender();
    else drawPrepAlone();
  }

  function drawPrep(box, m) {
    const d = meet.d;
    if (!d) return;
    const steps = prepSteps(d.kind);
    const at = steps[meet.step] || "kind";
    if (m) box.append(labels(m));
    const sheet = el("section", "mz-sheet");
    sheet.setAttribute("aria-label", tx("prep"));
    const head = el("div", "mz-row");
    head.append(el("h2", "mz-grow", tx("prepHead", meet.step + 1, steps.length, d.kind ? kindName(d.kind) : "")));
    head.append(mbtn("", "mz-icon", toList, { icon: "close", aria: tx("prepClose"), k: "prep-close" }));
    sheet.append(head);
    if (meet.prepSaved && d.id) {
      const note = el("p", "mz-saved", tx("savedAt", meet.prepSaved));
      note.setAttribute("role", "status");
      sheet.append(note);
    }
    const q = el("h3", "mz-q");
    q.tabIndex = -1;
    sheet.append(q);

    if (at === "kind") {
      // The language comes first: it is the language of everything after it.
      const langs = el("div", "mz-row");
      langs.setAttribute("role", "group");
      langs.setAttribute("aria-label", tx("langLabel"));
      for (const [id, label] of [["en", "English"], ["ko", "한국어"], ["mix", tx("mix")]]) {
        const b = mbtn(label, "mz-cap", () => { d.lang = id; redrawPrep(); }, { pressed: d.lang === id, k: "lang-" + id });
        if (id !== "mix") b.setAttribute("lang", id);
        langs.append(b);
      }
      sheet.append(el("p", "mz-sub", tx("langLabel")), langs);
      q.textContent = tx("qKind");
      sheet.append(q); // the question after the language row
      for (const kind of ["chat", "interview", "coding"]) {
        const b = mbtn("", "mz-card", () => pickKind(kind), { pressed: d.kind === kind, k: "kind-" + kind });
        b.append(el("span", "mz-card-title", kindName(kind)), el("span", "mz-sub", tx("KIND_SUB")[kind]));
        sheet.append(b);
      }
    } else if (at === "who") {
      const chat = d.kind === "chat";
      q.textContent = tx(chat ? "qWhoChat" : "qWhoIv");
      sheet.append(field(tx(chat ? "personChat" : "personIv"),
        input("text", d.person, tx(chat ? "personChatPh" : "personIvPh"), (v) => { d.person = v; dropNameHint(v); }, { max: 80, k: "person" })));
      sheet.append(field(tx(chat ? "purposeChat" : "purposeIv"),
        input("text", d.purpose, tx(chat ? "purposeChatPh" : "purposeIvPh"), (v) => { d.purpose = v; }, { max: 200, k: "purpose" })));
      if (meet.nameHint) {
        const note = el("p", "mz-hint-inline mz-namehint", tx("nameHint", autoTitle(d)));
        note.setAttribute("role", "alert");
        sheet.append(note);
      }
    } else if (at === "problem") {
      drawProblemStep(sheet, q, d);
    } else if (at === "time") {
      q.textContent = tx(d.kind === "coding" ? "qTimeCode" : "qTime");
      const mins = el("div", "mz-row");
      mins.setAttribute("role", "group");
      mins.setAttribute("aria-label", tx("lengthAria"));
      for (const n of [15, 30, 40, 45, 60, 90]) {
        mins.append(mbtn(tx("min", n), "mz-cap", () => { d.minutes = n; redrawPrep(); }, { pressed: d.minutes === n, k: "min-" + n }));
      }
      sheet.append(mins);
      const custom = input("number", d.minutes, "", (v) => { d.minutes = Math.max(5, Math.min(240, Number(v) || 30)); }, { k: "minutes", aria: tx("customMinAria") });
      custom.min = "5";
      custom.max = "240";
      sheet.append(field(tx("customMin"), custom));
      // When it begins, if known: the desktop HUD says so a little before.
      const when = input("datetime-local", localTime(d.planAt), "", (v) => { d.planAt = v ? Math.floor(new Date(v).getTime() / 1000) || 0 : 0; }, { k: "plan-at" });
      sheet.append(field(tx("planAt"), when));
    } else if (at === "cards") {
      drawCardsStep(sheet, q, d);
    } else if (at === "start") {
      q.textContent = tx("qStart");
      const facts = el("ul", "mz-facts");
      const said = d.cards.filter((c) => c.text.trim());
      const promises = said.filter((c) => c.todo).length;
      for (const [k, v] of [[tx("fWith"), d.person || tx("notSet")], [tx("fPurpose"), d.purpose || tx("notSet")],
        [tx("fLength"), tx("min", d.minutes)], [tx("fCards"), tx("nCards", said.length) + (promises ? tx("nPromises", promises) : "")]]) {
        const li = el("li");
        li.append(el("span", "mz-sub", k), el("span", "", v));
        facts.append(li);
      }
      sheet.append(facts);
      sheet.append(titleField(d));
      sheet.append(el("p", "mz-sub", tx("consent") + tx("startConsent")));
    } else if (at === "mode") {
      drawModeStep(sheet, q, d, m);
    }

    const foot = el("div", "mz-foot");
    foot.append(meet.step > 0
      ? mbtn(tx("back"), "", () => { meet.step -= 1; redrawPrep(); focusStep(); }, { icon: "back", k: "prev" })
      : mbtn(tx("list"), "", toList, { icon: "back", k: "prev" }));
    const last = meet.step === steps.length - 1 && at !== "kind";
    if (last) {
      const go = el("div", "mz-col mz-go");
      go.append(mbtn(tx("start"), "mz-primary", startMeeting, { k: "next" }), el("span", "mz-sub", tx("startHint")));
      foot.append(go);
    } else if (at !== "kind") {
      foot.append(mbtn(tx("next"), "mz-primary", () => nextStep(at), { k: "next" }));
    }
    sheet.append(foot);
    box.append(sheet);
    if (m) box.append(deleteRow());
  }

  // Coding: a built-in practice problem, or the real one, whose requirement lines may be pasted.
  function drawProblemStep(sheet, q, d) {
    q.textContent = tx("qProblem");
    const problems = problemsFor(d);
    if (!problems) {
      sheet.append(el("p", "mz-sub", tx("loadingProblems")));
      loadProblems(problemLang(d));
      return;
    }
    const group = el("div", "mz-rows");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", tx("problemsAria"));
    const own = mbtn("", "mz-card", () => { d.problem_id = null; redrawPrep(); }, { pressed: !d.problem_id, k: "prob-own" });
    own.append(el("span", "mz-card-title", tx("ownProblem")), el("span", "mz-sub", tx("ownProblemSub")));
    group.append(own);
    for (const p of problems) {
      const b = mbtn("", "mz-card", () => {
        d.problem_id = p.id;
        if (p.minutes) d.minutes = p.minutes;
        redrawPrep();
      }, { pressed: d.problem_id === p.id, k: "prob-" + p.id });
      b.append(el("span", "mz-card-title", p.title), el("span", "mz-sub", (p.level ? p.level + " · " : "") + tx("min", p.minutes)));
      group.append(b);
    }
    sheet.append(group);
    if (!d.problem_id) {
      sheet.append(field(tx("reqsField"), input("textarea", d.reqsText, tx("reqsPh"), (v) => { d.reqsText = v; d.reqsEdited = true; }, { rows: 5, max: MAX_REQS * 202, k: "reqs-text" })));
    }
  }

  // Empty means the made title, shown as the placeholder.
  function titleField(d) {
    return field(tx("titleField", autoTitle(d)), input("text", d.title, autoTitle(d), (v) => { d.title = v; dropNameHint(v); }, { max: 80, k: "title" }));
  }

  // The empty-name note goes as soon as a name or a title is typed.
  function dropNameHint(v) {
    if (!meet.nameHint || !v.trim()) return;
    meet.nameHint = false;
    const note = $("meeting").querySelector(".mz-namehint");
    if (note) note.remove();
  }

  // The sections a kind's prep offers: the main list, then the quick optional ones.
  function catsFor(kind) {
    if (kind === "chat") return ["main", "they_ask", "my_q", "close", "promise"];
    if (kind === "interview") return ["main", "they_ask", "my_q", "if_blank"];
    return ["main", "say", "check"];
  }

  const blankCard = (cat) => ({ text: "", who: "me", kw: "", todo: cat === "promise", tag: cat === "main" || cat === "promise" ? null : cat });

  function drawCardsStep(sheet, q, d) {
    const max = d.kind === "interview" ? 8 : 20;
    const person = d.person.trim();
    q.textContent = d.kind === "chat" ? tx("qCardsChat", person) : tx(d.kind === "interview" ? "qCardsIv" : "qCardsCode");
    sheet.append(el("p", "mz-sub", tx(d.kind === "interview" ? "cardsSubIv" : d.kind === "chat" ? "cardsSubChat" : "cardsSubCode")));
    sheet.append(el("p", "mz-sub", tx("aiNote") + " " + tx("pasteTip")));
    // The first line is open and waiting, not behind "+ 한 줄 추가".
    if (!d.cards.some((c) => catOf(c) === "main") && d.cards.length < max) d.cards.unshift(blankCard("main"));
    const cats = catsFor(d.kind);
    for (const cat of cats) {
      const sec = el("section", "mz-prepsec");
      const title = catTitle(d.kind, cat);
      sec.setAttribute("aria-label", title);
      if (cats.length > 1) {
        sec.append(el("h3", "", title));
        if (tx("catSub")[cat]) sec.append(el("p", "mz-sub", tx("catSub")[cat]));
      }
      const list = el("ol", "mz-rows");
      d.cards.forEach((card, i) => {
        if (catOf(card) !== cat) return;
        list.append(cardRow(d, card, i, cat, max));
      });
      sec.append(list);
      sec.append(mbtn(tx("addLine"), "", () => {
        // A new line goes after the last of its section, so the sections keep their order.
        let at = -1;
        d.cards.forEach((c, j) => { if (catOf(c) === cat) at = j; });
        d.cards.splice(at < 0 ? d.cards.length : at + 1, 0, blankCard(cat));
        redrawPrep();
        const again = $("meeting").querySelector('[data-k="card-' + (at < 0 ? d.cards.length - 1 : at + 1) + '"]');
        if (again) again.focus();
      }, { disabled: d.cards.length >= max, k: "cadd-" + cat }));
      sheet.append(sec);
    }
  }

  // A one-line field that wraps instead of cutting a long line off: a textarea with no line
  // breaks (Enter adds none, a typed or pasted one becomes a space) that grows with its text.
  function oneLine(node) {
    const fit = () => {
      node.style.height = "auto";
      if (node.scrollHeight) node.style.height = node.scrollHeight + "px";
    };
    node.classList.add("mz-oneline");
    node.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) event.preventDefault();
    });
    node.addEventListener("input", () => {
      if (/[\r\n]/.test(node.value)) {
        node.value = node.value.replace(/\s*[\r\n]+\s*/g, " ");
        node.dispatchEvent(new Event("input"));
        return;
      }
      fit();
    });
    requestAnimationFrame(fit);
    return node;
  }

  function cardRow(d, card, i, cat, max) {
    const li = el("li", "mz-cardrow");
    const tag = el("span", "mz-who" + (card.who === "ai" ? " ai" : ""), card.who === "ai" ? "[AI]" : tx("me"));
    const ph = tx("cardPh")[cat === "main" ? d.kind : cat];
    const text = oneLine(input("textarea", card.text, ph, (v) => { card.text = v; }, { rows: 1, max: 200, k: "card-" + i, aria: tx("cardAria", i + 1) }));
    text.classList.add("mz-text-in");
    // Several lines pasted at once become one card each, in this section, after this one.
    text.addEventListener("paste", (event) => {
      const got = (event.clipboardData && event.clipboardData.getData("text")) || "";
      const lines = got.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((s) => s.slice(0, 200));
      if (lines.length < 2) return;
      event.preventDefault();
      const at = d.cards.indexOf(card);
      const first = card.text.trim() ? [] : [lines.shift()];
      if (first.length) card.text = first[0];
      const room = Math.max(0, max - d.cards.length);
      const added = lines.slice(0, room).map((s) => Object.assign(blankCard(cat), { text: s }));
      d.cards.splice(at + 1, 0, ...added);
      if (lines.length > room) toast(tx("tooMany", max));
      redrawPrep();
      const again = $("meeting").querySelector('[data-k="card-' + (at + added.length) + '"]');
      if (again) again.focus();
    });
    li.append(tag, text);
    // AI never edits my lines: a [나] line is the user's own; an [AI] line may be changed by them.
    if (cat === "main" || cat === "they_ask") {
      const kw = oneLine(input("textarea", card.kw, tx("kwPh"), (v) => { card.kw = v; }, { rows: 1, max: 200, k: "kw-" + i, aria: tx("kwAria", i + 1) }));
      kw.classList.add("mz-kw-in");
      li.append(kw);
    }
    li.append(mbtn("", "mz-icon", () => { d.cards.splice(i, 1); redrawPrep(); }, { icon: "trash", aria: tx("cardDel", i + 1), k: "cdel-" + i }));
    return li;
  }

  function drawModeStep(sheet, q, d, m) {
    q.textContent = tx("qMode");
    const iv = d.kind === "interview";
    const group = el("div", "mz-rows");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", tx("modeAria"));
    for (const [id, label, sub] of [
      ["practice", tx("practice"), tx(iv ? "practiceSubIv" : "practiceSubCode")],
      ["real", tx("real"), tx(iv ? "realSubIv" : "realSubCode")],
    ]) {
      const b = mbtn("", "mz-card", () => setPlay(id), { pressed: (m ? m.play : d.play) === id, k: "play-" + id });
      b.append(el("span", "mz-card-title", label), el("span", "mz-sub", sub));
      group.append(b);
    }
    sheet.append(group);
    if (m && m.play === "practice" && noLadder(m)) {
      sheet.append(el("p", "mz-sub", tx("noProblemHints")));
    } else if (m && m.play === "practice") {
      sheet.append(mswitch(m.assist ? tx("labelAssist") : tx("assistOff"), m.assist, "wide", () => setAssist(!m.assist), "assist-prep",
        tx(m.assist ? "assistSubOn" : "assistSubOff")));
    } else if (m && m.play === "real") {
      sheet.append(mswitch(m.accom ? tx("labelAccom") : tx("accomOffLong"), m.accom, "wide accom", () => setAccom(!m.accom), "accom-prep",
        tx(iv ? "accomSubIv" : "accomSubCode")));
    }
    sheet.append(titleField(d));
  }

  // The problems in the meeting's language, read once per language.
  async function loadProblems(lang) {
    if (meet.problemsLoading[lang] || meet.problems[lang]) return;
    meet.problemsLoading[lang] = true;
    try {
      meet.problems[lang] = (await rpc("zephyr.meeting_problems", { lang })).problems || [];
    } catch (error) {
      failed(error, tx("problemsFail"));
    }
    meet.problemsLoading[lang] = false;
    if (meet.problems[lang] && meet.d) redrawPrep();
  }

  function pickKind(kind) {
    const d = meet.d;
    if (d.kind !== kind) {
      d.kind = kind;
      d.play = kind === "chat" ? null : d.play || "practice";
    }
    if (kind === "coding" && !problemsFor(d)) loadProblems(problemLang(d));
    nextStep("kind");
  }

  // Saves the draft (a new row the first time), then moves on.
  async function savePrep() {
    const d = meet.d;
    // Sections in their order, so the list on the live screen reads as the prep did.
    const said = d.cards.filter((c) => c.text.trim())
      .map((c, i) => [CAT_ORDER.indexOf(catOf(c)), i, c]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
    const params = {
      title: titleOf(d).slice(0, 80), kind: d.kind, person: d.person.trim(), purpose: d.purpose.trim(),
      lang: d.lang, minutes: d.minutes, plan_at: d.planAt || 0,
      cards: said.map((c) => {
        const card = { text: c.text.trim(), who: c.who || "me", todo: !!c.todo };
        if (c.tag) card.tag = c.tag;
        if (c.kw && c.kw.trim() && c.text.includes(c.kw.trim())) card.kw = c.kw.trim();
        if (c.id) card.id = c.id;
        return card;
      }),
    };
    if (d.id) params.id = d.id;
    if (d.kind !== "chat" && d.play) params.play = d.play;
    if (d.kind === "coding") {
      if (d.problem_id) params.problem_id = d.problem_id;
      else {
        if (d.hadProblem) params.problem_id = ""; // the real problem now, not the built-in one
        // Only lines typed here: a save that did not touch them leaves the daemon's as they are.
        if (d.reqsEdited) params.reqs_custom = reqLines(d.reqsText);
      }
    }
    const m = await rpc("zephyr.meeting_save", params);
    d.id = m.id;
    d.play = m.play;
    d.hadProblem = builtIn(m);
    if (params.reqs_custom) d.reqsEdited = false;
    // Keep ids so a later save edits the same cards.
    d.cards = (m.cards || []).map(draftCard);
    meet.m = m;
    meet.prepSaved = hhmm(now());
    return m;
  }

  async function nextStep(at) {
    const d = meet.d;
    if (!d.kind) return;
    // No name and no title: say what the title will be once, rather than pass in silence.
    if (at === "who" && !d.person.trim() && !d.title.trim() && !meet.nameHint) {
      meet.nameHint = true;
      redrawPrep();
      const box = $("meeting").querySelector('[data-k="person"]');
      if (box) box.focus();
      return;
    }
    meet.nameHint = false;
    // No row for a kind alone, nor for an empty first step: an empty draft never reaches the list.
    const typed = at === "who" ? !!(d.person.trim() || d.purpose.trim())
      : at === "problem" ? !!(d.problem_id || d.reqsText.trim()) : at !== "kind";
    if (d.id || typed) {
      try {
        await savePrep();
      } catch (error) {
        failed(error, tx("saveFail"));
        return;
      }
    }
    meet.step = Math.min(meet.step + 1, prepSteps(d.kind).length - 1);
    redrawPrep();
    focusStep();
  }

  async function startMeeting() {
    try {
      await savePrep();
      const m = await rpc("zephyr.meeting_start", { id: meet.d.id });
      enter(m);
      const f = flags(m);
      toast(tx(f.real ? (f.accom ? "startedRealAccom" : "startedReal") : "started"));
    } catch (error) {
      failed(error, tx("startFail"));
    }
  }

  // ---- meeting: the switches (rules 1 and 2, checked again by the daemon) ----

  async function mset(params, text) {
    try {
      const m = await rpc("zephyr.meeting_set", Object.assign({ id: meet.m.id }, params));
      meet.m = m;
      if (meet.d) meet.d.play = m.play;
      return m;
    } catch (error) {
      failed(error, text);
      return null;
    }
  }

  async function setPlay(play) {
    const m = meet.m;
    if (!m || m.play === play) return;
    const hadAssist = m.assist;
    const got = await mset({ play }, tx("changeFail"));
    if (!got) return;
    closeHint();
    meet.chip = defaultChip(got);
    meet.rung = 0;
    if (hadAssist && !got.assist && play === "real") toast(tx("realAssistOff"));
    mrender();
  }

  async function setAssist(on) {
    const m = meet.m;
    if (on && m.play !== "practice") {
      toast(tx("noAssistInReal"));
      return false;
    }
    const got = await mset({ assist: on }, on ? tx("noAssistInReal") : tx("offFail"));
    if (!got) return false;
    if (!got.assist && meet.hint && meet.hint.src === "ladder") closeHint();
    toast(tx(got.assist ? "assistOnToast" : "assistOffToast"));
    mrender();
    return got.assist;
  }

  async function setAccom(on) {
    const m = meet.m;
    if (on && m.play !== "real") {
      toast(tx("noAccomInPractice"));
      return;
    }
    const got = await mset({ accom: on }, on ? tx("noAccomInPractice") : tx("offFail"));
    if (!got) return;
    if (!got.accom) {
      meet.readAid = false;
      if (meet.hint && meet.hint.src === "accom") closeHint();
    }
    meet.chip = defaultChip(got);
    meet.breaks = Math.floor(elapsed(got) / BREAK_SECS);
    toast(tx(got.accom ? "accomOnToast" : "accomOffToast"));
    mrender();
  }

  // "통화 시작": the clock counts from now (pressed again, after a confirm, it is set again).
  async function callStart() {
    meet.confirmReset = false;
    const got = await mset({ call_start: true }, tx("clockFail"));
    if (!got) return;
    meet.breaks = Math.floor(elapsed(got) / BREAK_SECS);
    toast(tx("clockSet"));
    mrender();
  }

  // ---- meeting: 막혔어, from local data ----

  function defaultChip(m) {
    const f = flags(m);
    if (f.iv && f.real) return "own";
    if (f.code && (f.real || !builtIn(m))) return "recall"; // no built-in problem: no ladder
    return "next";
  }

  // Interview: the ladder's rung belongs to one card; another card starts again at its first.
  function syncRung(m) {
    if (m.kind !== "interview" || meet.rungCard === curOf(m)) return;
    meet.rung = 0;
    meet.rungCard = curOf(m);
  }

  function chipDefs(m) {
    const f = flags(m);
    syncRung(m);
    const cards = m.cards || [];
    // "상대가 물은 것…" and "내 질문" jump to those sections, when there are any.
    const jumps = [];
    if (f.chat || f.iv) {
      if (cards.some((c) => catOf(c) === "they_ask")) jumps.push(["they", tx("chipThey")]);
      if (cards.some((c) => catOf(c) === "my_q")) jumps.push(["myq", tx("chipMyQ")]);
    }
    if (f.chat) return [["next", tx("chipSay")], ...jumps, ["recall", tx("chipRecallChat")]];
    if (f.iv && f.real) return f.accom ? [["own", tx("chipThisNote")], ...jumps, ["recall", tx("chipRecall")]]
      : [["own", tx("chipThisNote")], ...jumps, ["nextnote", tx("chipNextNote")]];
    if (f.code && f.real) return f.accom ? [["recall", tx("chipRecall")], ["rest", tx("chipRest")]] : [];
    if (f.code && noLadder(m)) return [["recall", tx("chipRecall")]];
    if (f.ladder) return [["next", tx(meet.rung === rungMax(m) - 1 ? "chipNextAnswer" : "chipNextHint")], ...jumps, ["recall", tx("chipRecall")]];
    if (f.code) return [["enable", tx("chipEnable")], ["recall", tx("chipRecall")]];
    return [["next", tx("chipStory")], ...jumps, ["recall", tx("chipRecall")]];
  }

  function split(text, kw) {
    const t = String(text || "");
    if (kw && t.includes(kw)) {
      const i = t.indexOf(kw);
      return { pre: t.slice(0, i), kw, post: t.slice(i + kw.length) };
    }
    const colon = t.indexOf(": ");
    if (colon > 0 && colon < t.length - 2) return { pre: t.slice(0, colon + 2), kw: t.slice(colon + 2), post: "" };
    return { pre: "", kw: t, post: "" };
  }

  const hint = (src, label, parts, basis, code) => Object.assign({ src, label, basis, code: code || "" }, parts);
  const emptyHint = (h) => Object.assign(h, { empty: true });

  function lastNote(m, withText) {
    const notes = (m.notes || []).filter((n) => !withText || (n.text || "").trim());
    return notes.length ? notes.reduce((a, b) => (b.at >= a.at ? b : a)) : null;
  }

  // The card on now: `cur`, kept in the list (cards are gone to by tapping, not only in order).
  function curOf(m) {
    const cards = m.cards || [];
    if (!cards.length) return -1;
    return Math.max(0, Math.min(m.cur || 0, cards.length - 1));
  }

  // The cards the list goes through: all but the promises, which stay pinned above it.
  const navIndex = (m) => (m.cards || []).map((c, i) => (CAT_ASIDE.includes(catOf(c)) ? -1 : i)).filter((i) => i >= 0);

  function cardHint(m, i) {
    const cards = m.cards || [];
    const card = cards[i];
    if (!card) return emptyHint(hint("cue", tx("cueN", ""), { pre: "", kw: tx("noCue"), post: "" }, tx("cueBasisNone")));
    const cat = catOf(card);
    const label = cat === "main" ? tx("cueN", i + 1) : tx("cat")[cat] + " · " + (i + 1);
    return hint("cue", label, split(card.text, card.kw), tx("cueBasis", i + 1, card.who === "ai"));
  }

  function ownNote(m, i) {
    const cards = m.cards || [];
    const card = cards[i];
    if (!card) return emptyHint(hint("own", tx("myNotes"), { pre: "", kw: tx("noNotes"), post: "" }, tx("noNotesBasis")));
    return hint("own", tx("noteN", i + 1, cards.length), split(card.text, card.kw), tx("noteBasis"));
  }

  function recallHint(m) {
    const f = flags(m);
    const cards = m.cards || [];
    const min = Math.floor(elapsed(m) / 60);
    const mark = lastNote(m, false);
    const said = lastNote(m, true);
    const memo = said ? [tx("lastMemo", hhmm(said.at), said.text)] : [];
    if (f.code) {
      // 어디까지 했지: my own notes and the time; the checked count only once one is checked.
      const lines = cards.filter((c) => c.text).map((c) => c.text).concat(memo);
      if (f.real || !builtIn(m)) {
        const n = reqCount(m);
        const k = (m.reqs_done || []).length;
        if (!lines.length) lines.push(tx("noOwnNotes"));
        const h = hint(f.real ? "accom" : "cue", tx(f.real ? "recallAccom" : "recall"),
          { pre: "", kw: tx("minIn", min), post: n > 0 && k >= 1 ? " · " + tx("reqsKofN", k, n) : "" }, tx("recallAccomBasis"));
        h.lines = lines;
        return h;
      }
      const h = hint("cue", tx("recall"), { pre: tx("recallCode", m.problem.title, meet.rung), kw: tx("min", min), post: tx("passed") },
        said ? tx("fromNote", hhmm(said.at)) : tx("fromClock"));
      h.lines = lines;
      return h;
    }
    if (f.iv) {
      const label = tx(f.real ? "recallAccom" : "recall");
      if (!cards.length) return emptyHint(hint(f.real ? "accom" : "cue", label, { pre: "", kw: tx("noNotes"), post: "" }, tx("noNotesBasis")));
      const n = curOf(m) + 1;
      const h = hint(f.real ? "accom" : "cue", label,
        { pre: "", kw: tx("minIn", min), post: " · " + tx("notesPre") + n + "/" + cards.length + tx("notesPost", mark ? hhmm(mark.at) : "") }, tx("notesBasis"));
      // My own lines: the last few notes moved through, up to the one on now, and my last memo.
      h.lines = navIndex(m).filter((i) => i <= curOf(m)).slice(-3).map((i) => cards[i].text).filter(Boolean).concat(memo);
      return h;
    }
    const done = cards.filter((c) => c.done).length;
    const at = curOf(m);
    const here = at >= 0 ? tx("nowOn", at + 1) : "";
    if (said) {
      return hint("cue", tx("memoAt", hhmm(said.at)), { pre: tx("lastMemoPre"), kw: said.text, post: here },
        tx("memoBasis", hhmm(said.at), done));
    }
    const card = cards[at];
    const h = hint("cue", tx("recall"), { pre: tx("doneCards", done) + here + (card ? " · " : ""), kw: card ? split(card.text, card.kw).kw : "", post: "" },
      mark ? tx("doneBasisMark", hhmm(mark.at)) : tx("doneBasis"));
    return card ? h : emptyHint(h);
  }

  function restHint() {
    return hint("accom", tx("restLabel"), { pre: tx("restPre"), kw: tx("restKw"), post: tx("restPost") }, tx("restBasis"));
  }

  // Practice and 편의 지원, when there is nothing useful to show: a steadying line, no answer.
  function calmHint() {
    return hint("calm", tx("calmLabel"), { pre: "", kw: tx("calmKw"), post: tx("calmPost") }, tx("calmBasis"));
  }

  const calmOk = (f) => f.practice || f.accom;

  function makeHint(m, chip) {
    const f = flags(m);
    if (chip === "rest") return restHint();
    if (chip === "recall") return recallHint(m);
    if (f.chat) return cardHint(m, curOf(m));
    if (f.code) return hint("off", tx("offLabel"), { pre: "", kw: tx("offKw"), post: "" }, tx("assistSubOff"));
    return ownNote(m, curOf(m));
  }

  function armFade() {
    clearTimeout(meet.fadeT);
    meet.fadeT = setTimeout(() => {
      meet.faded = true; // dimmed, never gone
      mrender();
    }, FADE_MS);
  }

  function showHint(h, basis) {
    meet.hint = h;
    meet.basis = !!basis;
    meet.faded = false;
    armFade();
    mrender();
  }

  function closeHint() {
    clearTimeout(meet.fadeT);
    meet.hint = null;
    meet.basis = false;
    meet.faded = false;
  }

  // A coding problem's ladder has five rungs (`meeting::CODE_RUNGS`), a story card's three.
  const rungMax = (m) => (m.kind === "coding" ? 5 : 3);
  const rungNames = (m) => tx(m.kind === "coding" ? "CODE_RUNG" : "RUNG");

  async function openRung(rung) {
    const m = meet.m;
    try {
      const params = { id: m.id, rung };
      if (m.kind === "interview") params.q = curOf(m);
      const got = await rpc("zephyr.meeting_ladder", params);
      // The meeting may have changed, or lost assist, while the rung was on its way.
      const cur = meet.m;
      if (!cur || cur.id !== m.id || !cur.assist || cur.phase !== "live") return;
      meet.rung = got.rung || rung;
      if (cur.kind !== "coding") meet.rungCard = params.q;
      cur.rungs = Math.max(cur.rungs || 0, meet.rung);
      // Rule 4: the answer rung opens like the others, with no second question.
      const basis = tx(got.ai ? "ladderBasisAi" : cur.kind === "coding" ? "ladderBasisCode" : "ladderBasisIv");
      const name = rungNames(cur)[meet.rung - 1];
      const h = hint("ladder", tx("ladderLabel", meet.rung, rungMax(cur), name),
        { pre: got.pre || "", kw: got.kw || "", post: got.post || "" }, basis, got.code || "");
      // Two methods to choose from, or the steps after the one on the line.
      const steps = (got.steps || []).map((s, i) => i + 1 + ". " + s.pre + s.kw + s.post).slice(1);
      h.lines = (got.methods || []).map((w) => w.name + " · " + w.cost + " · " + w.why).concat(steps);
      showHint(h, true);
      meet.chip = "next";
    } catch (error) {
      failed(error, rungRefused(error, meet.m || m));
    }
  }

  // The daemon's reason for a refused rung, in the screen's words.
  function rungRefused(error, m) {
    const why = (error && error.message) || "";
    if (why === "assist is off" && m.play === "real") return tx("noAssistInReal");
    if (why === "no story card there") return tx("writeStoryFirst");
    if (/not set up/.test(why)) return tx("noModel");
    return tx("hintFail");
  }

  // The first card of a section, from the one on now onwards, else from the top.
  function firstOf(m, cat) {
    const cards = m.cards || [];
    const at = Math.max(0, curOf(m));
    const ids = cards.map((c, i) => i).filter((i) => catOf(cards[i]) === cat);
    return ids.find((i) => i >= at && !cards[i].done) ?? ids.find((i) => !cards[i].done) ?? ids[0] ?? -1;
  }

  async function chip(id) {
    const m = meet.m;
    const f = flags(m);
    meet.chip = id;
    if (id === "enable") {
      if (await setAssist(true)) openRung(Math.max(1, meet.rung));
      return;
    }
    // "상대가 물은 것…" and "내 질문": a picker of that section's cards; nothing moves until one
    // is picked.
    if (id === "they" || id === "myq") {
      const cat = id === "they" ? "they_ask" : "my_q";
      if (firstOf(m, cat) < 0) return;
      const h = hint("pick", tx(cat === "they_ask" ? "pickThey" : "pickMyQ"), { pre: "", kw: "", post: "" }, tx("pickBasis"));
      h.cat = cat;
      showHint(h, false);
      return;
    }
    syncRung(m);
    if (id === "next" && f.ladder) {
      const open = meet.hint && meet.hint.src === "ladder";
      openRung(open ? Math.min(rungMax(m), meet.rung + 1) : Math.max(1, meet.rung));
      return;
    }
    if (id === "nextnote") {
      const nav = navIndex(m);
      const n = nav.find((i) => i > curOf(m));
      if (n !== undefined) await mset({ cur: n }, tx("moveFail"));
      showHint(ownNote(meet.m, curOf(meet.m)), false);
      return;
    }
    showHint(makeHint(m, id), false);
  }

  // A card picked from "상대가 물은 것…" or "내 질문" becomes the one on now, and shows.
  async function pickCard(i) {
    const m = meet.m;
    if (!m) return;
    if (i !== m.cur && !(await mset({ cur: i }, tx("moveFail")))) return;
    const cur = meet.m;
    syncRung(cur);
    showHint(flags(cur).chat ? cardHint(cur, i) : ownNote(cur, i), false);
  }

  // 막혔어: the first press shows a line, the second its basis; with the ladder on, the next rung.
  // In practice and 편의 지원, a press with nothing useful to show gives the calm line, and so does
  // one that would only repeat help already seen this call (same card or where-was-I, same part of the
  // clock): that is most likely a blank-out off the cards. A press within 20 s then shows the line.
  const seenKey = (m) => [defaultChip(m), curOf(m), timeState(m).cls].join("|");

  function press() {
    const m = meet.m;
    if (!m || m.phase !== "live") return;
    const f = flags(m);
    if (f.timerOnly) return;
    syncRung(m);
    const cards = m.cards || [];
    // With nothing open, or only a faded hint, 막혔어 shows the line for now (the current card,
    // note or where-was-I); the chip picked last counts only while its hint is fresh.
    if (!meet.hint || meet.faded) {
      meet.chip = defaultChip(m);
      if (f.ladder && !f.iv) {
        chip("next"); // coding: the problem's own next rung
        return;
      }
      const key = seenKey(m);
      const seen = calmOk(f) && meet.seen.has(key);
      if (f.ladder) {
        // Interview: the card's own words (its keyword, then the example answer), never the
        // general nudge; no card, or one already given, is the calm line.
        if (!cards.length || seen) showHint(calmHint(), false);
        else {
          meet.seen.add(key);
          openRung(Math.max(2, meet.rung));
        }
        return;
      }
      const h = makeHint(m, meet.chip);
      if ((h.empty || seen) && calmOk(f)) showHint(calmHint(), false);
      else {
        meet.seen.add(key);
        showHint(h, false);
      }
      return;
    }
    if (meet.hint.src === "calm" && cards.length) {
      if (f.ladder && f.iv) openRung(Math.max(2, meet.rung));
      else if (f.ladder) chip("next");
      else {
        const h = makeHint(m, meet.chip);
        if (h.empty) {
          meet.basis = true;
          armFade();
          mrender();
        } else showHint(h, false);
      }
      return;
    }
    if (f.ladder) {
      chip("next");
      return;
    }
    if (meet.hint.empty && calmOk(f)) {
      showHint(calmHint(), false);
      return;
    }
    if (!meet.basis) {
      meet.basis = true;
      armFade();
      mrender();
      return;
    }
    chip(meet.chip === "enable" ? "next" : meet.chip);
  }

  // ---- meeting: live ----

  function islandNow(m) {
    const f = flags(m);
    const cards = m.cards || [];
    const at = curOf(m);
    if (f.chat) return cards.length ? tx("nowN", at + 1, cards[at].text) : tx("noCardsMemo");
    if (f.iv && f.real) return tx(f.accom ? "ivRealAccom" : "ivReal");
    if (f.code && f.real) {
      if (!f.accom) return tx("timerOnly");
      // "요구사항 k/n" only once one is checked, as 어디까지 했지 says it.
      const n = reqCount(m);
      const k = (m.reqs_done || []).length;
      return n > 0 && k > 0 ? tx("codeRealReqs", k, n) : tx("codeRealNotes");
    }
    if (f.iv) return cards.length ? tx("storyN", at + 1, cards.length, cards[at].text) : tx("noStories");
    return builtIn(m) ? m.problem.title + tx("stepN", meet.rung) : tx("ownProblem");
  }

  function badge(m) {
    const f = flags(m);
    if (f.chat) return el("span", "mz-badge consent", tx("consent"));
    if (f.practice) return el("span", "mz-badge practice", tx("practice"));
    return el("span", "mz-badge real" + (f.accom ? " accom" : ""), tx("real"));
  }

  function timeNode(m) {
    const s = timeState(m);
    const t = el("span", "mz-time" + (s.cls ? " " + s.cls : ""), s.text);
    meet.times.push(t);
    return t;
  }

  function widgetItems(m) {
    const f = flags(m);
    if (f.chat) return [["list", tx("wCards")], ["memo", tx("memo")], ["consent", tx("wConsent")]];
    if (f.iv && f.real) return f.accom ? [["list", tx("wMyNotes")], ["memo", tx("memo")]] : [["list", tx("wMyNotes")]];
    if (f.code && f.real) return f.accom ? [["list", tx(builtIn(m) ? "wReqs" : "wReqsOnly")], ["memo", tx("memo")]] : [];
    if (f.code && !builtIn(m)) return [["list", tx("wReqsOnly")], ["memo", tx("memo")]];
    return [["list", tx(f.iv ? "wStories" : "wSteps")], ["memo", tx("memo")]];
  }

  // The hint, in a live region that is always there. `big`: the phone's, above 막혔어.
  function hintBlock(m, big) {
    const live = el("div", big ? "mz-phint" : "");
    live.setAttribute("aria-live", "polite");
    const h = meet.hint;
    if (!h) return live;
    const block = el("div", (big ? "" : "mz-hintbox") + (meet.faded ? " faded" : ""));
    const label = el("div", "mz-hintlabel");
    label.append(el("span", "", h.label));
    if (h.src === "pick") {
      // The section's cards to pick from: a tap makes one the card on now.
      const cards = m.cards || [];
      const list = el("ol", "mz-navlist");
      cards.forEach((c, i) => {
        if (catOf(c) !== h.cat) return;
        const li = el("li");
        const b = mbtn("", "mz-navitem", () => pickCard(i), { k: "pick-" + i });
        if (i === curOf(m)) b.setAttribute("aria-current", "step");
        b.append(el("span", "mz-mark", String(i + 1)), el("span", "mz-text", c.text));
        li.append(b);
        list.append(li);
      });
      block.append(label, list);
      if (meet.basis) block.append(el("div", "mz-basis", h.basis));
      live.append(block);
      return live;
    }
    if (h.src === "ladder") {
      const dots = el("span", "mz-dots");
      dots.setAttribute("aria-hidden", "true");
      for (let n = 1; n <= rungMax(m); n++) dots.append(el("span", "mz-dot" + (n <= meet.rung ? " on" : "")));
      label.append(dots);
    }
    const line = el("p", "mz-line");
    line.append(document.createTextNode(clean(h.pre || "")), el("strong", "", h.kw || ""), document.createTextNode(clean(h.post || "")));
    block.append(label, line);
    if (h.lines && h.lines.length) {
      const list = el("ul", "mz-hintlines");
      for (const text of h.lines) list.append(el("li", "", text));
      block.append(list);
    }
    if (h.code) block.append(el("pre", "mz-code", h.code));
    if (meet.basis) block.append(el("div", "mz-basis", h.basis));
    live.append(block);
    return live;
  }

  function chipsRow(m, withClose) {
    const row = el("div", "mz-chips");
    for (const [id, label] of chipDefs(m)) {
      const done = id === "next" && flags(m).ladder && meet.rung >= rungMax(m) && meet.hint && meet.hint.src === "ladder";
      if (done) row.append(...lastRung());
      else row.append(mbtn(label, "mz-cap", () => chip(id), { pressed: meet.chip === id && !!meet.hint, k: "chip-" + id }));
    }
    if (withClose && meet.hint) row.append(mbtn(tx("close"), "mz-cap mz-quiet mz-close", () => { closeHint(); mrender(); }, { k: "hint-close" }));
    return row;
  }

  // The ladder's end: plain words, and a way back to its first rung.
  function lastRung() {
    return [el("span", "mz-sub mz-nowrap", tx("lastStep")),
      mbtn(tx("fromStart"), "mz-cap", () => { meet.rung = 0; openRung(1); }, { k: "rung-restart" })];
  }

  function stuckButton(cls) {
    return mbtn(tx("stuck"), "mz-primary " + (cls || ""), press, { keys: "Space", k: "stuck" });
  }

  function endLabel(m) {
    return tx(m.kind === "chat" ? "endChat" : "endOther");
  }

  // An end button that asks first, in its own place: "회의를 끝낼까요? [끝내기] [계속하기]",
  // with 계속하기 focused (N2). An ended meeting can be resumed for 30 minutes, from the wrap.
  function endControl(label, cls, k) {
    if (meet.confirmEnd !== k) {
      return mbtn(label, cls, () => askEnd(k), { k });
    }
    const box = el("span", "mz-confirm");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", tx("endConfirm"));
    box.append(el("span", "mz-confirm-q", tx("endQ")),
      mbtn(tx("endYes"), "mz-cap mz-destroy", endMeeting, { icon: "stop", k: k + "-yes" }),
      mbtn(tx("endNo"), "mz-cap", () => keepGoing(k), { k: k + "-no" }));
    return box;
  }

  function askEnd(k) {
    meet.confirmEnd = k;
    mrender();
    const stay = $("meeting").querySelector('[data-k="' + k + '-no"]');
    if (stay) stay.focus();
  }

  function keepGoing(k) {
    meet.confirmEnd = null;
    mrender();
    const back = $("meeting").querySelector('[data-k="' + k + '"]');
    if (back) back.focus();
  }

  const markButton = () => mbtn(tx("mark"), "mz-cap", markNow, { aria: tx("markAria"), k: "mark" });
  const widgetButton = () => mbtn(tx("widgets"), "mz-cap mz-wbtn", toggleOverlay,
    { icon: "grid", aria: tx("widgetsOpen"), pressed: meet.overlay, keys: "Alt+Shift+G", k: "widgets" });

  // "통화 시작" until pressed (the clock counts from the call).
  function clockButton() {
    return mbtn(tx("callStart"), "mz-primary mz-callstart", callStart, { icon: "clock", k: "call-start" });
  }

  // Once the call clock runs, a small "시계 다시 맞추기" in its own row, away from ★ 표시, that
  // asks first: "통화 시계를 다시 맞출까요? [다시 맞추기] [그대로]", with 그대로 focused.
  function resetRow(m) {
    if (m.call_at === null || m.call_at === undefined) return null;
    const row = el("div", "mz-row mz-resetrow");
    if (!meet.confirmReset) {
      row.append(mbtn(tx("callReset"), "mz-cap mz-quiet mz-small", () => {
        meet.confirmReset = true;
        mrender();
        const keep = $("meeting").querySelector('[data-k="call-reset-no"]');
        if (keep) keep.focus();
      }, { icon: "clock", k: "call-reset" }));
      return row;
    }
    const box = el("span", "mz-confirm");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", tx("resetAria"));
    box.append(el("span", "mz-confirm-q", tx("resetQ")),
      mbtn(tx("resetYes"), "mz-cap mz-destroy", callStart, { icon: "clock", k: "call-reset-yes" }),
      mbtn(tx("resetNo"), "mz-cap", keepClock, { k: "call-reset-no" }));
    row.append(box);
    return row;
  }

  function keepClock() {
    meet.confirmReset = false;
    mrender();
    const back = $("meeting").querySelector('[data-k="call-reset"]');
    if (back) back.focus();
  }

  // 편의 지원 (coding): larger text and wider lines for the problem, the requirement lines and
  // my own notes, on the live screen itself.
  function readAidSwitch() {
    return mswitch(tx("readAid"), meet.readAid, "wide accom", () => {
      meet.readAid = !meet.readAid;
      toast(tx(meet.readAid ? "readAidOn" : "readAidOff"));
      mrender();
    }, "read-aid", tx("readAidSub"));
  }

  // 답·힌트: the switch in practice, or why there is none (no built-in problem).
  function assistControl(m) {
    if (noLadder(m)) return el("span", "mz-sub mz-nolad", tx("noProblemHints"));
    return mswitch(tx(m.assist ? "assistOn" : "assistOff"), m.assist, "", () => setAssist(!m.assist), "assist");
  }

  function clockRow(m) {
    if (m.call_at !== null && m.call_at !== undefined) return null;
    const row = el("div", "mz-clockrow");
    row.append(clockButton(), el("span", "mz-sub", tx("callStartSub")));
    return row;
  }

  function drawLive(box, m) {
    const f = flags(m);
    box.append(labels(m));
    if (meet.phone) {
      drawPhone(box, m, f);
      return;
    }
    const clock = clockRow(m);
    if (clock) box.append(clock);
    const island = el("div", "mz-island");
    island.setAttribute("role", "region");
    island.setAttribute("aria-label", tx("island"));
    const bar = el("div", "mz-bar");
    bar.append(badge(m), el("span", "mz-now", islandNow(m)), timeNode(m));
    const controls = el("div", "mz-controls");
    // Timer only: while 끝났어요 asks, the confirm has the controls to itself.
    if (meet.confirmEnd === "end") {
      controls.append(endControl(tx("finished"), "mz-cap", "end"));
      bar.append(controls);
      island.append(bar);
      box.append(island);
      return;
    }
    if (f.practice) controls.append(assistControl(m));
    if (f.real) controls.append(mswitch(tx(m.accom ? "accomOn" : "accomOff"), m.accom, "accom", () => setAccom(!m.accom), "accom"));
    if (widgetItems(m).length) {
      controls.append(widgetButton());
    }
    controls.append(f.timerOnly ? endControl(tx("finished"), "mz-cap", "end") : stuckButton());
    bar.append(controls);
    island.append(bar, hintBlock(m, false));
    if (meet.hint) island.append(chipsRow(m, true));
    const add = addCardRow(m);
    if (add) island.append(add);
    box.append(island);

    // The cards themselves, on screen: tap one to go to it (2), my notes for coding (6).
    const nav = cardNav(m);
    if (nav) box.append(nav);
    if (f.code && f.accom) box.append(readAidSwitch());

    if (f.code && f.ladder) box.append(errorRow(m));

    // Pinned panels stay when the widgets are closed (while open, they are in the overlay).
    if (!meet.overlay) for (const [k] of widgetItems(m)) if (meet.pinned[k]) box.append(panel(m, k, true));

    const quick = el("div", "mz-quick");
    // While asking "회의를 끝낼까요?", the confirm has the row to itself (P2-2: no squeezed labels).
    if (meet.confirmEnd !== "end2") {
      if (!f.timerOnly) quick.append(markButton());
      quick.append(el("span", "mz-grow"));
    }
    if (!f.timerOnly) quick.append(endControl(endLabel(m), "mz-cap mz-quiet", "end2"));
    if (quick.childNodes.length) box.append(quick);
    if (!f.timerOnly) box.append(el("p", "mz-sub", tx("keysLine")));
    const reset = resetRow(m);
    if (reset) box.append(reset);
  }

  // Coding practice with hints on: an error pasted here is put in plain words, on this screen and on
  // the desktop HUD.
  function errorRow(m) {
    const row = el("div", "mz-panel");
    const body = el("div", "mz-body");
    const area = input("textarea", meet.errorText || "", tx("errorPh"), (v) => { meet.errorText = v; }, { rows: 2, max: 4000, k: "error-text" });
    body.append(field(tx("errorField"), area), mbtn(tx("errorAsk"), "", askError, { disabled: !!meet.asking, k: "error-ask" }));
    if (m.error) {
      const said = el("p", "mz-text");
      said.setAttribute("role", "status");
      said.append(m.error.pre, el("strong", "", m.error.kw), m.error.post, " ", el("span", "mz-who ai", "[AI]"));
      body.append(said);
    }
    row.append(body);
    return row;
  }

  // The phone: the line for now at the top; 막혔어, ★ and the hint it opens in a dock pinned to
  // the bottom of the screen, so the button needs no scroll and its hint shows right above it.
  function drawPhone(box, m, f) {
    const top = el("div", "mz-ptop");
    top.append(badge(m));
    if (f.practice) top.append(assistControl(m));
    if (f.real) top.append(mswitch(tx(m.accom ? "accomOn" : "accomOff"), m.accom, "accom", () => setAccom(!m.accom), "accom"));
    top.append(timeNode(m));
    // 종료 sits up here, small, away from the thumb row; timer only keeps 끝났어요 below.
    if (!f.timerOnly) top.append(endControl(tx("endPhone"), "mz-cap mz-pend", "end"));
    box.append(top);
    const clock = clockRow(m);
    if (clock) box.append(clock);
    box.append(el("p", "mz-pnow", islandNow(m)));
    if (!f.timerOnly && !meet.hint) box.append(chipsRow(m, false));
    const add = addCardRow(m);
    if (add) box.append(add);
    const nav = cardNav(m);
    if (nav) box.append(nav);
    if (f.code && f.accom) box.append(readAidSwitch());
    const reset = resetRow(m);
    if (reset) box.append(reset);
    box.append(el("div", "mz-spacer"));
    const dock = el("div", "mz-pdock");
    if (!f.timerOnly) {
      dock.append(hintBlock(m, true));
      if (meet.hint) dock.append(chipsRow(m, true));
      dock.append(stuckButton("mz-big"));
    }
    const foot = el("div", "mz-pfoot");
    if (!f.timerOnly) {
      foot.append(markButton());
      if (widgetItems(m).some((it) => it[0] === "memo")) {
        foot.append(mbtn(tx("memo"), "mz-cap", () => { meet.open.memo = true; meet.overlay = true; mrender(); }, { k: "memo-open" }));
      }
      if (widgetItems(m).length) foot.append(widgetButton());
    } else {
      foot.append(endControl(tx("finished"), "mz-cap mz-end", "end"));
    }
    dock.append(foot);
    box.append(dock);
  }

  // The live card list (chat and interview): the promises pinned as one line, then each section
  // as a short list; a tap goes to that card without marking any done. 했어요 is its own toggle.
  // Coding: my own notes, shown as they are, whenever anything beyond the timer is on.
  function cardNav(m) {
    const f = flags(m);
    const cards = m.cards || [];
    if (f.code) {
      const own = cards.filter((c) => c.text);
      if (f.timerOnly || !own.length) return null;
      const sec = el("section", "mz-nav");
      sec.setAttribute("aria-label", tx("myNotes"));
      sec.append(el("h3", "mz-navhead", tx("myNotes")));
      const list = el("ul", "mz-list");
      for (const c of own) list.append(el("li", "", c.text));
      sec.append(list);
      return sec;
    }
    if (!cards.length) return null;
    // Rule 5: a real interview without 편의 지원 shows my own notes one at a time (the list
    // stays in the widgets).
    if (f.iv && f.real && !f.accom) return oneCard(m);
    const sec = el("section", "mz-nav");
    sec.setAttribute("aria-label", tx("cardList"));
    const promises = cards.filter((c) => catOf(c) === "promise");
    if (promises.length) {
      const line = el("p", "mz-promise");
      line.append(el("strong", "", tx("promise") + ": "), document.createTextNode(clean(promises.map((c) => c.text).join(" · "))));
      sec.append(line);
    }
    sec.append(...navLists(m));
    const nav = navIndex(m);
    if (nav.length) {
      const at = curOf(m);
      const card = cards[at];
      const pos = nav.indexOf(at);
      const row = el("div", "mz-row mz-navctl");
      row.append(mbtn(tx("prevItem"), "mz-cap", () => stepCue(-1), { disabled: pos === 0, k: "prev-item" }),
        mbtn(tx("doneItem"), "mz-cap", toggleDone, { icon: "check", pressed: !!(card && card.done), disabled: !card || catOf(card) === "promise", k: "done-item" }),
        mbtn(tx("nextItem"), "mz-cap", () => stepCue(1), { disabled: pos >= nav.length - 1 && pos >= 0, k: "next-item" }));
      sec.append(row);
    }
    return sec;
  }

  function oneCard(m) {
    const cards = m.cards || [];
    const at = curOf(m);
    const nav = navIndex(m);
    const pos = nav.indexOf(at);
    const sec = el("section", "mz-nav mz-one");
    sec.setAttribute("aria-label", tx("myNotes"));
    sec.append(el("h3", "mz-navhead", tx("noteN", at + 1, cards.length)));
    const card = cards[at];
    const line = el("p", "mz-onecard");
    const bits = split(card.text, card.kw);
    line.append(document.createTextNode(clean(bits.pre)), el("strong", "", bits.kw), document.createTextNode(clean(bits.post)));
    sec.append(line);
    const row = el("div", "mz-row mz-navctl");
    row.append(mbtn(tx("prevItem"), "mz-cap", () => stepCue(-1), { disabled: pos <= 0, k: "prev-item" }),
      mbtn(tx("nextItem"), "mz-cap", () => stepCue(1), { disabled: pos >= nav.length - 1 && pos >= 0, k: "next-item" }));
    sec.append(row);
    return sec;
  }

  function navLists(m) {
    const cards = m.cards || [];
    const at = curOf(m);
    const out = [];
    const cats = CAT_ORDER.filter((cat) => cat !== "promise").filter((cat) => cards.some((c) => catOf(c) === cat));
    for (const cat of cats) {
      if (cats.length > 1) out.push(el("h3", "mz-navhead", catTitle(m.kind, cat)));
      const list = el("ol", "mz-navlist");
      cards.forEach((c, i) => {
        if (catOf(c) !== cat) return;
        const li = el("li");
        const b = mbtn("", "mz-navitem" + (c.done ? " done" : ""), () => goCard(i), { k: "go-" + i });
        if (i === at) b.setAttribute("aria-current", "step");
        b.append(el("span", "mz-mark", c.done ? "✓" : String(i + 1)), el("span", "mz-text", c.text));
        if (c.done) b.append(el("span", "mz-sr", tx("doneSr")));
        if (c.who === "ai") b.append(el("span", "mz-who ai", "[AI]"));
        li.append(b);
        list.append(li);
      });
      out.push(list);
    }
    return out;
  }

  // Goes to a card: it becomes the one on now, and any hint closes (12).
  async function goCard(i) {
    const m = meet.m;
    closeHint();
    if (m.kind !== "coding") {
      meet.rung = 0;
      meet.rungCard = i;
    }
    if (i === m.cur) {
      mrender();
      return;
    }
    if (await mset({ cur: i }, tx("moveFail"))) mrender();
  }

  // 다음 항목 / 이전: the next or previous card in the list, without ticking any.
  function stepCue(dir) {
    const m = meet.m;
    const nav = navIndex(m);
    const at = curOf(m);
    const pos = nav.indexOf(at);
    const to = pos < 0 ? (dir > 0 ? nav.find((i) => i > at) : [...nav].reverse().find((i) => i < at)) : nav[pos + dir];
    if (to === undefined) return;
    goCard(to);
  }

  async function toggleDone() {
    const m = meet.m;
    const card = (m.cards || [])[curOf(m)];
    if (!card) return;
    if (await mset({ done: { card_id: card.id, on: !card.done } }, tx("moveFail"))) mrender();
  }

  function toggleOverlay() {
    const m = meet.m;
    if (!m || m.phase !== "live" || !widgetItems(m).length) return;
    meet.overlay = !meet.overlay;
    mrender();
    const target = $("meeting").querySelector(meet.overlay ? ".mz-wbar button" : '[data-k="widgets"]');
    if (target) target.focus();
  }

  function drawOverlay(m) {
    const dim = el("div", "mz-dim");
    dim.addEventListener("click", (event) => {
      if (event.target === dim) toggleOverlay();
    });
    const layer = el("div", "mz-layer");
    layer.setAttribute("role", "dialog");
    layer.setAttribute("aria-label", tx("widgets"));
    layer.append(labels(m)); // rule 3: the labels stay in sight over the widgets too
    const bar = el("nav", "mz-wbar");
    bar.setAttribute("aria-label", tx("widgetBar"));
    const items = widgetItems(m);
    for (const [k, label] of items) {
      bar.append(mbtn(label, "mz-cap", () => { meet.open[k] = !meet.open[k]; mrender(); }, { pressed: !!meet.open[k], k: "w-" + k }));
    }
    bar.append(el("span", "mz-sep"));
    bar.append(endControl(endLabel(m), "mz-cap mz-quiet", "w-end"));
    bar.append(mbtn("", "mz-icon", toggleOverlay, { icon: "close", aria: tx("widgetsClose"), keys: "Alt+Shift+G", k: "w-close" }));
    layer.append(bar);
    for (const [k] of items) if (meet.open[k]) layer.append(panel(m, k, false));
    dim.append(layer);
    return dim;
  }

  function panelTitle(m, k) {
    const f = flags(m);
    if (k === "memo") return tx("memo");
    if (k === "consent") return tx("wConsent");
    if (f.chat) return tx("wCards");
    if (f.iv) return tx(f.real ? "wMyNotes" : "wStories");
    if (!builtIn(m)) return tx("wReqsOnly");
    return tx(f.real ? "wReqs" : "wSteps");
  }

  function panel(m, k, pinnedView) {
    const title = panelTitle(m, k);
    const sec = el("section", "mz-panel" + (pinnedView ? " pinned" : ""));
    sec.setAttribute("aria-label", title);
    const head = el("div", "mz-head");
    head.append(el("h3", "", title));
    if (!meet.phone) {
      head.append(mbtn("", "mz-icon", () => {
        meet.pinned[k] = !meet.pinned[k];
        toast(tx(meet.pinned[k] ? "pinned" : "unpinned"));
        mrender();
      }, { icon: "pin", aria: tx("pinAria", title), pressed: !!meet.pinned[k], k: (pinnedView ? "pp-" : "p-") + k }));
    }
    head.append(mbtn("", "mz-icon", () => {
      meet.pinned[k] = false;
      meet.open[k] = false;
      mrender();
    }, { icon: "close", aria: tx("closeAria", title), k: (pinnedView ? "pc-" : "c-") + k }));
    sec.append(head);
    const body = el("div", "mz-body");
    if (k === "memo") memoBody(body, m);
    else if (k === "consent") consentBody(body);
    else if (m.kind === "coding") problemBody(body, m);
    else cardsBody(body, m);
    sec.append(body);
    return sec;
  }

  function cardsBody(body, m) {
    const f = flags(m);
    const cards = m.cards || [];
    if (!cards.length) {
      body.append(el("p", "mz-sub", tx("noCards")));
      if (f.iv && !meet.adding) body.append(mbtn(tx("addNote"), "", openAdd, { k: "add-card-p" }));
    } else {
      body.append(...navLists(m));
    }
    if (f.iv && f.real) body.append(el("p", "mz-sub", tx(f.accom ? "ivRealSubAccom" : "ivRealSub")));
  }

  // An interview with no cards: one line, added as a story card (allowed while live).
  function addCardRow(m) {
    const f = flags(m);
    if (!f.iv || (m.cards || []).length || m.phase !== "live") return null;
    const row = el("div", "mz-chips");
    if (!meet.adding) {
      row.classList.add("mz-nudge");
      row.append(el("span", "mz-sub", tx("noNotesNudge")), mbtn(tx("addNote"), "mz-cap", openAdd, { k: "add-card" }));
      return row;
    }
    const text = input("text", meet.addText, tx("addNotePh"), (v) => { meet.addText = v; }, { max: 200, k: "add-text", aria: tx("addNoteAria") });
    text.classList.add("mz-grow");
    text.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        addCard();
      } else if (event.key === "Escape") {
        meet.adding = false;
        mrender();
      }
    });
    row.append(text, mbtn(tx("save"), "mz-cap", addCard, { k: "add-save" }), mbtn(tx("cancel"), "mz-cap mz-quiet", () => { meet.adding = false; mrender(); }, { k: "add-no" }));
    return row;
  }

  function openAdd() {
    meet.adding = true;
    meet.overlay = false;
    mrender();
    const box = $("meeting").querySelector('[data-k="add-text"]');
    if (box) box.focus();
  }

  const liveCard = (c) => {
    const card = { id: c.id, text: c.text, who: c.who, kw: c.kw || "", todo: !!c.todo };
    if (c.tag) card.tag = c.tag;
    return card;
  };

  async function addCard() {
    const m = meet.m;
    const text = meet.addText.trim();
    if (!text) return;
    const cards = (m.cards || []).map(liveCard);
    cards.push({ text, who: "me" });
    try {
      const got = await rpc("zephyr.meeting_save", { id: m.id, cards });
      meet.m = got;
      meet.adding = false;
      meet.addText = "";
      showHint(ownNote(got, curOf(got)), false);
      toast(tx("noteAdded"));
    } catch (error) {
      failed(error, tx("noteAddFail"));
    }
  }

  function problemBody(body, m) {
    const f = flags(m);
    const p = builtIn(m) ? m.problem : null;
    if (p) {
      body.append(el("p", "mz-card-title", p.title));
      if (p.text) body.append(el("p", "mz-problem", p.text));
    }
    if (f.accom) {
      const aid = readAidSwitch();
      aid.dataset.k = "read-aid-w";
      body.append(aid);
    }
    const reqs = reqList(m);
    const done = m.reqs_done || [];
    if (reqs.length) {
      body.append(el("h3", "", tx("reqs")));
      const list = el("ul", "mz-list");
      reqs.forEach((r, i) => {
        const on = done.includes(i);
        const li = el("li", on ? "done" : "");
        const box = el("input");
        box.type = "checkbox";
        box.checked = on;
        box.dataset.k = "req-" + i;
        box.setAttribute("aria-label", tx("reqAria", i + 1, r));
        box.addEventListener("change", () => setReq(i, box.checked));
        li.append(box, el("span", "mz-mark", on ? "✓" : String(i + 1)), el("span", "mz-text", r));
        list.append(li);
      });
      body.append(list);
      const next = reqs.findIndex((_, i) => !done.includes(i));
      body.append(mbtn(tx("reqNext"), "", () => setReq(next, true, true), { disabled: next < 0, k: "req-next" }));
    }
    // No built-in problem: the real one's requirement lines may be pasted here, during it too.
    if (!p) {
      if (meet.reqsText === null) meet.reqsText = (m.reqs_custom || []).join("\n");
      const area = input("textarea", meet.reqsText, tx("reqsPh"), (v) => { meet.reqsText = v; }, { rows: 4, max: MAX_REQS * 202, k: "reqs-live" });
      body.append(field(tx("reqsPaste"), area), mbtn(tx("save"), "", saveReqs, { k: "reqs-save" }));
    }
    if (f.practice && !noLadder(m)) {
      body.append(el("h3", "", tx("hintSteps")));
      const list = el("ol", "mz-list");
      rungNames(m).forEach((name, i) => {
        const opened = m.assist && i + 1 <= meet.rung;
        const li = el("li", opened && i + 1 < meet.rung ? "done" : "");
        if (opened && i + 1 === meet.rung) li.setAttribute("aria-current", "step");
        li.append(el("span", "mz-mark", opened && i + 1 < meet.rung ? "✓" : String(i + 1)),
          el("span", "mz-text", name + " · " + tx(opened ? (i === rungMax(m) - 1 ? "rungAnswer" : "rungOpened") : m.assist ? "rungNotYet" : "rungOff")));
        list.append(li);
      });
      body.append(list);
      if (m.assist && meet.rung >= rungMax(m)) {
        const end = el("div", "mz-row");
        end.append(...lastRung());
        body.append(end);
      } else {
        body.append(mbtn(tx(m.assist ? "rungNext" : "chipEnable"), "", () => chip(m.assist ? "next" : "enable"), { k: "rung-next" }));
      }
      body.append(el("p", "mz-sub", tx("oneStep")));
    } else if (f.real) {
      body.append(el("p", "mz-sub", tx("realCodeSub")));
    }
  }

  async function askError() {
    const m = meet.m;
    const text = (meet.errorText || "").trim();
    if (!text || meet.asking) return;
    meet.asking = true;
    mrender();
    try {
      await rpc("zephyr.meeting_ask", { id: m.id, want: "error", text });
      const got = await rpc("zephyr.meeting_get", { id: m.id });
      if (meet.m && meet.m.id === m.id) meet.m = got;
    } catch (error) {
      failed(error, /not set up/.test((error && error.message) || "") ? tx("noModel") : tx("hintFail"));
    } finally {
      meet.asking = false;
      mrender();
    }
  }

  async function saveReqs() {
    const m = meet.m;
    try {
      const got = await rpc("zephyr.meeting_save", { id: m.id, reqs_custom: reqLines(meet.reqsText) });
      meet.m = got;
      meet.reqsText = null;
      toast(tx("reqsSaved"));
      mrender();
    } catch (error) {
      failed(error, tx("saveFail"));
    }
  }

  async function setReq(index, on, say) {
    if (index < 0) return;
    const got = await mset({ req: { index, on } }, tx("reqFail"));
    if (got && say) toast(tx("reqChecked", index + 1));
    mrender();
  }

  function consentBody(body) {
    body.append(el("p", "", tx("consentTitle")));
    body.append(el("p", "mz-sub", tx("consentSub")));
    body.append(mbtn(tx("consentM3"), "", () => null, { disabled: true, k: "consent-m3" }));
  }

  // A note's minute on the meeting's clock.
  const noteMin = (m, n) => Math.max(0, Math.floor((n.at - (clockFrom(m) || n.at)) / 60));

  function memoBody(body, m) {
    body.append(mbtn(tx("markTime"), "", markNow, { icon: "clock", k: "memo-mark" }));
    const row = el("div", "mz-row");
    const text = input("text", meet.memoText, tx("memoPh"), (v) => { meet.memoText = v; }, { max: 500, k: "memo-text", aria: tx("memoField") });
    text.classList.add("mz-grow");
    text.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        saveMemo();
      }
    });
    const wrap = field(tx("memoField"), text);
    wrap.classList.add("mz-grow");
    row.append(wrap, mbtn(tx("save"), "", saveMemo, { k: "memo-save" }));
    body.append(row);
    const notes = (m.notes || []).slice().sort((a, b) => b.at - a.at);
    const list = el("ul", "mz-list");
    for (const n of notes) {
      const li = el("li");
      li.append(el("span", "mz-at", hhmm(n.at)), el("span", "mz-text", n.text || tx("markLine", noteMin(m, n)) + markCard(m, n)));
      li.append(mbtn("", "mz-icon", () => removeNote(n.id), { icon: "trash", aria: tx("noteDel", hhmm(n.at)), k: "note-rm-" + n.id }));
      list.append(li);
    }
    if (!notes.length) body.append(el("p", "mz-sub", tx("noMemos")));
    body.append(list);
  }

  // " · <card>" for a mark the user tied to a card.
  function markCard(m, n) {
    const card = n.card !== null && n.card !== undefined ? (m.cards || [])[n.card] : null;
    return card ? " · " + card.text : "";
  }

  // Saves a note: the time and the text only (a mark is no longer tied to the card on screen).
  // The promise gives the note the daemon stored (its id is what undo removes).
  function addNote(text) {
    const m = meet.m;
    const params = { id: m.id };
    if (text) params.text = text;
    return rpc("zephyr.meeting_note", params).then((got) => {
      // The meeting may have been read again meanwhile: add it to the one on screen.
      const cur = meet.m;
      if (cur && cur.id === m.id && !(cur.notes || []).some((n) => n.id === got.note.id)) {
        cur.notes = (cur.notes || []).concat([got.note]);
      }
      return got.note;
    });
  }

  // Undo waits for a save still on its way, then removes exactly the note it stored.
  function undoOf(saving) {
    return async () => {
      const note = await saving.catch(() => null);
      if (note) removeNote(note.id);
    };
  }

  // A quick label for a mark: the daemon gives the same note (its time kept) that text.
  function labelOf(saving, label) {
    return async () => {
      const note = await saving.catch(() => null);
      const m = meet.m;
      if (!note || !m) return;
      try {
        const got = await rpc("zephyr.meeting_note", { id: m.id, note_id: note.id, text: label });
        const cur = meet.m;
        if (cur && cur.id === m.id) cur.notes = (cur.notes || []).map((n) => (n.id === note.id ? got.note : n));
        // Labelled on the wrap-up, the daemon relabels its summary line: read it again.
        if (cur && cur.id === m.id && cur.phase === "wrap") {
          meet.m = await rpc("zephyr.meeting_get", { id: m.id });
        }
        toast(tx("memoSaved", hhmm(note.at)) + " · " + label);
        mrender();
      } catch (error) {
        failed(error, tx("memoFail"));
      }
    };
  }

  async function markNow() {
    // A second tap within a moment is the same mark.
    if (Date.now() - meet.lastMark < MARK_GAP_MS) {
      toast(tx("justMarked"));
      return;
    }
    meet.lastMark = Date.now();
    if (meet.hint) closeHint(); // (12) ★ closes the hint
    const saving = addNote("");
    toast(tx("marked", hhmm(now())), undoOf(saving),
      [[tx("lblMissed"), labelOf(saving, tx("lblMissed"))], [tx("lblFollow"), labelOf(saving, tx("lblFollow"))]]);
    try {
      await saving;
      mrender();
    } catch (error) {
      meet.lastMark = 0;
      failed(error, tx("markFail"));
    }
  }

  async function saveMemo() {
    const text = meet.memoText.trim();
    if (!text) {
      toast(tx("markOnly"));
      return;
    }
    const saving = addNote(text);
    meet.memoText = "";
    toast(tx("memoSaved", hhmm(now())), undoOf(saving));
    try {
      await saving;
      mrender();
    } catch (error) {
      meet.memoText = meet.memoText || text;
      mrender();
      failed(error, tx("memoFail"));
    }
  }

  async function removeNote(noteId) {
    const id = meet.m && meet.m.id;
    if (!id) return;
    try {
      await rpc("zephyr.meeting_note_rm", { id, note_id: noteId });
      const cur = meet.m;
      if (cur && cur.id === id) cur.notes = (cur.notes || []).filter((n) => n.id !== noteId);
      toast(tx("deleted"));
      mrender();
    } catch (error) {
      // Already gone (a second undo) is what was asked.
      if (error && error.code === -32000) {
        const cur = meet.m;
        if (cur && cur.id === id) cur.notes = (cur.notes || []).filter((n) => n.id !== noteId);
        mrender();
        return;
      }
      failed(error, tx("deleteFail"));
    }
  }

  async function endMeeting() {
    try {
      const m = await rpc("zephyr.meeting_end", { id: meet.m.id });
      enter(m);
    } catch (error) {
      failed(error, tx("endFail"));
    }
  }

  // The clock and its tone, and the break reminder of 편의 지원 (every 20 minutes, never after
  // the planned end).
  // The live meeting on screen is read again on each tick: the HUD or the phone may have moved it.
  // Not under someone's typing (a redraw would break a syllable being composed).
  async function follow() {
    const m = meet.m;
    const typing = () => /^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || "");
    if (document.hidden || typing()) return;
    let got;
    try {
      got = await rpc("zephyr.meeting_get", { id: m.id });
    } catch (error) {
      if (error && error.code === -32000 && meet.m === m) loadMeeting(); // deleted elsewhere
      return; // else the next tick, or the reconnect, reads it
    }
    if (meet.m !== m || typing() || JSON.stringify(got) === JSON.stringify(m)) return;
    if (got.phase !== "live") return enter(got);
    // Only a rung opened elsewhere: "from the start" here stays at the start.
    if (got.kind === "coding" && (got.rungs || 0) > (m.rungs || 0)) meet.rung = got.rungs;
    meet.m = got;
    if (meet.hint && ((meet.hint.src === "ladder" && !got.assist) || (meet.hint.src === "accom" && !got.accom))) closeHint();
    if (!got.accom) meet.readAid = false;
    mrender();
  }

  function meetingTick() {
    const m = meet.m;
    if (!m || m.phase !== "live" || $("meeting").hidden) return;
    follow();
    const s = timeState(m);
    for (const t of meet.times) {
      t.textContent = s.text;
      t.className = "mz-time" + (s.cls ? " " + s.cls : "");
    }
    if (flags(m).accom && !overPlan(m)) {
      const n = Math.floor(elapsed(m) / BREAK_SECS);
      if (n > meet.breaks) {
        meet.breaks = n;
        toast(tx("breakToast"));
        showHint(restHint(), true);
      }
    }
  }

  // ---- meeting: wrap ----

  function wrapOf(m) {
    const w = m.wrap || {};
    w.summary = w.summary || [];
    w.actions = w.actions || [];
    w.draft = w.draft || { to: "", subject: "", body: "" };
    w.step = w.step || 1;
    m.wrap = w;
    return w;
  }

  // Autosaves the wrap a moment after the last change.
  function saveWrapSoon() {
    clearTimeout(meet.saveT);
    meet.saved = tx("saving");
    setSaved();
    meet.saveT = setTimeout(saveWrap, 800);
  }

  async function saveWrap() {
    clearTimeout(meet.saveT);
    const m = meet.m;
    if (!m || m.phase !== "wrap") return true;
    const w = wrapOf(m);
    try {
      await rpc("zephyr.meeting_wrap", {
        id: m.id, summary: w.summary, actions: w.actions, draft: w.draft, step: w.step,
      });
      meet.saved = tx("saved");
      setSaved();
      return true;
    } catch (error) {
      meet.saved = tx("notSaved");
      setSaved();
      failed(error, tx("wrapSaveFail"));
      return false;
    }
  }

  function setSaved() {
    const node = $("meeting").querySelector(".mz-saved");
    if (node) node.textContent = meet.saved;
  }

  // Saves, then back to the list with "저장됨" (13).
  async function later() {
    const mail = meet.m && wrapOf(meet.m).mail;
    const text = tx(mail ? "saved" : "savedToList"); // the second says nothing was sent
    if (await saveWrap()) {
      toList();
      toast(text);
    }
  }

  function goStep(n) {
    wrapOf(meet.m).step = n;
    saveWrapSoon();
    mrender();
  }

  // "다시 이어가기": for 30 minutes after the end, the meeting can go back to live (8).
  const canResume = (m) => !!m.ended && now() - m.ended <= RESUME_SECS;

  async function resume() {
    const m = meet.m;
    try {
      await saveWrap();
      const got = await rpc("zephyr.meeting_resume", { id: m.id });
      enter(got);
      toast(tx("resumed"));
    } catch (error) {
      failed(error, tx("resumeFail"));
    }
  }

  function drawWrap(box, m) {
    const f = flags(m);
    const w = wrapOf(m);
    const sheet = el("section", "mz-sheet");
    const what = f.iv ? tx("TITLE_WORD").interview : (builtIn(m) && m.problem.title) || tx("TITLE_WORD").coding;
    const title = f.chat ? tx("wrapChat", m.title) : tx("lookBack", tx(f.practice ? "practice" : "real"), what);
    sheet.setAttribute("aria-label", title);
    const head = el("div", "mz-row");
    head.append(el("h2", "mz-grow", title));
    if (!f.chat) head.append(badge(m)); // 연습 or 실전, with no switch: they are off from the end
    head.append(mbtn("", "mz-icon", later, { icon: "close", aria: tx("wrapClose"), k: "wrap-close" }));
    sheet.append(head);
    if (canResume(m)) {
      const row = el("div", "mz-row");
      row.append(mbtn(tx("resume"), "mz-cap", resume, { icon: "back", k: "resume" }), el("span", "mz-sub mz-grow", tx("resumeSub")));
      sheet.append(row);
    }
    if (f.chat) {
      const steps = el("ol", "mz-steps");
      steps.setAttribute("aria-label", tx("stepsAria"));
      tx("steps").forEach((label, i) => {
        const li = el("li", "", label);
        if (w.step === i + 1) li.setAttribute("aria-current", "step");
        steps.append(li);
      });
      sheet.append(steps);
      if (w.step === 1) {
        wrapPromise(sheet, w);
        wrapSummary(sheet, w, tx("sumQ"));
      }
      else if (w.step === 2) wrapActions(sheet, w);
      else wrapDraft(sheet, m, w);
    } else {
      wrapReview(sheet, m, w, f);
    }
    sheet.append(el("p", "mz-saved", meet.saved));
    sheet.append(el("p", "mz-sub", tx(f.chat ? "nothingSentChat" : "nothingSent")));
    box.append(sheet);
    box.append(deleteRow());
  }

  // A summary line the daemon made from a mark with no words and no card.
  function bareMark(line) {
    return /^\d+ min · ★ mark$|^\d+분 · ★ 표시$/.test(String(line || "").trim());
  }

  // Asked first, right after the call: the one thing gone by tomorrow. It is a to-do like the rest.
  function wrapPromise(sheet, w) {
    if (!w.actions.includes(meet.promise)) meet.promise = null;
    sheet.append(field(tx("promiseQ"), input("text", meet.promise ? meet.promise.text : "", tx("promisePh"), (v) => {
      if (!meet.promise && v.trim()) w.actions.push((meet.promise = { text: "", due: "", on: true }));
      if (!meet.promise) return;
      meet.promise.text = v;
      if (!v.trim()) {
        w.actions.splice(w.actions.indexOf(meet.promise), 1);
        meet.promise = null;
      }
      saveWrapSoon();
    }, { max: 500, k: "promise" })), el("p", "mz-sub", tx("promiseSub")));
  }

  // The stage of a coding practice that took the longest, from the HUD's notes of each change:
  // `{stage, min}`, or null when it was used without the HUD or none took 3 minutes.
  function longestStage(m) {
    const took = {};
    (m.stages || []).forEach((s, i) => {
      const end = m.stages[i + 1] ? m.stages[i + 1].at : m.ended || now();
      took[s.stage] = (took[s.stage] || 0) + Math.max(0, end - s.at);
    });
    const [stage, secs] = Object.entries(took).sort((a, b) => b[1] - a[1])[0] || [];
    return secs >= 180 ? { stage, min: Math.floor(secs / 60) } : null;
  }

  // An interview practice: the stories marked while they were told, else all, to pick the one to
  // go over again.
  function againPick(m, next) {
    const story = (i) => m.cards && m.cards[i] && catOf(m.cards[i]) === "main";
    const marked = [...new Set((m.notes || []).filter((n) => !(n.text || "").trim() && story(n.card)).map((n) => n.card))];
    const from = (marked.length ? marked : (m.cards || []).map((c, i) => i).filter(story)).slice(0, 3);
    if (!from.length) return null;
    const row = el("div", "mz-row");
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", tx("againPick"));
    row.append(el("span", "mz-sub", tx("againPick")));
    for (const i of from) {
      const c = m.cards[i];
      const name = (c.kw || c.text.split(/[/:.,;?!]/)[0]).trim().slice(0, 40);
      const text = tx("again", name);
      row.append(mbtn(name, "mz-cap", () => { next.text = text; saveWrapSoon(); mrender(); }, { pressed: next.text === text, k: "again-" + i }));
    }
    return row;
  }

  function wrapSummary(sheet, w, heading) {
    sheet.append(el("h3", "", heading));
    if (!w.summary.length) sheet.append(el("p", "mz-sub", tx("sumEmpty")));
    // A line that is only a mark ("0 min · ★ mark") says nothing yet: dimmed, with one line on
    // what to do and a button that removes them all.
    const bare = w.summary.map((line, i) => (bareMark(line) ? i : -1)).filter((i) => i >= 0);
    if (bare.length) {
      const row = el("div", "mz-row mz-bare-note");
      row.append(el("span", "mz-sub", tx("bareMarks", bare.length)), mbtn(tx("bareDel", bare.length), "mz-cap", () => {
        w.summary = w.summary.filter((line) => !bareMark(line));
        saveWrapSoon();
        mrender();
      }, { k: "sum-bare-rm" }));
      sheet.append(row);
    }
    const list = el("ul", "mz-rows");
    w.summary.forEach((line, i) => {
      const li = el("li", "mz-cardrow" + (bareMark(line) ? " mz-bare" : ""));
      const text = input("text", line, "", (v) => { w.summary[i] = v; li.classList.toggle("mz-bare", bareMark(v)); saveWrapSoon(); }, { max: 560, k: "sum-" + i, aria: tx("sumAria", i + 1) });
      text.classList.add("mz-text-in");
      li.append(text, mbtn("", "mz-icon", () => { w.summary.splice(i, 1); saveWrapSoon(); mrender(); }, { icon: "trash", aria: tx("sumDel", i + 1), k: "sum-rm-" + i }));
      list.append(li);
    });
    sheet.append(list);
    sheet.append(mbtn(tx("addLine"), "", () => {
      w.summary.push("");
      mrender();
      const again = $("meeting").querySelector('[data-k="sum-' + (w.summary.length - 1) + '"]');
      if (again) again.focus();
    }, { k: "sum-add" }));
    if (meet.m.kind === "chat") {
      const foot = el("div", "mz-foot");
      foot.append(mbtn(tx("saveToList"), "", later, { k: "later" }), mbtn(tx("looksRight"), "mz-primary", () => goStep(2), { k: "to2" }));
      sheet.append(foot);
    }
  }

  function wrapActions(sheet, w) {
    sheet.append(el("h3", "", tx("todos")));
    sheet.append(el("p", "mz-sub", tx("todoCap")));
    if (!w.actions.length) sheet.append(el("p", "mz-sub", tx("noTodos")));
    w.actions.forEach((a, i) => {
      const row = el("div", "mz-cardrow");
      const box = el("input");
      box.type = "checkbox";
      box.checked = a.on !== false;
      box.dataset.k = "act-on-" + i;
      box.setAttribute("aria-label", tx("todoOn", i + 1));
      box.addEventListener("change", () => { a.on = box.checked; saveWrapSoon(); });
      const text = input("text", a.text, tx("todoPh"), (v) => { a.text = v; saveWrapSoon(); }, { max: 500, k: "act-" + i, aria: tx("todoAria", i + 1) });
      text.classList.add("mz-text-in");
      const due = input("text", a.due, tx("duePh"), (v) => { a.due = v; saveWrapSoon(); }, { max: 40, k: "due-" + i, aria: tx("dueAria", i + 1) });
      due.classList.add("mz-kw-in");
      row.append(box, text, due, mbtn("", "mz-icon", () => { w.actions.splice(i, 1); saveWrapSoon(); mrender(); }, { icon: "trash", aria: tx("todoDel", i + 1), k: "act-rm-" + i }));
      sheet.append(row);
    });
    sheet.append(mbtn(tx("addTodo"), "", () => {
      w.actions.push({ text: "", due: "", on: true });
      mrender();
      const again = $("meeting").querySelector('[data-k="act-' + (w.actions.length - 1) + '"]');
      if (again) again.focus();
    }, { disabled: w.actions.length >= 3, k: "act-add" }));
    const foot = el("div", "mz-foot");
    foot.append(mbtn(tx("back"), "", () => goStep(1), { icon: "back", k: "to1" }), mbtn(tx("next"), "mz-primary", () => goStep(3), { k: "to3" }));
    sheet.append(foot);
  }

  function mailto(d) {
    const q = [];
    if (d.subject) q.push("subject=" + encodeURIComponent(d.subject));
    if (d.body) q.push("body=" + encodeURIComponent(d.body));
    return "mailto:" + encodeURIComponent((d.to || "").trim()).replace(/%40/g, "@") + (q.length ? "?" + q.join("&") : "");
  }

  function wrapDraft(sheet, m, w) {
    const d = w.draft;
    sheet.append(el("h3", "", tx("draftTo", m.person)));
    const link = el("a", "mz-link", tx("openMail"));
    const refresh = () => { link.href = mailto(d); };
    sheet.append(field(tx("to"), input("email", d.to, tx("toPh"), (v) => { d.to = v; refresh(); saveWrapSoon(); }, { max: 200, k: "to" })));
    sheet.append(field(tx("subject"), input("text", d.subject, "", (v) => { d.subject = v; refresh(); saveWrapSoon(); }, { max: 200, k: "subject" })));
    sheet.append(field(tx("draft"), input("textarea", d.body, "", (v) => { d.body = v; refresh(); saveWrapSoon(); }, { rows: 8, max: 16000, k: "body" })));
    refresh();
    const mail = w.mail;
    // What went is the record, and what is asked about or signed stays as it is shown.
    if ((mail && mail.state === "sent") || meet.confirmSend || meet.sending === m.id) {
      for (const node of sheet.querySelectorAll('[data-k="to"], [data-k="subject"], [data-k="body"]')) node.readOnly = true;
    }
    if (mail && mail.state === "sent") {
      const row = el("div", "mz-row");
      row.append(mbtn(tx("back"), "", () => goStep(2), { icon: "back", k: "to2b" }), el("p", "mz-sub mz-grow", tx("sentTo", mail.to, hhmm(mail.at))),
        mbtn(tx("saveToList"), "mz-primary", later, { k: "later" }));
      sheet.append(row);
      return;
    }
    if (mail && mail.state === "unsure") sheet.append(el("p", "mz-sub mz-warn", tx("sendUnsure")));
    link.dataset.k = "mail";
    link.addEventListener("click", () => saveWrap());
    if (meet.sending === m.id) {
      sheet.append(el("p", "mz-sub", tx("sending")));
      return;
    }
    if (meet.confirmSend) {
      const ask = el("div", "mz-row");
      ask.setAttribute("role", "group");
      ask.setAttribute("aria-label", tx("sendAria"));
      ask.append(el("span", "mz-grow", tx("sendQ", d.to.trim())),
        mbtn(tx("cancel"), "", () => { meet.confirmSend = false; mrender(); }, { k: "send-no" }),
        mbtn(tx("sendYes"), "mz-primary", () => sendMail(m), { k: "send-yes" }));
      sheet.append(ask);
      return;
    }
    const foot = el("div", "mz-row");
    foot.append(mbtn(tx("back"), "", () => goStep(2), { icon: "back", k: "to2b" }), el("span", "mz-grow"),
      mbtn(tx("saveToList"), "", later, { k: "later" }), mbtn(tx("copy"), "", () => copyText((d.subject ? d.subject + "\n\n" : "") + d.body), { k: "copy" }), link,
      mbtn(tx("send"), "mz-primary", () => {
        // An empty or misspelt address is the field's to say, before anything is signed.
        const to = sheet.querySelector('[data-k="to"]');
        if (!d.to.trim() || !to.checkValidity()) {
          to.focus();
          to.reportValidity();
          if (!d.to.trim()) toast(tx("toPh"));
          return;
        }
        meet.confirmSend = true;
        mrender();
      }, { k: "send" }));
    sheet.append(foot);
    sheet.append(el("p", "mz-sub", tx("mailNote")));
  }

  // Sends the follow-up: saved, read back as the daemon keeps it, signed over exactly that
  // recipient, subject and text (`meeting::mail_digest`), then sent by the daemon.
  async function sendMail(m) {
    const same = () => meet.m && meet.m.id === m.id;
    meet.confirmSend = false;
    meet.sending = m.id;
    mrender();
    let note = "";
    try {
      if (!(await saveWrap())) return;
      const d = wrapOf(m).draft;
      Object.assign(d, (await rpc("zephyr.meeting_get", { id: m.id })).wrap.draft);
      if (same()) mrender();
      const hash = await sha256hex([d.to, d.subject, d.body].join("\n"));
      const signed = await sign({ op: "mail", id: m.id, mail_sha256: hash });
      const done = await rpc("zephyr.meeting_send", Object.assign({ id: m.id }, signed));
      if (same()) meet.m = done.meeting;
      if (done.outcome === "sent") note = tx("sentTo", d.to, hhmm(done.meeting.wrap.mail.at));
      else note = done.outcome === "unsure" ? tx("sendUnsure") : tx("sendFail", done.why);
    } catch (error) {
      note = tx("sendFail", said(error));
    } finally {
      meet.sending = null;
      if (same()) mrender();
      if (note) toast(note);
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast(tx("copied"));
    } catch (_) {
      const area = $("meeting").querySelector('[data-k="body"]');
      if (area) {
        area.focus();
        area.select();
      }
      toast(tx("copyFail"));
    }
  }

  // Interview and coding: a look back, never a verdict. Time is "N분 사용 (계획 M분)".
  function wrapReview(sheet, m, w, f) {
    const took = Math.floor(elapsed(m) / 60); // as the live timer counted it
    const facts = el("ul", "mz-facts");
    const rows = [[tx("timeUsed"), tx("usedOfPlan", took, m.minutes)]];
    if (f.practice) rows.push([tx("hintsOpened"), tx("rungsN", m.rungs || 0, rungMax(m))]);
    else rows.push([tx("hints"), tx("wasOff")]);
    if (f.code && f.practice && builtIn(m)) rows.push([tx("answerCode"), tx((m.rungs || 0) >= rungMax(m) ? "seen" : "notSeen")]);
    const slow = f.code && f.practice ? longestStage(m) : null;
    if (slow) rows.push([tx("longest"), tx("stageTook", slow.stage, slow.min)]);
    const n = reqCount(m);
    if (f.code && n > 0) rows.push([tx("reqsChecked"), (m.reqs_done || []).length + "/" + n]);
    const marks = (m.notes || []).filter((x) => !(x.text || "").trim()).length;
    if (marks) rows.push([tx("marksN"), String(marks)]);
    for (const [k, v] of rows) {
      const li = el("li");
      li.append(el("span", "mz-sub", k), el("span", "", v));
      facts.append(li);
    }
    sheet.append(facts);
    if (f.real) sheet.append(el("p", "mz-sub", tx(f.iv ? "realWrapSubIv" : "realWrapSubCode")));
    wrapSummary(sheet, w, tx(f.real ? "oneLine" : "myNotes"));
    if (!w.actions.length) {
      const saw = f.code && f.practice && (m.rungs || 0) >= rungMax(m);
      w.actions.push({ text: slow ? tx("STAGE_NEXT")[slow.stage] : saw ? tx("retryNoHints") : "", due: "", on: true });
    }
    const next = w.actions[0];
    const ph = f.iv ? (f.real ? "nextOnePhIvReal" : "nextOnePhIv") : f.real ? "nextOnePhCodeReal" : "nextOnePh";
    const pick = f.iv && f.practice ? againPick(m, next) : null;
    if (pick) sheet.append(pick);
    sheet.append(field(tx("nextOne"), input("text", next.text, tx(ph), (v) => { next.text = v; saveWrapSoon(); }, { max: 500, k: "next-one" })));
    const foot = el("div", "mz-foot");
    foot.append(el("span", "mz-grow"), mbtn(tx("saveToList"), "mz-primary", later, { k: "save-review" }));
    sheet.append(foot);
  }

  // ---- meeting: deleting ----

  function deleteRow() {
    const row = el("div", "mz-row");
    if (!meet.confirmDel) {
      row.append(mbtn(tx("del"), "mz-quiet mz-danger", () => { meet.confirmDel = true; mrender(); }, { icon: "trash", k: "del" }));
      return row;
    }
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", tx("delAria"));
    row.append(el("span", "mz-grow", tx("delQ")));
    row.append(mbtn(tx("cancel"), "", () => { meet.confirmDel = false; mrender(); }, { k: "del-no" }));
    row.append(mbtn(tx("delYes"), "mz-cap mz-destroy", deleteMeeting, { icon: "trash", k: "del-yes" }));
    return row;
  }

  async function deleteMeeting() {
    const id = (meet.m && meet.m.id) || (meet.d && meet.d.id);
    if (!id) return toList();
    try {
      await rpc("zephyr.meeting_delete", { id });
      if (meet.live && meet.live.id === id) meet.live = null;
      clearTimeout(meet.saveT);
      const text = tx("delDone");
      toList();
      toast(text);
    } catch (error) {
      failed(error, tx("deleteFail"));
    }
  }

  // ---- meeting: keys and wiring ----

  // Space is 막혔어 only while focus rests on the page itself: never on a control, where Space
  // presses, ticks or types.
  function onControl(target) {
    if (!target || !target.matches || target === document.body) return false;
    return target.matches("button, a[href], input, select, textarea, summary, [contenteditable], [contenteditable] *, [role], [tabindex]:not([tabindex='-1'])");
  }

  function wireMeeting() {
    const t = el("div");
    t.id = "mz-toast";
    t.setAttribute("role", "status");
    t.setAttribute("lang", "en");
    document.body.append(t);
    matchMedia("(pointer: coarse)").addEventListener("change", (event) => {
      meet.phone = event.matches;
      mrender();
    });
    document.addEventListener("keydown", (event) => {
      const m = meet.m;
      if (!m || m.phase !== "live" || $("meeting").hidden || $("app").hidden) return;
      if ($("sheet").open) return;
      // Option changes the key's character on a Mac, so the key's place is read.
      if (event.altKey && event.shiftKey && event.code === "KeyG") {
        event.preventDefault();
        toggleOverlay();
      } else if (event.key === "Escape" && meet.confirmEnd) {
        event.preventDefault();
        keepGoing(meet.confirmEnd);
      } else if (event.key === "Escape" && meet.confirmReset) {
        event.preventDefault();
        keepClock();
      } else if (event.key === "Escape" && meet.overlay) {
        event.preventDefault();
        toggleOverlay();
      } else if (event.key === " " && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !onControl(event.target)) {
        event.preventDefault();
        if (!event.repeat) press();
      }
    });
    setInterval(meetingTick, 5000);
  }

  // A reconnect reads the open meeting again (one client a meeting; no pushes in M0).
  function meetingOnline() {
    if (meet.home) {
      meet.home = false;
      showScreen("meeting");
      return;
    }
    if (meet.want) {
      const id = meet.want;
      showScreen("meeting");
      openMeeting(id).then(() => {
        meet.want = null;
        syncHash();
      });
      return;
    }
    if (meet.m && !$("meeting").hidden) loadMeeting();
    else checkLive(); // no meeting view open: is one live somewhere (another device)?
  }

  const loaders = {
    settings: loadSettings,
    facts: loadFacts,
    vault: loadVault,
    goals: loadGoals,
    devices: loadDevices,
    meeting: loadMeeting,
  };

  function showScreen(name) {
    for (const screen of document.querySelectorAll(".screen")) screen.hidden = screen.id !== name;
    $("screens").hidden = true;
    if (name !== "meeting") meet.want = null;
    syncHash();
    if (loaders[name]) loaders[name]();
    liveBar();
  }

  function wire() {
    $("signin-go").addEventListener("click", signIn);
    $("enrol-go").addEventListener("click", enrol);
    $("send").addEventListener("click", sendDraft);
    $("attach").addEventListener("click", () => $("attach-file").click());
    $("attach-file").addEventListener("change", attachFiles);
    $("draft").addEventListener("keydown", (event) => {
      // A phone's keyboard has no Shift+Enter: there Enter is a new line and Send sends.
      const touch = matchMedia("(pointer: coarse)").matches;
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !touch) {
        event.preventDefault();
        sendDraft();
      }
    });
    $("stop").addEventListener("click", () => {
      rpc("send", { sessionId: "main", command: { type: "abort" } }).catch((error) => addNotice(said(error)));
    });
    $("queue-back").addEventListener("click", takeBack);
    $("menu").addEventListener("click", () => {
      $("screens").hidden = !$("screens").hidden;
    });
    for (const button of document.querySelectorAll("#screens [data-screen]")) {
      button.addEventListener("click", () => showScreen(button.dataset.screen));
    }
    // The drawer opens on Approvals when something waits.
    const drawer = () => openDrawer(state.snapshot && state.snapshot.proposals > 0 ? "approvals" : "upcoming");
    $("status").addEventListener("click", drawer);
    $("waiting").addEventListener("click", () => openDrawer("approvals"));
    $("drawer-close").addEventListener("click", () => {
      $("drawer").hidden = true;
    });
    for (const button of document.querySelectorAll("#drawer [data-tab]")) {
      button.addEventListener("click", () => openDrawer(button.dataset.tab));
    }
    $("sheet-ok").addEventListener("click", () => decide("ok"));
    $("sheet-once").addEventListener("click", () => decide("once"));
    $("sheet-no").addEventListener("click", () => decide("no"));
    $("sheet-cancel").addEventListener("click", () => decide("cancel"));
    $("sheet-close").addEventListener("click", () => $("sheet").close());
    $("sheet").addEventListener("close", () => {
      state.sheet = null;
    });
    $("goal-add").addEventListener("click", addGoal);
    $("push-on").addEventListener("click", pushOn);
    $("push-off").addEventListener("click", () => unsubscribe().then(loadDevices, loadDevices));
    $("signout").addEventListener("click", signOut);
    wireDesktop();
    wireMeeting();
  }

  function boot() {
    wire();
    // `#enrol=CODE` fills the code and leaves the address bar; `#held/ID` opens that card.
    const hash = location.hash;
    if (hash.startsWith("#enrol=")) {
      $("enrol-code").value = decodeURIComponent(hash.slice(7));
      $("enrol").open = true;
      history.replaceState(null, "", "/");
    } else if (hash.startsWith("#held/")) {
      state.held = Number(hash.slice(6)) || null;
      history.replaceState(null, "", "/");
    } else if (hash.startsWith("#meeting/")) {
      // Kept in the address: opened again once connected.
      meet.want = Number(hash.slice(9)) || null;
    } else if (hash === "#meeting") {
      meet.home = true; // the desktop HUD (hud/) starts at the meetings
    }
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => null);
      navigator.serviceWorker.addEventListener("message", (event) => {
        if (event.data && event.data.held) {
          state.held = Number(event.data.held) || null;
          loadProposals();
        }
      });
    }
    connect();
  }

  boot();
})();
