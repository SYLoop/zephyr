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

  const KIND = { chat: "커피챗 · 회의", interview: "면접", coding: "코딩테스트" };
  const KIND_SUB = { chat: "상대와 할 말을 큐카드로", interview: "내 이야기 카드와 연습", coding: "연습 문제와 단계 힌트" };
  const PHASE = { prep: "준비 중", live: "진행 중", wrap: "정리" };
  const LANG = [["ko", "한국어"], ["en", "영어"], ["mix", "섞어서"]];
  const LABEL_ASSIST = "연습 모드 · 답·힌트 켜짐 · 같이 보는 사람에게도 보여요";
  const LABEL_ACCOM = "편의 지원 모드 · 감독관 허락 · 답·힌트 없음";
  const CONSENT = "○ 내 메모만";
  const LISTEN_OFF = "○ 듣기 꺼짐";
  const ACCOM_OFF = "편의 지원 모드 · 감독관이 허락했을 때만 켜세요";
  const ASSIST_OFF = "답·힌트 꺼짐";
  const TITLE_WORD = { chat: "커피챗", interview: "면접", coding: "코딩테스트" };
  const MARK_GAP_MS = 1500;
  const NO_ASSIST_IN_REAL = "실전에서는 답·힌트를 켤 수 없어요.";
  const NO_ACCOM_IN_PRACTICE = "편의 지원은 실전용이에요. 연습에서는 답·힌트 스위치를 써요.";
  const FADE_MS = 20000;
  const BREAK_SECS = 20 * 60;
  const RUNG = ["살짝", "힌트", "답"];

  const meet = {
    list: null,
    m: null, // the open Meeting, as the daemon last returned it
    problems: null,
    d: null, // the prep draft
    step: 0,
    hint: null, // {src, label, pre, kw, post, code, basis}
    basis: false,
    faded: false,
    chip: "next",
    rung: 0, // the ladder rung on screen for this card or problem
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
    readAid: false,
    phone: matchMedia("(pointer: coarse)").matches,
    breaks: 0,
    confirmDel: false,
    confirmEnd: null, // the data-k of the end button asking "회의를 끝낼까요?"
    live: null, // a live meeting's list row, for the banner on every screen
    saved: "",
    fadeT: null,
    toastT: null,
    saveT: null,
    times: [],
  };

  // ---- meeting: small helpers ----

  const now = () => Math.floor(Date.now() / 1000);
  const hhmm = (unix) => new Date(unix * 1000).toTimeString().slice(0, 5);

  // "12월 11일 (금) 오후 5:03"; `noTime` leaves the time out.
  function kdate(unix, noTime) {
    const t = new Date(unix * 1000);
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

  function elapsed(m) {
    if (!m.started) return 0;
    return Math.max(0, (m.ended || now()) - m.started);
  }

  function timeText(m) {
    const min = Math.floor(elapsed(m) / 60);
    if (m.kind === "coding") {
      const left = (m.minutes || 0) - min;
      return left >= 0 ? "남은 " + left + "분" : -left + "분 넘음";
    }
    return min + " / " + (m.minutes || 0) + "분";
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

  function toast(text, undo) {
    const box = $("mz-toast");
    clearTimeout(meet.toastT);
    box.replaceChildren(el("span", "", text));
    if (undo) box.append(mbtn("되돌리기", "", () => { box.replaceChildren(); undo(); }));
    meet.toastT = setTimeout(() => box.replaceChildren(), undo ? 6000 : 2800);
  }

  // The daemon's reasons are short English; the screen says its own Korean.
  function failed(error, text) {
    const offline = !state.ws || state.ws.readyState !== WebSocket.OPEN;
    toast(offline ? "연결이 끊겼어요. 다시 이어지면 눌러 주세요." : text || "잘 안 됐어요. 다시 눌러 주세요.");
    return error;
  }

  // ---- meeting: drawing ----

  function mrender() {
    const root = $("meeting");
    if (!root || root.hidden) return;
    const active = document.activeElement;
    const key = active && active.dataset ? active.dataset.k : null;
    meet.times = [];
    const box = el("div", "mz-root" + (meet.phone && meet.m && meet.m.phase === "live" ? " phone" : ""));
    const m = meet.m;
    syncHash();
    if (!m) drawList(box);
    else if (m.phase === "prep") drawPrep(box, m);
    else if (m.phase === "live") drawLive(box, m);
    else drawWrap(box, m);
    const nodes = [box];
    if (m && m.phase === "live" && meet.overlay) nodes.push(drawOverlay(m));
    root.replaceChildren(...nodes);
    if (key) {
      const again = root.querySelector('[data-k="' + key + '"]');
      if (again) again.focus();
    }
    liveBar();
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
    const b = el("button", "");
    b.type = "button";
    b.append(el("span", "mz-live-dot"), el("span", "mz-live-text", "진행 중인 회의 · " + (it.title || KIND[it.kind])), el("span", "mz-live-open", "열기"));
    b.setAttribute("aria-label", "진행 중인 회의 " + (it.title || KIND[it.kind]) + " 열기");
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
    if (m.assist) row.append(pill("assist", LABEL_ASSIST));
    if (m.accom) row.append(pill("accom", LABEL_ACCOM));
    // Chat says "내 메모만" on its badge; here a neutral note that nothing listens, never a
    // colour that reads against "답·힌트 켜짐" or "편의 지원 모드".
    if (m.kind !== "chat") row.append(pill("off", LISTEN_OFF));
    return row;
  }

  // ---- meeting: the list ----

  async function loadMeeting() {
    if (meet.m) {
      try {
        meet.m = await rpc("zephyr.meeting_get", { id: meet.m.id });
        trackLive(meet.m);
      } catch (error) {
        if (error && error.code === -32000) meet.m = null;
      }
      if (meet.m && meet.m.phase === "prep" && !meet.d) startDraft(meet.m);
      // A ladder hint stays only if the meeting read again still has assist on.
      if (meet.hint && meet.hint.src === "ladder" && !(meet.m && meet.m.phase === "live" && meet.m.assist)) closeHint();
      mrender();
      if (meet.m) return;
    }
    mrender();
    try {
      meet.list = (await rpc("zephyr.meeting_list", {})).meetings || [];
      noteLive(meet.list);
    } catch (error) {
      failed(error, "회의 목록을 못 읽었어요.");
      meet.list = meet.list || [];
    }
    mrender();
  }

  function drawList(box) {
    const head = el("div", "mz-row");
    head.append(el("h2", "mz-grow", "회의"), mbtn("새로 준비", "mz-primary", newMeeting, { k: "new" }));
    box.append(head);
    box.append(el("p", "mz-sub", "소리를 듣지 않고, 아무것도 보내지 않아요. 내가 쓴 카드와 메모만 써요."));
    box.append(mswitch("폰 리모컨 화면", meet.phone, "wide", () => {
      meet.phone = !meet.phone;
      mrender();
    }, "phone", "큰 막혔어 버튼을 아래에 둬요. 폰에서는 저절로 켜져요."));
    if (meet.list === null) {
      box.append(el("p", "mz-sub", "읽는 중…"));
      return;
    }
    if (!meet.list.length) {
      box.append(el("p", "mz-sub", "아직 회의가 없어요. 새로 준비를 눌러 시작해요."));
      return;
    }
    const rows = el("ul", "mz-rows");
    const empty = meet.list.filter(emptyPrep);
    for (const it of meet.list.filter((x) => !emptyPrep(x)).concat(empty)) {
      const li = el("li");
      const b = mbtn("", "mz-rowbtn", () => openMeeting(it.id), { k: "m" + it.id });
      b.append(el("span", "mz-card-title mz-grow", it.title || KIND[it.kind]));
      const play = it.play === "real" ? " · 실전" : it.play === "practice" ? " · 연습" : "";
      const phase = emptyPrep(it) ? "빈 준비" : PHASE[it.phase];
      b.append(el("span", "mz-sub", KIND[it.kind] + play + " · " + phase + " · " + kdate(it.started || it.created)));
      li.append(b);
      rows.append(li);
    }
    box.append(rows);
    if (empty.length) {
      box.append(mbtn("빈 준비 지우기 · " + empty.length + "개", "mz-quiet mz-danger", () => clearEmpty(empty), { icon: "trash", k: "clear-empty" }));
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
          failed(error, "빈 준비를 다 지우지 못했어요.");
          break;
        }
      }
    }
    if (n) toast("빈 준비 " + n + "개를 지웠어요.");
    loadMeeting();
  }

  async function openMeeting(id) {
    try {
      const m = await rpc("zephyr.meeting_get", { id });
      enter(m);
    } catch (error) {
      failed(error, "그 회의를 못 열었어요.");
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
    meet.confirmEnd = null;
    meet.saved = "";
    meet.readAid = false;
    meet.rung = m.kind === "coding" ? m.rungs || 0 : 0;
    meet.chip = defaultChip(m);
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
    meet.d = { id: null, kind: null, play: null, title: "", person: "", purpose: "", lang: "ko", minutes: 30, cards: [], problem_id: null, created: now() };
    meet.step = 0;
    meet.nameHint = false;
    meet.confirmDel = false;
    drawPrepAlone();
    focusStep();
  }

  // ---- meeting: prep, one question a screen ----

  function startDraft(m) {
    const d = {
      id: m.id, kind: m.kind, play: m.play, title: "", person: m.person || "", purpose: m.purpose || "",
      lang: m.lang || "ko", minutes: m.minutes || 30,
      cards: (m.cards || []).map(draftCard),
      problem_id: m.problem ? m.problem.id : null, created: m.created || now(),
    };
    // `title` holds only what the user typed; a title made for them stays made.
    if (m.title && m.title !== autoTitle(d)) d.title = m.title;
    meet.d = d;
    meet.nameHint = false;
    meet.step = Math.min(meet.step || 1, prepSteps(meet.d.kind).length - 1);
  }

  function prepSteps(kind) {
    if (kind === "chat") return ["kind", "who", "lang", "cards", "start"];
    if (kind === "interview") return ["kind", "who", "lang", "cards", "mode"];
    if (kind === "coding") return ["kind", "problem", "lang", "cards", "mode"];
    return ["kind"];
  }

  const draftCard = (c) => ({ id: c.id, text: c.text, who: c.who || "me", kw: c.kw || "", todo: !!c.todo });

  // The title made when none is typed: "<person> <kind>", or the kind and the day. A typed
  // title is never added to.
  function autoTitle(d) {
    const word = TITLE_WORD[d.kind] || "회의";
    if (d.kind === "coding") {
      const p = (meet.problems || []).find((x) => x.id === d.problem_id);
      if (p) return p.title + " · " + word;
    }
    const person = (d.person || "").trim();
    return person ? person + " " + word : word + " " + kdate(d.created || now(), true);
  }

  const titleOf = (d) => d.title.trim() || autoTitle(d);

  // Before the meeting has a row, the prep draws without one.
  function drawPrepAlone() {
    const root = $("meeting");
    const active = document.activeElement;
    const key = active && active.dataset ? active.dataset.k : null;
    const box = el("div", "mz-root");
    drawPrep(box, null);
    root.replaceChildren(box);
    if (key) {
      const again = root.querySelector('[data-k="' + key + '"]');
      if (again) again.focus();
    }
    liveBar();
  }

  // A new prep step starts at its first field, or else its question (N3).
  function focusStep() {
    const root = $("meeting");
    const target = root.querySelector('.mz-sheet [data-k="person"]') || root.querySelector(".mz-sheet .mz-q");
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
    sheet.setAttribute("aria-label", "준비");
    const head = el("div", "mz-row");
    head.append(el("h2", "mz-grow", "준비 " + (meet.step + 1) + "/" + steps.length + (d.kind ? " · " + KIND[d.kind] : "")));
    head.append(mbtn("", "mz-icon", toList, { icon: "close", aria: "준비 닫기 · 목록으로", k: "prep-close" }));
    sheet.append(head);
    const q = el("h3", "mz-q");
    q.tabIndex = -1;
    sheet.append(q);

    if (at === "kind") {
      q.textContent = "무엇을 준비할까요?";
      for (const kind of ["chat", "interview", "coding"]) {
        const b = mbtn("", "mz-card", () => pickKind(kind), { pressed: d.kind === kind, k: "kind-" + kind });
        b.append(el("span", "mz-card-title", KIND[kind]), el("span", "mz-sub", KIND_SUB[kind]));
        sheet.append(b);
      }
    } else if (at === "who") {
      q.textContent = d.kind === "chat" ? "누구와, 무엇 때문에 만나나요?" : "어디 면접인가요?";
      sheet.append(field(d.kind === "chat" ? "상대 이름" : "회사 · 면접관",
        input("text", d.person, d.kind === "chat" ? "예: 김OO" : "예: OO회사 1차", (v) => { d.person = v; dropNameHint(v); }, { max: 80, k: "person" })));
      sheet.append(field(d.kind === "chat" ? "이번 목적 한 줄" : "지원한 자리 한 줄",
        input("text", d.purpose, d.kind === "chat" ? "예: 추천 부탁하기" : "예: 백엔드 개발자", (v) => { d.purpose = v; }, { max: 200, k: "purpose" })));
      if (meet.nameHint) {
        const note = el("p", "mz-hint-inline mz-namehint", "이름이 비어 있어요. 이대로면 제목이 「" + autoTitle(d) + "」이 돼요. 괜찮으면 다음을 한 번 더 눌러요.");
        note.setAttribute("role", "alert");
        sheet.append(note);
      }
    } else if (at === "problem") {
      q.textContent = "어떤 문제로 할까요?";
      if (!meet.problems) {
        sheet.append(el("p", "mz-sub", "문제를 읽는 중…"));
        loadProblems();
      } else {
        const group = el("div", "mz-rows");
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", "연습 문제");
        for (const p of meet.problems) {
          const b = mbtn("", "mz-card", () => {
            d.problem_id = p.id;
            if (p.minutes) d.minutes = p.minutes;
            redrawPrep();
          }, { pressed: d.problem_id === p.id, k: "prob-" + p.id });
          b.append(el("span", "mz-card-title", p.title), el("span", "mz-sub", (p.level ? p.level + " · " : "") + p.minutes + "분"));
          group.append(b);
        }
        sheet.append(group);
      }
    } else if (at === "lang") {
      q.textContent = d.kind === "coding" ? "시간은 얼마나 쓸까요?" : "어떤 말로, 얼마나 할까요?";
      if (d.kind !== "coding") {
        const langs = el("div", "mz-row");
        langs.setAttribute("role", "group");
        langs.setAttribute("aria-label", "언어");
        for (const [id, label] of LANG) {
          langs.append(mbtn(label, "mz-cap", () => { d.lang = id; redrawPrep(); }, { pressed: d.lang === id, k: "lang-" + id }));
        }
        sheet.append(langs);
      }
      const mins = el("div", "mz-row");
      mins.setAttribute("role", "group");
      mins.setAttribute("aria-label", "길이");
      for (const n of [15, 30, 45, 60, 90]) {
        mins.append(mbtn(n + "분", "mz-cap", () => { d.minutes = n; redrawPrep(); }, { pressed: d.minutes === n, k: "min-" + n }));
      }
      sheet.append(mins);
      const custom = input("number", d.minutes, "", (v) => { d.minutes = Math.max(5, Math.min(240, Number(v) || 30)); }, { k: "minutes", aria: "길이 (분, 5–240)" });
      custom.min = "5";
      custom.max = "240";
      sheet.append(field("직접 적기 (분)", custom));
    } else if (at === "cards") {
      drawCardsStep(sheet, q, d);
    } else if (at === "start") {
      q.textContent = "이대로 시작할까요?";
      const facts = el("ul", "mz-facts");
      const said = d.cards.filter((c) => c.text.trim());
      for (const [k, v] of [["상대", d.person || "적지 않음"], ["목적", d.purpose || "적지 않음"], ["길이", d.minutes + "분"], ["큐카드", said.length + "장" + (said.some((c) => c.todo) ? " · 약속 " + said.filter((c) => c.todo).length + "개" : "")]]) {
        const li = el("li");
        li.append(el("span", "mz-sub", k), el("span", "", v));
        facts.append(li);
      }
      sheet.append(facts);
      sheet.append(titleField(d));
      sheet.append(el("p", "mz-sub", CONSENT + " · 상대 음성은 듣지 않아요. 막혔어를 누르면 내 큐카드와 메모만 보여요."));
    } else if (at === "mode") {
      drawModeStep(sheet, q, d, m);
    }

    const foot = el("div", "mz-foot");
    foot.append(meet.step > 0
      ? mbtn("이전", "", () => { meet.step -= 1; redrawPrep(); focusStep(); }, { icon: "back", k: "prev" })
      : mbtn("목록", "", toList, { icon: "back", k: "prev" }));
    const last = meet.step === steps.length - 1 && at !== "kind";
    if (at !== "kind") {
      const ok = at !== "problem" || !!d.problem_id;
      foot.append(mbtn(last ? "시작" : "다음", "mz-primary", last ? startMeeting : () => nextStep(at), { disabled: !ok, k: "next" }));
    }
    sheet.append(foot);
    box.append(sheet);
    if (m) box.append(deleteRow());
  }

  // Empty means the made title, shown as the placeholder.
  function titleField(d) {
    return field("제목 (비우면 「" + autoTitle(d) + "」)", input("text", d.title, autoTitle(d), (v) => { d.title = v; dropNameHint(v); }, { max: 80, k: "title" }));
  }

  // The empty-name note goes as soon as a name or a title is typed.
  function dropNameHint(v) {
    if (!meet.nameHint || !v.trim()) return;
    meet.nameHint = false;
    const note = $("meeting").querySelector(".mz-namehint");
    if (note) note.remove();
  }

  function drawCardsStep(sheet, q, d) {
    const max = d.kind === "interview" ? 8 : 20;
    const person = d.person.trim();
    q.textContent = d.kind === "chat" ? (person ? person + wa(person) + " 할 말" : "할 말") : d.kind === "interview" ? "내 이야기 카드" : "내 메모 (안 써도 돼요)";
    sheet.append(el("p", "mz-sub", d.kind === "interview"
      ? "내 이야기를 짧게 적어 두면 연습에서 쓰고, 실전에서는 이 메모만 보여요."
      : d.kind === "chat" ? "막혔어를 누르면 지금 차례 줄이 바로 보여요." : "실전 편의 지원이나 연습 때 문제 옆에 보여요."));
    sheet.append(el("p", "mz-sub", "AI가 쓴 줄엔 [AI]가 붙어요. 지금은 모두 내가 쓴 줄이에요."));
    if (d.kind === "chat") sheet.append(el("p", "mz-sub", "약속을 누른 줄은 끝나고 정리의 할 일에 들어가요."));
    const list = el("ol", "mz-rows");
    d.cards.forEach((card, i) => {
      const li = el("li", "mz-cardrow");
      const tag = el("span", "mz-who" + (card.who === "ai" ? " ai" : ""), card.who === "ai" ? "[AI]" : "[나]");
      const text = input("text", card.text, d.kind === "interview" ? "예: 어려웠던 프로젝트: 결제 장애, 3일 만에 복구" : "예: 근황: 이직 후 팀 분위기",
        (v) => { card.text = v; }, { max: 200, k: "card-" + i, aria: "카드 " + (i + 1) });
      text.classList.add("mz-text-in");
      // AI never edits my lines: a [나] line is the user's own; an [AI] line may be changed by them.
      const kw = input("text", card.kw, "굵게 볼 말 (선택)", (v) => { card.kw = v; }, { max: 200, k: "kw-" + i, aria: "카드 " + (i + 1) + " 핵심어" });
      kw.classList.add("mz-kw-in");
      li.append(tag, text, kw);
      if (d.kind === "chat") {
        li.append(mbtn(card.todo ? "✓ 약속" : "약속", "mz-cap mz-todo", () => { card.todo = !card.todo; redrawPrep(); },
          { pressed: !!card.todo, aria: "카드 " + (i + 1) + " 약속 · 정리의 할 일에 넣기", k: "todo-" + i }));
      }
      li.append(mbtn("", "mz-icon", () => { d.cards.splice(i, 1); redrawPrep(); }, { icon: "trash", aria: "카드 " + (i + 1) + " 지우기", k: "cdel-" + i }));
      list.append(li);
    });
    sheet.append(list);
    sheet.append(mbtn("+ 한 줄 추가", "", () => {
      d.cards.push({ text: "", who: "me", kw: "", todo: false });
      redrawPrep();
      const again = $("meeting").querySelector('[data-k="card-' + (d.cards.length - 1) + '"]');
      if (again) again.focus();
    }, { disabled: d.cards.length >= max, k: "cadd" }));
  }

  function drawModeStep(sheet, q, d, m) {
    q.textContent = "연습인가요, 실전인가요?";
    const iv = d.kind === "interview";
    const group = el("div", "mz-rows");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "연습 또는 실전");
    for (const [id, label, sub] of [
      ["practice", "연습", iv ? "친구와 모의면접, 혼자 연습" : "혼자 또는 같이 푸는 연습"],
      ["real", "실전", iv ? "미리 쓴 메모만 보여요. AI와 듣기는 꺼져요" : "힌트가 꺼지고 남은 시간이 보여요"],
    ]) {
      const b = mbtn("", "mz-card", () => setPlay(id), { pressed: (m ? m.play : d.play) === id, k: "play-" + id });
      b.append(el("span", "mz-card-title", label), el("span", "mz-sub", sub));
      group.append(b);
    }
    sheet.append(group);
    if (m && m.play === "practice") {
      sheet.append(mswitch(m.assist ? LABEL_ASSIST : ASSIST_OFF, m.assist, "wide", () => setAssist(!m.assist), "assist-prep",
        m.assist ? "끄면 라벨도 사라져요" : '켜면 "답·힌트 켜짐"이 화면에 계속 보여요'));
    } else if (m && m.play === "real") {
      sheet.append(mswitch(m.accom ? LABEL_ACCOM : ACCOM_OFF, m.accom, "wide accom", () => setAccom(!m.accom), "accom-prep",
        iv ? "시간, 내 메모, 어디까지 했지, 쉬는 알림. 답·힌트는 없어요." : "시간, 쉬는 알림, 메모, 어디까지 했지, 읽기 도움, 요구사항 나누기. 답·힌트는 없어요."));
    }
    sheet.append(titleField(d));
  }

  async function loadProblems() {
    if (meet.problemsLoading) return;
    meet.problemsLoading = true;
    try {
      meet.problems = (await rpc("zephyr.meeting_problems", {})).problems || [];
    } catch (error) {
      failed(error, "연습 문제를 못 읽었어요.");
    }
    meet.problemsLoading = false;
    if (meet.problems) redrawPrep();
  }

  function pickKind(kind) {
    const d = meet.d;
    if (d.kind !== kind) {
      d.kind = kind;
      d.play = kind === "chat" ? null : d.play || "practice";
    }
    if (kind === "coding" && !meet.problems) loadProblems();
    nextStep("kind");
  }

  // Saves the draft (a new row the first time), then moves on.
  async function savePrep() {
    const d = meet.d;
    const params = {
      title: titleOf(d).slice(0, 80), kind: d.kind, person: d.person.trim(), purpose: d.purpose.trim(),
      lang: d.lang, minutes: d.minutes,
      cards: d.cards.filter((c) => c.text.trim()).map((c) => {
        const card = { text: c.text.trim(), who: c.who || "me", todo: !!c.todo };
        if (c.kw && c.kw.trim() && c.text.includes(c.kw.trim())) card.kw = c.kw.trim();
        if (c.id) card.id = c.id;
        return card;
      }),
    };
    if (d.id) params.id = d.id;
    if (d.kind !== "chat" && d.play) params.play = d.play;
    if (d.kind === "coding" && d.problem_id) params.problem_id = d.problem_id;
    const m = await rpc("zephyr.meeting_save", params);
    d.id = m.id;
    d.play = m.play;
    // Keep ids so a later save edits the same cards.
    const saved = m.cards || [];
    d.cards = saved.map(draftCard);
    meet.m = m;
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
    const typed = at === "who" ? !!(d.person.trim() || d.purpose.trim()) : at === "problem" ? !!d.problem_id : at !== "kind";
    if (d.id || typed) {
      try {
        await savePrep();
      } catch (error) {
        failed(error, "저장하지 못했어요. 다시 눌러 주세요.");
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
      toast(f.real ? (f.accom ? "실전 · 편의 지원으로 시작해요. 답·힌트는 켤 수 없어요." : "실전으로 시작해요. 답·힌트는 켤 수 없어요.")
        : "시작해요. 막히면 막혔어를 눌러요.");
    } catch (error) {
      failed(error, "시작하지 못했어요. 다시 눌러 주세요.");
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
    const got = await mset({ play }, "바꾸지 못했어요.");
    if (!got) return;
    closeHint();
    meet.chip = defaultChip(got);
    meet.rung = 0;
    if (hadAssist && !got.assist && play === "real") toast("실전으로 바꿔서 답·힌트를 껐어요.");
    mrender();
  }

  async function setAssist(on) {
    const m = meet.m;
    if (on && m.play !== "practice") {
      toast(NO_ASSIST_IN_REAL);
      return false;
    }
    const got = await mset({ assist: on }, on ? NO_ASSIST_IN_REAL : "끄지 못했어요. 다시 눌러 주세요.");
    if (!got) return false;
    if (!got.assist && meet.hint && meet.hint.src === "ladder") closeHint();
    toast(got.assist ? '답·힌트를 켰어요. "답·힌트 켜짐"이 화면에 계속 보여요.' : "답·힌트를 껐어요.");
    mrender();
    return got.assist;
  }

  async function setAccom(on) {
    const m = meet.m;
    if (on && m.play !== "real") {
      toast(NO_ACCOM_IN_PRACTICE);
      return;
    }
    const got = await mset({ accom: on }, on ? NO_ACCOM_IN_PRACTICE : "끄지 못했어요. 다시 눌러 주세요.");
    if (!got) return;
    if (!got.accom) {
      meet.readAid = false;
      if (meet.hint && meet.hint.src === "accom") closeHint();
    }
    meet.chip = defaultChip(got);
    meet.breaks = Math.floor(elapsed(got) / BREAK_SECS);
    toast(got.accom ? '편의 지원을 켰어요. "편의 지원 모드 · 감독관 허락"이 계속 보여요.' : "편의 지원을 껐어요.");
    mrender();
  }

  // ---- meeting: 막혔어, from local data ----

  function defaultChip(m) {
    const f = flags(m);
    if (f.iv && f.real) return "own";
    if (f.code && f.real) return "recall";
    return "next";
  }

  function chipDefs(m) {
    const f = flags(m);
    if (f.chat) return [["next", "지금 할 말"], ["recall", "어디까지 했지 · 내 메모"]];
    if (f.iv && f.real) return f.accom ? [["own", "지금 메모"], ["recall", "어디까지 했지"]] : [["own", "지금 메모"], ["nextnote", "다음 메모"]];
    if (f.code && f.real) return f.accom ? [["recall", "어디까지 했지"], ["rest", "쉬어 가기"]] : [];
    if (f.ladder) return [["next", meet.rung === 2 ? "다음 단계 · 답" : "다음 단계 · 힌트"], ["recall", "어디까지 했지"]];
    if (f.code) return [["enable", "답·힌트 켜기"], ["recall", "어디까지 했지"]];
    return [["next", "내 이야기"], ["recall", "어디까지 했지"]];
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

  function lastNote(m, withText) {
    const notes = (m.notes || []).filter((n) => !withText || (n.text || "").trim());
    return notes.length ? notes.reduce((a, b) => (b.at >= a.at ? b : a)) : null;
  }

  // The cue card on now: the one at `cur` unless it is ticked, then the first one not ticked
  // (the daemon keeps `cur` on the last card); -1 once every card is ticked.
  function chatCur(m) {
    const cards = m.cards || [];
    if (cards[m.cur] && !cards[m.cur].done) return m.cur;
    return cards.findIndex((c) => !c.done);
  }

  function cardHint(m, i) {
    const cards = m.cards || [];
    const card = cards[i];
    if (!card) return hint("cue", "큐카드", { pre: "", kw: cards.length ? "큐카드를 다 봤어요" : "큐카드가 없어요", post: "" }, "근거: 내 큐카드");
    return hint("cue", "큐카드 " + (i + 1), split(card.text, card.kw),
      "근거: 큐카드 " + (i + 1) + (card.who === "ai" ? " (AI가 쓴 줄)" : " (내가 쓴 줄)"));
  }

  function ownNote(m, i) {
    const cards = m.cards || [];
    const card = cards[i];
    if (!card) return hint("own", "내 메모", { pre: "", kw: "준비한 메모가 없어요", post: "" }, "메모 추가로 한 줄 적어 두면 여기 보여요");
    return hint("own", "내가 쓴 메모 " + (i + 1) + "/" + cards.length, split(card.text, card.kw), "출처: 내가 쓴 메모 · AI 없음");
  }

  function recallHint(m) {
    const f = flags(m);
    const cards = m.cards || [];
    const min = Math.floor(elapsed(m) / 60) + "분";
    const mark = lastNote(m, false);
    const said = lastNote(m, true);
    if (f.code) {
      const p = m.problem || { title: "문제", reqs: [] };
      if (f.real) {
        return hint("accom", "편의 지원 · 어디까지 했지",
          { pre: p.title + " · 요구사항 " + (m.reqs_done || []).length + "/" + (p.reqs || []).length + " · ", kw: min, post: " 지남" },
          "근거: 내가 체크한 요구사항 · 풀이 힌트 없음");
      }
      return hint("cue", "어디까지 했지", { pre: p.title + " · 열어 본 힌트 " + meet.rung + "/3단계 · ", kw: min, post: " 지남" },
        said ? "근거: 내 메모 " + hhmm(said.at) : "근거: 시작 시각과 연 단계");
    }
    if (f.iv) {
      const n = Math.min(m.cur, Math.max(0, cards.length - 1)) + 1;
      return hint(f.real ? "accom" : "cue", f.real ? "편의 지원 · 어디까지 했지" : "어디까지 했지",
        { pre: "내 메모 ", kw: n + "/" + cards.length, post: "까지 봤어요" + (mark ? " · 마지막 표시 " + hhmm(mark.at) : "") },
        "근거: 내가 넘긴 메모와 표시 · AI 없음");
    }
    const done = cards.filter((c) => c.done).length;
    const at = chatCur(m);
    const here = at >= 0 ? " · 지금 " + (at + 1) + "번" : " · 큐카드 끝";
    if (said) {
      return hint("cue", "내 메모 " + hhmm(said.at), { pre: "마지막 메모: ", kw: said.text, post: here },
        "근거: 내 메모 " + hhmm(said.at) + " · 체크한 큐카드 " + done + "개");
    }
    const card = cards[at];
    return hint("cue", "어디까지 했지", { pre: "체크한 큐카드 " + done + "개" + here + (card ? " · " : ""), kw: card ? split(card.text, card.kw).kw : "", post: "" },
      mark ? "근거: 체크한 큐카드 · 마지막 표시 " + hhmm(mark.at) : "근거: 체크한 큐카드 · 메모 없음");
  }

  function restHint() {
    return hint("accom", "편의 지원 · 쉬는 알림", { pre: "잠깐 쉬어 가기 · ", kw: "1분", post: " · 숨 세 번, 물 한 모금" },
      "풀이와 상관없는 알림이에요 · 20분마다 한 번");
  }

  function makeHint(m, chip) {
    const f = flags(m);
    if (chip === "rest") return restHint();
    if (chip === "recall") return recallHint(m);
    if (f.chat) return cardHint(m, chatCur(m));
    if (f.code) return hint("off", "연습 · 답·힌트 꺼짐", { pre: "", kw: "답·힌트가 꺼져 있어요", post: "" }, '켜면 "답·힌트 켜짐"이 화면에 계속 보여요');
    return ownNote(m, m.cur);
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

  async function openRung(rung) {
    const m = meet.m;
    try {
      const params = { id: m.id, rung };
      if (m.kind === "interview") params.q = m.cur;
      const got = await rpc("zephyr.meeting_ladder", params);
      // The meeting may have changed, or lost assist, while the rung was on its way.
      const cur = meet.m;
      if (!cur || cur.id !== m.id || !cur.assist || cur.phase !== "live") return;
      meet.rung = got.rung || rung;
      cur.rungs = Math.max(cur.rungs || 0, meet.rung);
      // Rule 4: the answer rung opens like the others, with no second question.
      const basis = cur.kind === "coding" ? "연습 문제 전용 · 실전에서는 켤 수 없어요" : "내 이야기 카드로 만듦 · 실전에서는 켤 수 없어요";
      showHint(hint("ladder", "연습 " + meet.rung + "/3 · " + (got.label || RUNG[meet.rung - 1]),
        { pre: got.pre || "", kw: got.kw || "", post: got.post || "" }, basis, got.code || ""), true);
      meet.chip = "next";
    } catch (error) {
      failed(error, rungRefused(error, meet.m || m));
    }
  }

  // The daemon's reason for a refused rung, in the screen's Korean.
  function rungRefused(error, m) {
    const why = (error && error.message) || "";
    if (why === "assist is off" && m.play === "real") return NO_ASSIST_IN_REAL;
    if (why === "no story card there") return "이야기 카드를 먼저 써 주세요";
    return "힌트를 못 불러왔어요";
  }

  async function chip(id) {
    const m = meet.m;
    const f = flags(m);
    meet.chip = id;
    if (id === "enable") {
      if (await setAssist(true)) openRung(Math.max(1, meet.rung));
      return;
    }
    if (id === "next" && f.ladder) {
      const open = meet.hint && meet.hint.src === "ladder";
      openRung(open ? Math.min(3, meet.rung + 1) : Math.max(1, meet.rung));
      return;
    }
    if (id === "nextnote") {
      const n = Math.min((m.cards || []).length - 1, m.cur + 1);
      if (n > m.cur) await mset({ cur: n }, "넘기지 못했어요.");
      showHint(ownNote(meet.m, meet.m.cur), false);
      return;
    }
    showHint(makeHint(m, id), false);
  }

  // 막혔어: the first press shows a line, the second its basis; with the ladder on, the next rung.
  function press() {
    const m = meet.m;
    if (!m || m.phase !== "live") return;
    const f = flags(m);
    if (f.timerOnly) return;
    // With nothing open, 막혔어 always shows the line for now (the current card or note); the
    // chip picked last counts only while its hint is open.
    if (!meet.hint) {
      meet.chip = defaultChip(m);
      if (f.ladder) chip("next");
      else showHint(makeHint(m, meet.chip), false);
      return;
    }
    if (f.ladder) {
      chip("next");
      return;
    }
    if (meet.hint && !meet.faded && !meet.basis) {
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
    if (f.chat) {
      const at = chatCur(m);
      return cards.length ? (at >= 0 ? "지금 " + (at + 1) + " · " + cards[at].text : "큐카드를 다 봤어요") : "큐카드 없음 · 메모만";
    }
    if (f.iv && f.real) return f.accom ? "내 메모 · AI와 듣기 꺼짐" : "내 메모만 · AI와 듣기 꺼짐";
    if (f.code && f.real) {
      return f.accom ? "요구사항 " + (m.reqs_done || []).length + "/" + ((m.problem && m.problem.n_reqs) || 0) + " · 힌트 없음" : "힌트 꺼짐 · 시간만";
    }
    if (f.iv) return cards.length ? "내 이야기 " + (Math.min(m.cur, cards.length - 1) + 1) + "/" + cards.length + " · " + cards[Math.min(m.cur, cards.length - 1)].text : "내 이야기 카드 없음";
    return ((m.problem && m.problem.title) || "문제") + " · 단계 " + meet.rung + "/3";
  }

  function badge(m) {
    const f = flags(m);
    if (f.chat) return el("span", "mz-badge consent", CONSENT);
    if (f.practice) return el("span", "mz-badge practice", "연습");
    return el("span", "mz-badge real" + (f.accom ? " accom" : ""), "실전");
  }

  function timeNode(m) {
    const t = el("span", "mz-time", timeText(m));
    meet.times.push(t);
    return t;
  }

  function widgetItems(m) {
    const f = flags(m);
    if (f.chat) return [["list", "큐카드"], ["memo", "메모"], ["consent", "동의"]];
    if (f.iv && f.real) return f.accom ? [["list", "내 메모"], ["memo", "메모"]] : [["list", "내 메모"]];
    if (f.code && f.real) return f.accom ? [["list", "문제 · 요구사항"], ["memo", "메모"]] : [];
    return [["list", f.iv ? "내 이야기 카드" : "문제 · 힌트 단계"], ["memo", "메모"]];
  }

  function hintBlock(m, big) {
    const live = el("div", big ? "mz-phint" : "");
    live.setAttribute("aria-live", "polite");
    const h = meet.hint;
    if (!h) {
      if (big) live.append(el("span", "mz-pnow", islandNow(m)));
      return live;
    }
    const block = el("div", (big ? "" : "mz-hintbox") + (meet.faded ? " faded" : ""));
    const label = el("div", "mz-hintlabel");
    label.append(el("span", "", h.label));
    if (h.src === "ladder") {
      const dots = el("span", "mz-dots");
      dots.setAttribute("aria-hidden", "true");
      for (const n of [1, 2, 3]) dots.append(el("span", "mz-dot" + (n <= meet.rung ? " on" : "")));
      label.append(dots);
    }
    const line = el("p", "mz-line");
    line.append(document.createTextNode(clean(h.pre || "")), el("strong", "", h.kw || ""), document.createTextNode(clean(h.post || "")));
    block.append(label, line);
    if (h.code) block.append(el("pre", "mz-code", h.code));
    if (meet.basis) block.append(el("div", "mz-basis", h.basis));
    live.append(block);
    return live;
  }

  function chipsRow(m, withClose) {
    const row = el("div", "mz-chips");
    for (const [id, label] of chipDefs(m)) {
      const done = id === "next" && flags(m).ladder && meet.rung >= 3 && meet.hint && meet.hint.src === "ladder";
      if (done) row.append(...lastRung());
      else row.append(mbtn(label, "mz-cap", () => chip(id), { pressed: meet.chip === id && !!meet.hint, k: "chip-" + id }));
    }
    const next = nextItemButton(m);
    if (next) row.append(next);
    if (withClose && meet.hint) row.append(mbtn("닫기", "mz-cap mz-quiet mz-close", () => { closeHint(); mrender(); }, { k: "hint-close" }));
    return row;
  }

  // The ladder's end: plain words, and a way back to its first rung.
  function lastRung() {
    return [el("span", "mz-sub mz-nowrap", "마지막 단계예요"),
      mbtn("처음부터", "mz-cap", () => { meet.rung = 0; openRung(1); }, { k: "rung-restart" })];
  }

  // "다음 항목 ›": ticks the card on now and moves `cur` on (chat and interview with cards).
  function nextItemButton(m) {
    const f = flags(m);
    const cards = m.cards || [];
    if (!(f.chat || f.iv) || !cards.length) return null;
    const end = f.chat ? chatCur(m) < 0 : m.cur >= cards.length - 1;
    return mbtn("다음 항목 ›", "mz-cap", nextCue, { disabled: end, k: "next-item" });
  }

  function stuckButton(cls) {
    return mbtn("막혔어", "mz-primary " + (cls || ""), press, { keys: "Space", k: "stuck" });
  }

  function endLabel(m) {
    return m.kind === "chat" ? "회의 끝 · 정리" : "끝 · 돌아보기";
  }

  // An end button that asks first, in its own place: "회의를 끝낼까요? [끝내기] [계속하기]",
  // with 계속하기 focused (N2). An ended meeting cannot go back to live.
  function endControl(label, cls, k) {
    if (meet.confirmEnd !== k) {
      return mbtn(label, cls, () => askEnd(k), { k });
    }
    const box = el("span", "mz-confirm");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "회의 끝내기 확인");
    box.append(el("span", "mz-confirm-q", "회의를 끝낼까요?"),
      mbtn("끝내기", "mz-cap mz-destroy", endMeeting, { icon: "stop", k: k + "-yes" }),
      mbtn("계속하기", "mz-cap", () => keepGoing(k), { k: k + "-no" }));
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

  const markButton = () => mbtn("★ 지금 표시", "mz-cap", markNow, { aria: "지금 시간에 표시 남기기", k: "mark" });
  const widgetButton = () => mbtn("위젯", "mz-cap mz-wbtn", toggleOverlay,
    { icon: "grid", aria: "위젯 열기 (⌥⇧G)", pressed: meet.overlay, keys: "Alt+Shift+G", k: "widgets" });

  function drawLive(box, m) {
    const f = flags(m);
    box.append(labels(m));
    if (meet.phone) {
      drawPhone(box, m, f);
      return;
    }
    const island = el("div", "mz-island");
    island.setAttribute("role", "region");
    island.setAttribute("aria-label", "힌트 아일랜드");
    const bar = el("div", "mz-bar");
    bar.append(badge(m), el("span", "mz-now", islandNow(m)), timeNode(m));
    const controls = el("div", "mz-controls");
    // Timer only: while 끝났어요 asks, the confirm has the controls to itself.
    if (meet.confirmEnd === "end") {
      controls.append(endControl("끝났어요", "mz-cap", "end"));
      bar.append(controls);
      island.append(bar);
      box.append(island);
      return;
    }
    if (f.practice) controls.append(mswitch(m.assist ? "답·힌트 켜짐" : ASSIST_OFF, m.assist, "", () => setAssist(!m.assist), "assist"));
    if (f.real) controls.append(mswitch(m.accom ? "편의 지원 켜짐" : "편의 지원 꺼짐", m.accom, "accom", () => setAccom(!m.accom), "accom"));
    if (widgetItems(m).length) {
      controls.append(widgetButton());
    }
    controls.append(f.timerOnly ? endControl("끝났어요", "mz-cap", "end") : stuckButton());
    bar.append(controls);
    island.append(bar, hintBlock(m, false));
    if (meet.hint) island.append(chipsRow(m, true));
    const add = addCardRow(m);
    if (add) island.append(add);
    box.append(island);

    // Pinned panels stay when the widgets are closed (while open, they are in the overlay).
    if (!meet.overlay) for (const [k] of widgetItems(m)) if (meet.pinned[k]) box.append(panel(m, k, true));

    if (!f.timerOnly) {
      const quick = el("div", "mz-quick");
      // While asking "회의를 끝낼까요?", the confirm has the row to itself (P2-2: no squeezed labels).
      if (meet.confirmEnd !== "end2") {
        quick.append(markButton());
        const next = meet.hint ? null : nextItemButton(m);
        if (next) quick.append(next);
        quick.append(el("span", "mz-grow"));
      }
      quick.append(endControl(endLabel(m), "mz-cap mz-quiet", "end2"));
      box.append(quick);
      box.append(el("p", "mz-sub", "Space 막혔어 · ⌥⇧G 위젯 · 화면 공유에도 그대로 보여요."));
    }
  }

  function drawPhone(box, m, f) {
    const top = el("div", "mz-ptop");
    top.append(badge(m));
    if (f.practice) top.append(mswitch(m.assist ? "답·힌트 켜짐" : ASSIST_OFF, m.assist, "", () => setAssist(!m.assist), "assist"));
    if (f.real) top.append(mswitch(m.accom ? "편의 지원 켜짐" : "편의 지원 꺼짐", m.accom, "accom", () => setAccom(!m.accom), "accom"));
    top.append(timeNode(m));
    // 종료 sits up here, small, away from the thumb row; timer only keeps 끝났어요 below.
    if (!f.timerOnly) top.append(endControl("종료", "mz-cap mz-pend", "end"));
    box.append(top);
    box.append(hintBlock(m, true));
    if (!f.timerOnly) box.append(chipsRow(m, false));
    const add = addCardRow(m);
    if (add) box.append(add);
    box.append(el("div", "mz-spacer"));
    if (!f.timerOnly) box.append(stuckButton("mz-big"));
    const foot = el("div", "mz-pfoot");
    if (!f.timerOnly) {
      foot.append(markButton());
      if (widgetItems(m).some((it) => it[0] === "memo")) {
        foot.append(mbtn("메모", "mz-cap", () => { meet.open.memo = true; meet.overlay = true; mrender(); }, { k: "memo-open" }));
      }
      if (widgetItems(m).length) foot.append(widgetButton());
    } else {
      foot.append(endControl("끝났어요", "mz-cap mz-end", "end"));
    }
    box.append(foot);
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
    layer.setAttribute("aria-label", "위젯");
    layer.append(labels(m)); // rule 3: the labels stay in sight over the widgets too
    const bar = el("nav", "mz-wbar");
    bar.setAttribute("aria-label", "위젯 바");
    const items = widgetItems(m);
    for (const [k, label] of items) {
      bar.append(mbtn(label, "mz-cap", () => { meet.open[k] = !meet.open[k]; mrender(); }, { pressed: !!meet.open[k], k: "w-" + k }));
    }
    bar.append(el("span", "mz-sep"));
    bar.append(endControl(endLabel(m), "mz-cap mz-quiet", "w-end"));
    bar.append(mbtn("", "mz-icon", toggleOverlay, { icon: "close", aria: "위젯 닫기 (Alt+Shift+G)", keys: "Alt+Shift+G", k: "w-close" }));
    layer.append(bar);
    for (const [k] of items) if (meet.open[k]) layer.append(panel(m, k, false));
    dim.append(layer);
    return dim;
  }

  function panelTitle(m, k) {
    const f = flags(m);
    if (k === "memo") return "메모";
    if (k === "consent") return "동의";
    if (f.chat) return "큐카드";
    if (f.iv) return f.real ? "내 메모" : "내 이야기 카드";
    return f.real ? "문제 · 요구사항" : "문제 · 힌트 단계";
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
        toast(meet.pinned[k] ? "고정했어요. 위젯을 닫아도 남아요." : "고정을 풀었어요.");
        mrender();
      }, { icon: "pin", aria: title + " 고정", pressed: !!meet.pinned[k], k: (pinnedView ? "pp-" : "p-") + k }));
    }
    head.append(mbtn("", "mz-icon", () => {
      meet.pinned[k] = false;
      meet.open[k] = false;
      mrender();
    }, { icon: "close", aria: title + " 닫기", k: (pinnedView ? "pc-" : "c-") + k }));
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
    const at = f.chat ? chatCur(m) : m.cur;
    const list = el("ol", "mz-list");
    cards.forEach((c, i) => {
      const st = f.chat && c.done ? "done" : i === at ? "cur" : "next";
      const li = el("li", st === "done" ? "done" : "");
      if (st === "cur") li.setAttribute("aria-current", "step");
      li.append(el("span", "mz-mark", st === "done" ? "✓" : String(i + 1)), el("span", "mz-text", c.text));
      if (st === "done") li.append(el("span", "mz-sr", "끝남"));
      if (c.who === "ai") li.append(el("span", "mz-who ai", "[AI]"));
      list.append(li);
    });
    if (!cards.length) {
      body.append(el("p", "mz-sub", "준비한 카드가 없어요."));
      if (f.iv && !meet.adding) body.append(mbtn("메모 추가", "", openAdd, { k: "add-card-p" }));
    }
    body.append(list);
    if (cards.length) {
      const label = f.chat ? "다음 항목" : f.real ? "다음 메모" : "다음 카드";
      body.append(mbtn(label, "", nextCue, { disabled: f.chat ? at < 0 : m.cur >= cards.length - 1, k: "next-cue" }));
    }
    if (f.iv && f.real) {
      body.append(el("p", "mz-sub", f.accom ? "편의 지원 · 쉬는 알림 20분마다. 미리 쓴 메모만 보여요. AI 없음, 듣지 않음."
        : "미리 쓴 메모만 보여요. AI 없음, 듣지 않음, 화면 공유에 보임."));
    }
  }

  // Ticks the card on now and moves on to the next one.
  async function nextCue() {
    const m = meet.m;
    const chat = m.kind === "chat";
    const at = chat ? chatCur(m) : m.cur;
    const card = (m.cards || [])[at];
    if (!card) return;
    if (!chat && at >= m.cards.length - 1) return;
    const cur = Math.min(at + 1, m.cards.length - 1);
    const got = await mset({ done: { card_id: card.id, on: true }, cur }, "넘기지 못했어요.");
    if (!got) return;
    if (!chat) meet.rung = 0;
    const h = meet.hint;
    if (h && h.src === "cue" && chat) showHint(cardHint(got, chatCur(got)), false);
    else if (h && (h.src === "own" || h.src === "ladder")) {
      if (h.src === "ladder") closeHint();
      showHint(ownNote(got, got.cur), false);
    } else mrender();
  }

  // An interview with no cards: one line, added as a story card (allowed while live).
  function addCardRow(m) {
    const f = flags(m);
    if (!f.iv || (m.cards || []).length || m.phase !== "live") return null;
    const row = el("div", "mz-chips");
    if (!meet.adding) {
      row.classList.add("mz-nudge");
      row.append(el("span", "mz-sub", "준비한 메모가 없어요 ·"), mbtn("메모 추가", "mz-cap", openAdd, { k: "add-card" }));
      return row;
    }
    const text = input("text", meet.addText, "예: 결제 장애, 3일 만에 복구", (v) => { meet.addText = v; }, { max: 200, k: "add-text", aria: "내 메모 한 줄" });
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
    row.append(text, mbtn("저장", "mz-cap", addCard, { k: "add-save" }), mbtn("취소", "mz-cap mz-quiet", () => { meet.adding = false; mrender(); }, { k: "add-no" }));
    return row;
  }

  function openAdd() {
    meet.adding = true;
    meet.overlay = false;
    mrender();
    const box = $("meeting").querySelector('[data-k="add-text"]');
    if (box) box.focus();
  }

  async function addCard() {
    const m = meet.m;
    const text = meet.addText.trim();
    if (!text) return;
    const cards = (m.cards || []).map((c) => ({ id: c.id, text: c.text, who: c.who, kw: c.kw || "", todo: !!c.todo }));
    cards.push({ text, who: "me" });
    try {
      const got = await rpc("zephyr.meeting_save", { id: m.id, cards });
      meet.m = got;
      meet.adding = false;
      meet.addText = "";
      showHint(ownNote(got, got.cur), false);
      toast("메모를 넣었어요.");
    } catch (error) {
      failed(error, "메모를 넣지 못했어요.");
    }
  }

  function problemBody(body, m) {
    const f = flags(m);
    const p = m.problem;
    if (!p) {
      body.append(el("p", "mz-sub", "고른 문제가 없어요."));
      return;
    }
    body.append(el("p", "mz-card-title", p.title));
    body.append(el("p", "mz-problem" + (f.accom && meet.readAid ? " aid" : ""), p.text));
    if (f.accom) {
      body.append(mswitch("읽기 도움 · 문제 글 크게, 줄 간격 넓게", meet.readAid, "wide accom", () => {
        meet.readAid = !meet.readAid;
        toast(meet.readAid ? "문제 글을 크게, 줄 간격을 넓게 했어요." : "읽기 도움을 껐어요.");
        mrender();
      }, "read-aid", "편의 지원에서만 · 풀이는 없어요"));
    }
    const reqs = p.reqs || [];
    const done = m.reqs_done || [];
    if (reqs.length) {
      body.append(el("h3", "", "요구사항"));
      const list = el("ul", "mz-list");
      reqs.forEach((r, i) => {
        const on = done.includes(i);
        const li = el("li", on ? "done" : "");
        const box = el("input");
        box.type = "checkbox";
        box.checked = on;
        box.dataset.k = "req-" + i;
        box.setAttribute("aria-label", "요구사항 " + (i + 1) + ": " + r);
        box.addEventListener("change", () => setReq(i, box.checked));
        li.append(box, el("span", "mz-mark", on ? "✓" : String(i + 1)), el("span", "mz-text", r));
        list.append(li);
      });
      body.append(list);
      const next = reqs.findIndex((_, i) => !done.includes(i));
      body.append(mbtn("다음 줄 체크", "", () => setReq(next, true, true), { disabled: next < 0, k: "req-next" }));
    }
    if (f.practice) {
      body.append(el("h3", "", "힌트 단계"));
      const list = el("ol", "mz-list");
      RUNG.forEach((name, i) => {
        const opened = m.assist && i + 1 <= meet.rung;
        const li = el("li", opened && i + 1 < meet.rung ? "done" : "");
        if (opened && i + 1 === meet.rung) li.setAttribute("aria-current", "step");
        li.append(el("span", "mz-mark", opened && i + 1 < meet.rung ? "✓" : String(i + 1)),
          el("span", "mz-text", name + " · " + (opened ? (i === 2 ? "답 코드 봤어요" : "열었어요") : m.assist ? "아직 안 열었어요" : "꺼져 있어요")));
        list.append(li);
      });
      body.append(list);
      if (m.assist && meet.rung >= 3) {
        const end = el("div", "mz-row");
        end.append(...lastRung());
        body.append(end);
      } else {
        body.append(mbtn(m.assist ? "다음 단계 열기" : "답·힌트 켜기", "", () => chip(m.assist ? "next" : "enable"), { k: "rung-next" }));
      }
      body.append(el("p", "mz-sub", "한 번에 한 단계씩 열려요."));
    } else {
      body.append(el("p", "mz-sub", "문제 글을 줄로 나눠 적기만 해요. 풀이는 없어요. 쉬는 알림은 20분마다."));
    }
    const own = (m.cards || []).filter((c) => c.text);
    if (own.length) {
      body.append(el("h3", "", "내 메모"));
      const list = el("ul", "mz-list");
      for (const c of own) {
        const li = el("li");
        li.append(el("span", "mz-text", c.text));
        list.append(li);
      }
      body.append(list);
    }
  }

  async function setReq(index, on, say) {
    if (index < 0) return;
    const got = await mset({ req: { index, on } }, "체크하지 못했어요.");
    if (got && say) toast("요구사항 " + (index + 1) + "번을 체크했어요.");
    mrender();
  }

  function consentBody(body) {
    body.append(el("p", "", "○ 상대 음성은 듣지 않아요"));
    body.append(el("p", "mz-sub", "지금은 소리를 쓰지 않아요. 내가 쓴 카드와 메모만 써요. 아무것도 밖으로 보내지 않아요."));
    body.append(mbtn("상대에게 동의 받기 · M3", "", () => null, { disabled: true, k: "consent-m3" }));
  }

  function memoBody(body, m) {
    body.append(mbtn("지금 표시 · 시간만 남김", "", markNow, { icon: "clock", k: "memo-mark" }));
    const row = el("div", "mz-row");
    const text = input("text", meet.memoText, "덧붙일 말 (안 써도 돼요)", (v) => { meet.memoText = v; }, { max: 500, k: "memo-text", aria: "한 줄 덧붙이기" });
    text.classList.add("mz-grow");
    text.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        saveMemo();
      }
    });
    const wrap = field("한 줄 덧붙이기", text);
    wrap.classList.add("mz-grow");
    row.append(wrap, mbtn("저장", "", saveMemo, { k: "memo-save" }));
    body.append(row);
    const notes = (m.notes || []).slice().sort((a, b) => b.at - a.at);
    const list = el("ul", "mz-list");
    for (const n of notes) {
      const li = el("li");
      li.append(el("span", "mz-at", hhmm(n.at)), el("span", "mz-text", n.text || "★ 표시" + markCard(m, n)));
      li.append(mbtn("", "mz-icon", () => removeNote(n.id), { icon: "trash", aria: hhmm(n.at) + " 메모 지우기", k: "note-rm-" + n.id }));
      list.append(li);
    }
    if (!notes.length) body.append(el("p", "mz-sub", "아직 메모가 없어요."));
    body.append(list);
  }

  // " · <card>" for a mark taken on a card.
  function markCard(m, n) {
    const card = n.card !== null && n.card !== undefined ? (m.cards || [])[n.card] : null;
    return card ? " · " + card.text : "";
  }

  // The card on screen now, which the note keeps.
  function cardNow(m) {
    const cards = m.cards || [];
    if (!cards.length) return null;
    const at = m.kind === "chat" ? chatCur(m) : Math.min(m.cur, cards.length - 1);
    return at >= 0 ? at : null;
  }

  // Saves a note; the promise gives the note the daemon stored (its id is what undo removes).
  function addNote(text) {
    const m = meet.m;
    const params = { id: m.id };
    if (text) params.text = text;
    const card = m.phase === "live" ? cardNow(m) : null;
    if (card !== null) params.card = card;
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

  async function markNow() {
    // A second tap within a moment is the same mark.
    if (Date.now() - meet.lastMark < MARK_GAP_MS) {
      toast("방금 표시했어요.");
      return;
    }
    meet.lastMark = Date.now();
    const saving = addNote("");
    toast(hhmm(now()) + "에 표시했어요. 정리에서 보여요.", undoOf(saving));
    try {
      await saving;
      mrender();
    } catch (error) {
      meet.lastMark = 0;
      failed(error, "표시하지 못했어요.");
    }
  }

  async function saveMemo() {
    const text = meet.memoText.trim();
    if (!text) {
      toast("지금 표시만 눌러도 돼요.");
      return;
    }
    const saving = addNote(text);
    meet.memoText = "";
    toast("메모 저장됨 · " + hhmm(now()), undoOf(saving));
    try {
      await saving;
      mrender();
    } catch (error) {
      meet.memoText = meet.memoText || text;
      mrender();
      failed(error, "메모를 저장하지 못했어요.");
    }
  }

  async function removeNote(noteId) {
    const id = meet.m && meet.m.id;
    if (!id) return;
    try {
      await rpc("zephyr.meeting_note_rm", { id, note_id: noteId });
      const cur = meet.m;
      if (cur && cur.id === id) cur.notes = (cur.notes || []).filter((n) => n.id !== noteId);
      toast("지웠어요.");
      mrender();
    } catch (error) {
      // Already gone (a second undo) is what was asked.
      if (error && error.code === -32000) {
        const cur = meet.m;
        if (cur && cur.id === id) cur.notes = (cur.notes || []).filter((n) => n.id !== noteId);
        mrender();
        return;
      }
      failed(error, "지우지 못했어요.");
    }
  }

  async function endMeeting() {
    try {
      const m = await rpc("zephyr.meeting_end", { id: meet.m.id });
      enter(m);
    } catch (error) {
      failed(error, "끝내지 못했어요. 다시 눌러 주세요.");
    }
  }

  // The clock, and the break reminder of 편의 지원 (every 20 minutes).
  function meetingTick() {
    const m = meet.m;
    if (!m || m.phase !== "live" || $("meeting").hidden) return;
    for (const t of meet.times) t.textContent = timeText(m);
    if (flags(m).accom) {
      const n = Math.floor(elapsed(m) / BREAK_SECS);
      if (n > meet.breaks) {
        meet.breaks = n;
        toast("20분 지났어요. 잠깐 쉬어 가요.");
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
    meet.saved = "저장 중…";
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
      meet.saved = "저장됨";
      setSaved();
      return true;
    } catch (error) {
      meet.saved = "저장 못 함";
      setSaved();
      failed(error, "저장하지 못했어요. 고친 내용은 화면에 남아 있어요.");
      return false;
    }
  }

  function setSaved() {
    const node = $("meeting").querySelector(".mz-saved");
    if (node) node.textContent = meet.saved;
  }

  async function later() {
    if (await saveWrap()) {
      toast("나중에 목록에 넣었어요. 아무것도 나가지 않았어요.");
      toList();
    }
  }

  function goStep(n) {
    wrapOf(meet.m).step = n;
    saveWrapSoon();
    mrender();
  }

  function drawWrap(box, m) {
    const f = flags(m);
    const w = wrapOf(m);
    const sheet = el("section", "mz-sheet");
    const title = f.chat ? "회의 정리 · " + m.title
      : f.practice ? (f.iv ? "연습 돌아보기 · 면접" : "연습 돌아보기 · " + ((m.problem && m.problem.title) || "코딩"))
        : f.iv ? "면접 끝 · 한 줄 남기기" : "코딩테스트 끝 · 한 줄 남기기";
    sheet.setAttribute("aria-label", title);
    const head = el("div", "mz-row");
    head.append(el("h2", "mz-grow", title));
    if (!f.chat) head.append(badge(m)); // 연습 or 실전, with no switch: they are off from the end
    head.append(mbtn("", "mz-icon", later, { icon: "close", aria: "닫기 · 나중에", k: "wrap-close" }));
    sheet.append(head);
    if (f.chat) {
      const steps = el("ol", "mz-steps");
      steps.setAttribute("aria-label", "단계");
      ["1 요약", "2 할 일", "3 초안"].forEach((label, i) => {
        const li = el("li", "", label);
        if (w.step === i + 1) li.setAttribute("aria-current", "step");
        steps.append(li);
      });
      sheet.append(steps);
      if (w.step === 1) wrapSummary(sheet, w, "요약이 맞나요?");
      else if (w.step === 2) wrapActions(sheet, w);
      else wrapDraft(sheet, m, w);
    } else {
      wrapReview(sheet, m, w, f);
    }
    sheet.append(el("p", "mz-saved", meet.saved));
    sheet.append(el("p", "mz-sub", "아무것도 보내지 않아요. 복사하거나 메일 창을 열어 직접 보내요."));
    box.append(sheet);
    box.append(deleteRow());
  }

  function wrapSummary(sheet, w, heading) {
    sheet.append(el("h3", "", heading));
    if (!w.summary.length) sheet.append(el("p", "mz-sub", "적은 메모가 없어서 비어 있어요. 한 줄 적어도 되고 비워 둬도 돼요."));
    const list = el("ul", "mz-rows");
    w.summary.forEach((line, i) => {
      const li = el("li", "mz-cardrow");
      const text = input("text", line, "", (v) => { w.summary[i] = v; saveWrapSoon(); }, { max: 560, k: "sum-" + i, aria: "요약 " + (i + 1) });
      text.classList.add("mz-text-in");
      li.append(text, mbtn("", "mz-icon", () => { w.summary.splice(i, 1); saveWrapSoon(); mrender(); }, { icon: "trash", aria: "요약 " + (i + 1) + " 지우기", k: "sum-rm-" + i }));
      list.append(li);
    });
    sheet.append(list);
    sheet.append(mbtn("+ 한 줄 추가", "", () => {
      w.summary.push("");
      mrender();
      const again = $("meeting").querySelector('[data-k="sum-' + (w.summary.length - 1) + '"]');
      if (again) again.focus();
    }, { k: "sum-add" }));
    if (meet.m.kind === "chat") {
      const foot = el("div", "mz-foot");
      foot.append(mbtn("나중에", "", later, { k: "later" }), mbtn("맞아요", "mz-primary", () => goStep(2), { k: "to2" }));
      sheet.append(foot);
    }
  }

  function wrapActions(sheet, w) {
    sheet.append(el("h3", "", "할 일 · 1–3개"));
    if (!w.actions.length) sheet.append(el("p", "mz-sub", "찾은 할 일이 없어요. 하나 적어 둘까요?"));
    w.actions.forEach((a, i) => {
      const row = el("div", "mz-cardrow");
      const box = el("input");
      box.type = "checkbox";
      box.checked = a.on !== false;
      box.dataset.k = "act-on-" + i;
      box.setAttribute("aria-label", "할 일 " + (i + 1) + " 넣기");
      box.addEventListener("change", () => { a.on = box.checked; saveWrapSoon(); });
      const text = input("text", a.text, "할 일", (v) => { a.text = v; saveWrapSoon(); }, { max: 500, k: "act-" + i, aria: "할 일 " + (i + 1) });
      text.classList.add("mz-text-in");
      const due = input("text", a.due, "언제 · 미정", (v) => { a.due = v; saveWrapSoon(); }, { max: 40, k: "due-" + i, aria: "할 일 " + (i + 1) + " 언제" });
      due.classList.add("mz-kw-in");
      row.append(box, text, due, mbtn("", "mz-icon", () => { w.actions.splice(i, 1); saveWrapSoon(); mrender(); }, { icon: "trash", aria: "할 일 " + (i + 1) + " 지우기", k: "act-rm-" + i }));
      sheet.append(row);
    });
    sheet.append(mbtn("+ 할 일 추가", "", () => {
      w.actions.push({ text: "", due: "", on: true });
      mrender();
      const again = $("meeting").querySelector('[data-k="act-' + (w.actions.length - 1) + '"]');
      if (again) again.focus();
    }, { disabled: w.actions.length >= 3, k: "act-add" }));
    const foot = el("div", "mz-foot");
    foot.append(mbtn("이전", "", () => goStep(1), { icon: "back", k: "to1" }), mbtn("다음", "mz-primary", () => goStep(3), { k: "to3" }));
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
    sheet.append(el("h3", "", (m.person ? m.person + "에게" : "") + " 보낼 초안"));
    const link = el("a", "mz-link", "메일 작성 창 열기");
    const refresh = () => { link.href = mailto(d); };
    sheet.append(field("받는 사람", input("email", d.to, "메일 주소 (안 써도 돼요)", (v) => { d.to = v; refresh(); saveWrapSoon(); }, { max: 200, k: "to" })));
    sheet.append(field("제목", input("text", d.subject, "", (v) => { d.subject = v; refresh(); saveWrapSoon(); }, { max: 200, k: "subject" })));
    sheet.append(field("초안", input("textarea", d.body, "", (v) => { d.body = v; refresh(); saveWrapSoon(); }, { rows: 8, max: 16000, k: "body" })));
    refresh();
    link.dataset.k = "mail";
    link.addEventListener("click", () => saveWrap());
    const foot = el("div", "mz-row");
    foot.append(mbtn("이전", "", () => goStep(2), { icon: "back", k: "to2b" }), el("span", "mz-grow"),
      mbtn("나중에", "", later, { k: "later" }), mbtn("복사", "mz-primary", () => copyText((d.subject ? d.subject + "\n\n" : "") + d.body), { k: "copy" }), link);
    sheet.append(foot);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("초안을 복사했어요. 보내기는 직접 해요.");
    } catch (_) {
      const area = $("meeting").querySelector('[data-k="body"]');
      if (area) {
        area.focus();
        area.select();
      }
      toast("복사하지 못했어요. 글을 골라 두었으니 직접 복사해 주세요.");
    }
  }

  function wrapReview(sheet, m, w, f) {
    const took = Math.floor(elapsed(m) / 60); // as the live timer counted it
    const facts = el("ul", "mz-facts");
    const rows = [["걸린 시간", took + "분 / " + m.minutes + "분"]];
    if (f.practice) rows.push(["열어 본 힌트", (m.rungs || 0) + "/3단계"]);
    else rows.push(["답·힌트", "꺼져 있었어요"]);
    if (f.code && f.practice) rows.push(["답 코드", (m.rungs || 0) >= 3 ? "봤어요" : "안 봤어요"]);
    if (f.code && m.problem) rows.push(["요구사항 체크", (m.reqs_done || []).length + "/" + (m.problem.n_reqs || 0)]);
    for (const [k, v] of rows) {
      const li = el("li");
      li.append(el("span", "mz-sub", k), el("span", "", v));
      facts.append(li);
    }
    sheet.append(facts);
    if (f.real) sheet.append(el("p", "mz-sub", "실전에서는 아무것도 듣거나 적지 않았어요. 기억날 때 한 줄만 남겨 두세요."));
    wrapSummary(sheet, w, f.real ? "한 줄 남기기" : "내 메모");
    if (!w.actions.length) {
      w.actions.push({ text: f.code && f.practice && (m.rungs || 0) >= 3 ? "내일 답 없이 다시 풀기" : "", due: "", on: true });
    }
    const next = w.actions[0];
    sheet.append(field("다음에 할 것 하나", input("text", next.text, "예: 내일 답 없이 다시 풀기", (v) => { next.text = v; saveWrapSoon(); }, { max: 500, k: "next-one" })));
    const foot = el("div", "mz-foot");
    foot.append(mbtn("나중에", "", later, { k: "later" }), mbtn("저장", "mz-primary", async () => {
      if (await saveWrap()) toast("돌아보기를 저장했어요.");
    }, { k: "save-review" }));
    sheet.append(foot);
  }

  // ---- meeting: deleting ----

  function deleteRow() {
    const row = el("div", "mz-row");
    if (!meet.confirmDel) {
      row.append(mbtn("이 회의 기록 지우기", "mz-quiet mz-danger", () => { meet.confirmDel = true; mrender(); }, { icon: "trash", k: "del" }));
      return row;
    }
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "지우기 확인");
    row.append(el("span", "mz-grow", "카드, 메모, 정리까지 모두 바로 지워요. 되돌릴 수 없어요."));
    row.append(mbtn("취소", "", () => { meet.confirmDel = false; mrender(); }, { k: "del-no" }));
    row.append(mbtn("지우기", "mz-cap mz-destroy", deleteMeeting, { icon: "trash", k: "del-yes" }));
    return row;
  }

  async function deleteMeeting() {
    const id = (meet.m && meet.m.id) || (meet.d && meet.d.id);
    if (!id) return toList();
    try {
      await rpc("zephyr.meeting_delete", { id });
      if (meet.live && meet.live.id === id) meet.live = null;
      clearTimeout(meet.saveT);
      toast("회의 기록을 지웠어요.");
      toList();
    } catch (error) {
      failed(error, "지우지 못했어요.");
    }
  }

  // ---- meeting: keys and wiring ----

  function typing(target) {
    if (!target || !target.matches) return false;
    return target.matches("input, textarea, select, [contenteditable], [contenteditable] *");
  }

  function wireMeeting() {
    const t = el("div");
    t.id = "mz-toast";
    t.setAttribute("role", "status");
    t.setAttribute("lang", "ko");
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
      } else if (event.key === "Escape" && meet.overlay) {
        event.preventDefault();
        toggleOverlay();
      } else if (event.key === " " && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !typing(event.target)) {
        event.preventDefault();
        if (!event.repeat) press();
      }
    });
    setInterval(meetingTick, 5000);
  }

  // A reconnect reads the open meeting again (one client a meeting; no pushes in M0).
  function meetingOnline() {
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
