// A stand-in daemon for the UI test: serves the exported web build and speaks the same HTTP
// routes and WebSocket JSON-RPC as crates/zephyr/src/web/*.rs and attach.rs, and verifies
// passkeys by the same rules as passkey.rs (rpIdHash, origin, UP+UV(+AT), ES256, counter).
//
// Test-only surface: /__test/state (everything recorded: prompts, decided, keys, model, failures),
// /__test/drop|allow|expire (socket and cookie faults), /__test/history?n=K (long transcript),
// /__test/propose (a waiting approval; age_secs, expires_in_secs and once override 5, 86000 and
// true; signed, class and kind default to the card, 'run' and none; status and due_at pass through), /__test/unpropose {id}. Slash commands (/new /model X /compact /retry /undo /pause /resume) are recorded in
// `prompts` and answered with a zephyr_reply, no run, like the daemon; `/model X` also sets
// st.model, which the next snapshot carries; /undo drops the last exchange from the history and
// /retry drops it and runs it again. Prompts are kept in the history (with a bash tool call), and
// `tall reply` answers with 15 paragraphs. zephyr.models lists test-model, other-model and a long provider/dated id.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const sha = (buf) => crypto.createHash('sha256').update(buf).digest();
const SPKI = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };

function createStub({ dist, port = 0 }) {
  const st = {
    host: '', code: 'ABCD-1234', challenges: new Map(), signs: new Map(), keys: [], cookies: new Set(),
    sockets: new Set(), blocked: false, proposals: [], decided: [], prompts: [], uploads: [], loginCount: 0, busy: false,
    stopped: 0, paused: false, log: [], model: 'test-model', failures: [],
    history: [{ role: 'user', content: 'earlier question', origin: { channel: 'chat' } }, { role: 'assistant', content: [{ type: 'text', text: 'earlier answer' }] }],
  };
  const fail = (m) => { st.failures.push(m); return m; };

  const checkClient = (b, type, challenge) => {
    const cd = JSON.parse(Buffer.from(b.clientDataJSON, 'base64url').toString());
    if (cd.type !== type) return fail('wrong type');
    if (cd.challenge !== challenge) return fail('wrong challenge');
    if (cd.origin !== `https://${st.host}`) return fail('wrong origin');
    return null;
  };
  const checkAuth = (ad, need) => {
    if (ad.length < 37) return fail('short authenticator data');
    if (!ad.subarray(0, 32).equals(sha(st.host))) return fail('wrong rp');
    for (const [flag, why] of [[1, 'no user presence'], [4, 'no user verification'], [0x40, 'no attested credential']]) {
      if (need & flag && !(ad[32] & flag)) return fail(why);
    }
    return null;
  };
  const verifyAssertion = (b, challenge) => {
    const key = st.keys.find((k) => k.id === b.id);
    if (!key) return fail('unknown credential');
    const bad = checkClient(b, 'webauthn.get', challenge);
    if (bad) return bad;
    const ad = Buffer.from(b.authenticatorData, 'base64url');
    const badAuth = checkAuth(ad, 5);
    if (badAuth) return badAuth;
    const msg = Buffer.concat([ad, sha(Buffer.from(b.clientDataJSON, 'base64url'))]);
    const pub = crypto.createPublicKey({ key: Buffer.concat([SPKI, key.point]), format: 'der', type: 'spki' });
    if (!crypto.createVerify('SHA256').update(msg).verify(pub, Buffer.from(b.signature, 'base64url'))) return fail('bad signature');
    const count = ad.readUInt32BE(33);
    if ((count !== 0 || key.count !== 0) && count <= key.count) return fail('sign count went back');
    key.count = count;
    return null;
  };

  const cookieOf = (req) => (/(?:^|; )zephyr=([^;]+)/.exec(req.headers.cookie || '') || [])[1];
  const authed = (req) => st.cookies.has(cookieOf(req));
  const session = () => {
    const t = b64(crypto.randomBytes(24));
    st.cookies.add(t);
    return `zephyr=${t}; Path=/; HttpOnly; SameSite=Strict`;
  };
  const send = (res, code, obj, headers = {}) => {
    res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(obj));
  };
  const readBody = (req) => new Promise((ok) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => ok(s ? JSON.parse(s) : {})); });

  const snapshot = () => ({
    model: st.model, paused: st.paused, proposals: st.proposals.length, queue: [], jobs: [{ name: 'daily review', next_unix: Math.floor(Date.now() / 1000) + 3600 }],
    run: st.busy ? { busy: true, since_unix_ms: Date.now() - 3000, current_tool: 'bash', tools_done: 1 } : { busy: false },
  });
  // `signed` is the card less its countdown, as router.rs proposal_json gives it; it is what the app shows and signs.
  const proposalView = (p) => ({ id: p.id, card: p.card, signed: p.signed ?? p.card, class: p.class ?? 'run', kind: p.kind, summary: p.summary, status: p.status || 'pending', due_at: p.due_at, age_secs: p.age_secs ?? 5, expires_in_secs: p.expires_in_secs ?? 86000, once: p.once ?? true, strong: false });
  const broadcast = (event) => { for (const ws of st.sockets) ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { event } })); };
  const status = () => broadcast({ type: 'zephyr_status', snapshot: snapshot() });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p.startsWith('/__test/')) {
      if (p === '/__test/state') return send(res, 200, { ...st, challenges: undefined, signs: undefined, sockets: st.sockets.size, cookies: undefined, keys: st.keys.map((k) => ({ id: k.id, count: k.count })) });
      if (p === '/__test/drop') { st.blocked = true; for (const ws of st.sockets) ws.terminate(); return send(res, 200, {}); }
      if (p === '/__test/allow') { st.blocked = false; return send(res, 200, {}); }
      if (p === '/__test/expire') { st.cookies.clear(); for (const ws of st.sockets) ws.terminate(); return send(res, 200, {}); }
      if (p === '/__test/history') { // ?n=K: K long exchanges (an unbroken word included) for the overflow pass
        const n = Number(url.searchParams.get('n') || 0), long = 'lorem ipsum dolor sit amet '.repeat(12);
        st.history = [];
        for (let i = 0; i < n; i++) st.history.push({ role: 'user', content: `question ${i} ${long}`, origin: { channel: 'chat' } }, { role: 'assistant', content: [{ type: 'text', text: `answer ${i} ${long}\n\n\`https://example.com/${'x'.repeat(80)}\` ${'W'.repeat(60)}` }] });
        if (!n) st.history = [];
        return send(res, 200, {});
      }
      if (p === '/__test/unpropose') { // a card handled elsewhere: gone from the list
        const b = await readBody(req);
        st.proposals = st.proposals.filter((x) => x.id !== b.id);
        status();
        return send(res, 200, {});
      }
      if (p === '/__test/propose') {
        const b = await readBody(req);
        st.proposals.push({ id: b.id, summary: b.summary, card: b.card, signed: b.signed, class: b.class, kind: b.kind, status: b.status, due_at: b.due_at, age_secs: b.age_secs, expires_in_secs: b.expires_in_secs, once: b.once });
        status();
        return send(res, 200, {});
      }
    }
    // The daemon's upload (web/mod.rs `upload`): raw bytes, the name percent-encoded in X-Zephyr-Name.
    if (req.method === 'POST' && p === '/api/upload') {
      if (!authed(req)) return send(res, 401, { error: 'sign in first' });
      if (req.headers['content-type'] !== 'application/octet-stream') return send(res, 415, { error: 'raw bytes only' });
      const name = decodeURIComponent(req.headers['x-zephyr-name'] || 'file');
      let bytes = 0;
      for await (const chunk of req) bytes += chunk.length;
      st.uploads.push({ name, bytes });
      return send(res, 200, { line: `[attached file: /home/zephyr/inbox/${name}]` });
    }
    if (req.method === 'POST' && p.startsWith('/api/')) {
      if (req.headers['content-type'] !== 'application/json') return send(res, 415, { error: 'json only' });
      const body = await readBody(req);
      if (p === '/api/enrol/start') {
        if (body.code !== st.code) return send(res, 403, { error: 'wrong enrolment code' });
        const challenge = b64(crypto.randomBytes(32)), id = b64(crypto.randomBytes(12));
        st.challenges.set(id, { kind: 'enrol', challenge });
        return send(res, 200, { challengeId: id, publicKey: { challenge, rp: { id: st.host, name: st.host }, user: { id: b64(Buffer.from('zephyr owner')), name: 'zephyr owner', displayName: 'zephyr owner' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, attestation: 'none', timeout: 120000, excludeCredentials: [] } });
      }
      if (p === '/api/enrol/finish') {
        const c = st.challenges.get(body.challengeId); st.challenges.delete(body.challengeId);
        if (!c || c.kind !== 'enrol') return send(res, 403, { error: 'stale challenge' });
        const bad = checkClient(body, 'webauthn.create', c.challenge) || checkAuth(Buffer.from(body.authenticatorData, 'base64url'), 5 | 0x40);
        if (bad) return send(res, 403, { error: bad });
        const ad = Buffer.from(body.authenticatorData, 'base64url');
        const len = ad.readUInt16BE(53);
        if (!ad.subarray(55, 55 + len).equals(Buffer.from(body.id, 'base64url'))) return send(res, 403, { error: fail('credential id differs') });
        if (body.alg !== -7) return send(res, 403, { error: fail('not ES256') });
        const spki = Buffer.from(body.publicKey, 'base64url');
        if (!spki.subarray(0, 26).equals(SPKI) || spki.length !== 91) return send(res, 403, { error: fail('not a P-256 key') });
        st.keys.push({ id: body.id, point: spki.subarray(26), count: 0 });
        return send(res, 200, { name: body.name || 'passkey-1' }, { 'Set-Cookie': session() });
      }
      if (p === '/api/login/start') {
        const challenge = b64(crypto.randomBytes(32)), id = b64(crypto.randomBytes(12));
        st.challenges.set(id, { kind: 'login', challenge });
        return send(res, 200, { challengeId: id, publicKey: { challenge, rpId: st.host, timeout: 120000, userVerification: 'required' } });
      }
      if (p === '/api/login/finish') {
        const c = st.challenges.get(body.challengeId); st.challenges.delete(body.challengeId);
        if (!c || c.kind !== 'login') return send(res, 403, { error: 'stale challenge' });
        const bad = verifyAssertion(body, c.challenge);
        if (bad) return send(res, 403, { error: bad });
        st.loginCount++;
        return send(res, 200, { name: 'phone' }, { 'Set-Cookie': session() });
      }
      if (!authed(req)) return send(res, 401, { error: 'sign in first' });
      if (p === '/api/logout') { st.cookies.delete(cookieOf(req)); return send(res, 200, {}); }
      return send(res, 404, {});
    }
    if (p === '/api/push/key') return authed(req) ? send(res, 200, { key: 'AAAA' }) : send(res, 401, { error: 'sign in first' });
    if (p.startsWith('/api/')) return send(res, 404, {});
    // static
    let file = path.join(dist, p === '/' ? 'index.html' : p);
    if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/api/ws' || !authed(req) || st.blocked) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      st.sockets.add(ws);
      ws.on('close', () => st.sockets.delete(ws));
      ws.on('message', (raw) => onMessage(ws, JSON.parse(raw.toString())));
    });
  });

  const reply = (ws, id, result) => ws.send(JSON.stringify({ jsonrpc: '2.0', id, result }));
  const fault = (ws, id, message) => ws.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message } }));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function runPrompt(text) {
    st.busy = true; status();
    const user = { role: 'user', content: [{ type: 'text', text }], origin: { channel: 'web' } };
    st.history.push(user);
    broadcast({ type: 'message_end', message: user });
    broadcast({ type: 'agent_start' });
    broadcast({ type: 'tool_execution_start', toolName: 'bash' });
    st.history.push({ role: 'assistant', content: [{ type: 'toolCall', id: 't' + st.history.length, name: 'bash', arguments: {} }] }, { role: 'toolResult', toolName: 'bash', content: [{ type: 'text', text: 'ok' }], isError: false });
    await sleep(150);
    broadcast({ type: 'tool_execution_end', toolName: 'bash', isError: false });
    // `tall reply`: 15 paragraphs, taller than the screen (the follow-after-a-tall-reply test).
    const full = text === 'tall reply'
      ? Array.from({ length: 15 }, (_, i) => `Paragraph ${i + 1}: ` + 'a sentence that fills the line. '.repeat(4)).join('\n\n')
      : '안녕하세요! You said **' + text + '** and here is `code`:\n```\nls -la\n```\nSee https://example.com/x.';
    broadcast({ type: 'message_start', message: { role: 'assistant', content: [{ type: 'text', text: '' }] } });
    for (const n of [12, 30, full.length]) {
      await sleep(250);
      if (st.stopRequested) break;
      broadcast({ type: 'message_update', message: { role: 'assistant', content: [{ type: 'text', text: full.slice(0, n) }] } });
    }
    const said = { role: 'assistant', content: [{ type: 'text', text: st.stopRequested ? full.slice(0, 30) : full }], ...(st.stopRequested ? { stopReason: 'aborted' } : {}) };
    st.history.push(said);
    broadcast({ type: 'message_end', message: said });
    st.stopRequested = false;
    st.busy = false;
    broadcast({ type: 'agent_settled' });
    status();
  }

  function onMessage(ws, m) {
    const { id, method, params = {} } = m;
    if (method === 'zephyr.subscribe') {
      reply(ws, id, { subscriptionId: 1, sessionId: 'main', status: 'subscribed', messages: st.history });
      ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { event: { type: 'ready' } } }));
      return status();
    }
    if (method === 'send') {
      const c = params.command || {};
      if (c.type === 'prompt' && c.content === '/new') { // a command: the daemon answers with a notice, no run
        st.prompts.push(c.content); st.history = []; reply(ws, id, { ok: true });
        return broadcast({ type: 'zephyr_reply', text: '[zephyr] new conversation from the next message; memory and rules are kept', command: '/new' });
      }
      const cmd = c.type === 'prompt' && /^\/(model|compact|retry|undo|pause|resume)\b/.exec(c.content);
      if (cmd) {
        st.prompts.push(c.content); reply(ws, id, { ok: true });
        if (cmd[1] === 'pause' || cmd[1] === 'resume') st.paused = cmd[1] === 'pause';
        if (cmd[1] === 'model') st.model = c.content.slice(7).trim();
        // As the daemon: /undo drops the last exchange from the session, /retry drops it and runs its text again.
        const at = st.history.map((m) => m.role).lastIndexOf('user');
        const last = at >= 0 && (cmd[1] === 'undo' || cmd[1] === 'retry') ? st.history.splice(at)[0] : null;
        // `command` is the command's whole text, as router.rs `show` sends it.
        broadcast({ type: 'zephyr_reply', text: `[zephyr] ${c.content} done`, command: c.content });
        status();
        if (cmd[1] === 'retry' && last) void runPrompt(typeof last.content === 'string' ? last.content : last.content[0].text);
        return;
      }
      if (c.type === 'prompt') { st.prompts.push(c.content); reply(ws, id, { ok: true }); void runPrompt(c.content); return; }
      if (c.type === 'abort') { st.stopped++; st.stopRequested = true; return reply(ws, id, { ok: true }); }
    }
    if (method === 'zephyr.models') return reply(ws, id, { accounts: [{ name: 'a', model: st.model, models: ['test-model', 'other-model', 'anthropic/claude-sonnet-4-5-20250929-thinking'] }] });
    if (method === 'zephyr.proposals') return reply(ws, id, { proposals: st.proposals.map(proposalView) });
    if (method === 'zephyr.settings') return reply(ws, id, { sections: [
      { name: 'Model', settings: [{ key: 'model', label: 'Model', kind: { type: 'model' }, value: 'test-model', source: 'you', access: 'read-only' }] },
      { name: 'Approvals', settings: [
        // As router.rs's settings_json: the presets are approvals.rs's, and a class nobody set carries the value in effect.
        { key: 'approvals.preset', label: 'Preset', kind: { type: 'choice', options: ['manual', 'semi', 'full'] }, value: 'semi', source: 'default', help: 'How much waits for you.' },
        { key: 'approvals.money', label: 'Payments', kind: { type: 'optional', inner: { type: 'mode' } }, value: 'ask', source: 'preset', help: 'Payments the agent makes.' },
      ] },
    ] });
    if (method === 'zephyr.activity') {
      // As activity.rs writes them: `HH:MM KIND SUBJECT[ STATUS]: TEXT`, with `at` in unix seconds.
      const at = (ago) => { const t = Math.floor(Date.now() / 1000) - ago; const d = new Date(t * 1000); return { at: t, hm: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }; };
      const a = at(120), b = at(3600);
      return reply(ws, id, { entries: [
        { at: a.at, kind: 'tool', line: `${a.hm} tool main: bash {"command":"ls -la"}` }, // the audit's `TOOL ARGS`
        { at: b.at, kind: 'setting', line: `${b.hm} setting model: model set to test-model` },
      ], next: null });
    }
    if (method === 'zephyr.web_challenge') {
      const p = st.proposals.find((x) => x.id === params.id);
      if (!p) return fault(ws, id, `no proposal #${params.id} is waiting`);
      if (params.card_sha256 !== sha(Buffer.from(p.signed ?? p.card)).toString('hex')) return fault(ws, id, 'the card changed; look at it again');
      const challenge = b64(sha(Buffer.from(JSON.stringify({ op: params.op, id: params.id, verb: params.verb, card: params.card_sha256, n: crypto.randomBytes(8).toString('hex') }))));
      const cid = b64(crypto.randomBytes(12));
      st.signs.set(cid, { challenge, id: params.id, verb: params.verb });
      return reply(ws, id, { challengeId: cid, publicKey: { challenge, rpId: st.host, timeout: 120000, userVerification: 'required', allowCredentials: st.keys.map((k) => ({ type: 'public-key', id: k.id })) } });
    }
    if (method === 'zephyr.decide') {
      const p = st.proposals.find((x) => x.id === params.id);
      if (!p) return reply(ws, id, { ok: false, text: `no proposal #${params.id} is waiting` });
      if (params.verb === 'ok' || params.verb === 'once') {
        if (!params.assertion) return fault(ws, id, 'approve with your passkey');
        const s = st.signs.get(params.challengeId); st.signs.delete(params.challengeId);
        if (!s || s.id !== params.id || s.verb !== params.verb) return fault(ws, id, 'that signature is for another request');
        const bad = verifyAssertion(params.assertion, s.challenge);
        if (bad) return fault(ws, id, 'the passkey signature did not verify: ' + bad);
      }
      st.proposals = st.proposals.filter((x) => x.id !== params.id);
      st.decided.push({ id: params.id, verb: params.verb, signed: !!params.assertion });
      reply(ws, id, { ok: true, text: params.verb === 'no' ? `denied #${params.id}` : `approved #${params.id}` });
      return status();
    }
    return ws.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } }));
  }

  return new Promise((ok) => server.listen(port, '127.0.0.1', () => {
    st.host = `127.0.0.1:${server.address().port}`;
    ok({ st, port: server.address().port, host: st.host, close: () => { for (const ws of st.sockets) ws.terminate(); server.close(); } });
  }));
}

module.exports = { createStub };

if (require.main === module) {
  createStub({ dist: path.resolve(__dirname, '../../dist'), port: Number(process.env.PORT || 4400) }).then((s) => console.log('stub on http://' + s.host));
}
