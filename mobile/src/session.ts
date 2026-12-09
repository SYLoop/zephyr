// The app's whole state, in one external store (no state library): what app.js keeps in `state`.
import * as Crypto from 'expo-crypto';
import { AppState } from 'react-native';
import { Client, cleanHost, said } from './api';
import { Proposal, cardHash } from './card';
import { clean } from './markdown';
import * as passkey from './passkey';
import * as push from './push';

export type Item =
  // band: a user message's channel, a notice's command (`/model x`); stopped: a reply cut short by Stop
  | { key: number; kind: 'user' | 'agent' | 'notice'; text: string; band?: string; stopped?: boolean }
  | { key: number; kind: 'tools'; text: string };

export type Phase = 'loading' | 'setup' | 'signin' | 'app';
export type View = {
  phase: Phase;
  host: string;
  note: string;
  linked: boolean;
  items: Item[];
  snapshot: any;
  proposals: Proposal[];
  held: number | null;
  busy: boolean;
  pushOn: boolean;
};

export const textOf = (m: any): string => {
  if (!m) return '';
  if (typeof m.text === 'string') return m.text;
  if (typeof m.content === 'string') return m.content;
  if (!Array.isArray(m.content)) return '';
  return m.content.filter((p: any) => p && p.type === 'text').map((p: any) => p.text || '').join('');
};
const role = (m: any): string => (m && (m.kind || m.role)) || '';

/** A run's tool line: `2 tools · bash ×2`, then ` · 1.2s` (` · failed · 1.2s`) once timed, or ` · failed` untimed. */
export function toolText(names: string[], failed: boolean, secs?: number): string {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) || 0) + 1);
  const list = Array.from(counts, ([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(', ');
  let line = `${names.length} ${names.length === 1 ? 'tool' : 'tools'} · ${list}`;
  if (secs !== undefined) line += ` · ${failed ? 'failed · ' : ''}${secs.toFixed(1)}s`;
  else if (failed) line += ' · failed';
  return clean(line);
}
// Commands that change the session's messages: the transcript is read again after their reply.
const REWRITES = /^\/(undo|retry|compact)\b/;

export class Session {
  view: View = { phase: 'loading', host: '', note: '', linked: false, items: [], snapshot: null, proposals: [], held: null, busy: false, pushOn: false };
  private listeners = new Set<() => void>();
  client: Client | null = null;
  private key = 1;
  private live: number | null = null;
  private turn: { key: number; names: string[]; started: number; failed: boolean } | null = null;
  private clearAtSettle = false;
  private ran: number | null = null; // this run's last reply, marked if the run is stopped

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getView = () => this.view;
  private set(patch: Partial<View>) {
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((f) => f());
  }

  async init() {
    AppState.addEventListener('change', (s) => {
      // A hidden app closes its socket; replies arrive by push instead (as in the PWA).
      if (!this.client) return;
      if (s === 'active') this.client.start();
      else if (s === 'background') this.client.stop();
    });
    const id = await passkey.loadIdentity();
    if (!id) return this.set({ phase: 'setup' });
    this.attach(id.host);
  }

  private attach(host: string) {
    this.client?.stop();
    const c = new Client(host);
    this.client = c;
    c.onLink = (up) => this.set({ linked: up });
    c.onSignedOut = () => this.set({ phase: 'signin', host, note: '' });
    c.onEvent = (e) => this.onEvent(e);
    c.onSubscribed = (sub) => {
      this.renderHistory(sub.messages || []);
      void this.loadProposals();
      void this.syncPush();
    };
    this.set({ host, phase: 'app', linked: false });
    c.start();
  }

  async enrol(hostInput: string, code: string, name: string) {
    const host = cleanHost(hostInput);
    if (!host || !code.trim()) return this.set({ note: 'enter the address and the code from /web enrol' });
    this.set({ busy: true, note: '' });
    try {
      const client = new Client(host);
      await passkey.enrol(client, code.trim(), name.trim(), Crypto.getRandomBytes);
      this.set({ busy: false });
      this.attach(host);
    } catch (e) {
      this.set({ busy: false, note: said(e) });
    }
  }

  async signIn() {
    if (!this.client) return;
    this.set({ busy: true, note: '' });
    try {
      await passkey.login(this.client);
      this.set({ busy: false });
      this.attach(this.client.host);
    } catch (e: any) {
      this.set({ busy: false, note: e?.cancelled ? '' : said(e) });
    }
  }

  async signOut() {
    await push.unregister(this.client!).catch(() => null);
    await this.client?.http('POST', '/api/logout', {}).catch(() => null);
    this.client?.stop();
    this.set({ phase: 'signin', linked: false, note: 'signed out' });
  }

  /** Forgets this device's passkey (the owner removes it from the daemon with `/web rm`). */
  async forget() {
    await push.unregister(this.client!).catch(() => null);
    this.client?.stop();
    await passkey.forget();
    this.client = null;
    this.set({ phase: 'setup', items: [], proposals: [], snapshot: null, linked: false, note: '' });
  }

  rpc = <T = any>(method: string, params: object = {}) => {
    if (!this.client) return Promise.reject({ message: 'not connected; trying again' });
    return this.client.rpc<T>(method, params);
  };

  // ---- transcript ----

  private add(item: { kind: Item['kind']; text: string; band?: string }): number {
    const key = this.key++;
    this.set({ items: [...this.view.items, { ...item, key } as Item] });
    return key;
  }
  private update(key: number, text: string) {
    this.set({ items: this.view.items.map((i) => (i.key === key ? ({ ...i, text } as Item) : i)) });
  }
  private stopped(key: number | null) {
    if (key !== null) this.set({ items: this.view.items.map((i) => (i.key === key && i.kind === 'agent' ? { ...i, stopped: true } : i)) });
  }

  /** The session's messages as the live stream draws them: one tool line per turn (at its first call), untimed. */
  private renderHistory(messages: any[]) {
    this.live = null;
    this.turn = null;
    const items: Item[] = [];
    let tools: { at: number; names: string[]; failed: boolean } | null = null;
    const line = () => tools && (items[tools.at] = { key: items[tools.at].key, kind: 'tools', text: toolText(tools.names, tools.failed) });
    for (const m of messages) {
      const text = textOf(m);
      if (role(m) === 'user') {
        tools = null;
        items.push({ key: this.key++, kind: 'user', text, band: m.origin?.channel || 'you' });
      } else if (role(m) === 'assistant') {
        if (text.trim()) items.push({ key: this.key++, kind: 'agent', text, ...(m.stopReason === 'aborted' ? { stopped: true } : {}) });
        const calls = Array.isArray(m.content) ? m.content.filter((p: any) => p && p.type === 'toolCall') : [];
        if (calls.length && !tools) tools = { at: items.push({ key: this.key++, kind: 'tools', text: '' }) - 1, names: [], failed: false };
        for (const p of calls) tools!.names.push(String(p.name || 'tool'));
        line();
      } else if (role(m) === 'toolResult' && m.isError && tools) {
        tools.failed = true;
        line();
      }
    }
    this.set({ items });
  }

  /** `zephyr.subscribe` again on the same socket: the daemon's history replaces the transcript, and the live stream goes on. */
  private async reread() {
    try {
      const sub = await this.rpc('zephyr.subscribe');
      this.renderHistory(sub.messages || []);
    } catch {
      // the next reconnect reads it again
    }
  }

  private toolLine(done: boolean) {
    const t = this.turn;
    if (!t) return;
    this.update(t.key, toolText(t.names, t.failed, done ? (Date.now() - t.started) / 1000 : undefined));
  }

  onEvent(e: any) {
    switch (e.type) {
      case 'zephyr_status': {
        const before = this.view.snapshot ? this.view.snapshot.proposals : -1;
        this.set({ snapshot: e.snapshot || {} });
        if ((e.snapshot?.proposals || 0) !== before) void this.loadProposals();
        break;
      }
      case 'zephyr_reply': {
        const n = { kind: 'notice' as const, text: String(e.text || ''), band: e.command || undefined };
        // After /undo, /retry or /compact the shown exchange may be gone: read the history again, then the reply.
        if (REWRITES.test(String(e.command || ''))) void this.reread().then(() => this.add(n));
        else this.add(n);
        void this.loadProposals();
        break;
      }
      case 'agent_start':
        this.turn = null;
        this.live = null;
        this.ran = null;
        break;
      case 'message_start':
      case 'message_update':
      case 'message_end': {
        const m = e.message;
        if (role(m) === 'user') {
          if (e.type === 'message_end') this.add({ kind: 'user', text: textOf(m), band: m.origin?.channel || 'you' });
          break;
        }
        if (role(m) !== 'assistant') break;
        const text = textOf(m);
        if (this.live === null && text.trim()) this.live = this.ran = this.add({ kind: 'agent', text });
        else if (this.live !== null) this.update(this.live, text);
        if (e.type === 'message_end' && m.stopReason === 'aborted') this.stopped(this.live);
        if (e.type === 'message_end') this.live = null;
        break;
      }
      case 'tool_execution_start':
        if (!this.turn) this.turn = { key: this.add({ kind: 'tools', text: '' }), names: [], started: Date.now(), failed: false };
        this.turn.names.push(String(e.toolName || 'tool'));
        this.toolLine(false);
        break;
      case 'tool_execution_end':
        if (this.turn && e.isError) this.turn.failed = true;
        break;
      case 'agent_settled':
      case 'agent_end':
        if (e.aborted || e.outcome === 'aborted') this.stopped(this.ran);
        this.ran = null;
        this.toolLine(true);
        this.turn = null;
        this.live = null;
        if (this.clearAtSettle) this.clear();
        break;
    }
  }

  async send(text: string): Promise<boolean> {
    const t = text.trim();
    if (!t) return false;
    try {
      await this.rpc('send', { sessionId: 'main', command: { type: 'prompt', content: t } });
      return true;
    } catch (e) {
      this.add({ kind: 'notice', text: said(e) });
      return false;
    }
  }

  /** A file picked to send (app.js's "File"): saved for the agent, its line returned for the draft; a failure is a notice naming the file. */
  async upload(name: string, uri: string, size?: number): Promise<string | null> {
    try {
      if (!this.client) throw { message: 'not connected; trying again' };
      if ((size ?? 0) > 25 * 1024 * 1024) throw { message: 'over 25 MB' };
      const body = await (await fetch(uri)).blob();
      return await this.client.upload(name, body);
    } catch (e) {
      this.add({ kind: 'notice', text: clean(name + ': ' + said(e)) });
      return null;
    }
  }

  /** `/new`: the daemon starts a fresh conversation (memory and rules are kept); its reply follows. */
  async newChat(): Promise<boolean> {
    // An empty conversation is already new: another /new would only leave an empty session behind.
    if (this.clearAtSettle || !this.view.items.some((i) => i.kind === 'user' || i.kind === 'agent')) return true;
    try {
      await this.rpc('send', { sessionId: 'main', command: { type: 'prompt', content: '/new' } });
      // Mid-run the daemon switches after the current reply, which still streams: clear at its settle.
      if (this.view.snapshot?.run?.busy) this.clearAtSettle = true;
      else this.clear();
      return true;
    } catch (e) {
      this.add({ kind: 'notice', text: said(e) });
      return false;
    }
  }

  private clear() {
    this.clearAtSettle = false;
    this.live = null;
    this.turn = null;
    this.set({ items: [] });
  }

  stop() {
    if (!this.view.linked) return; // Stop is disabled offline; the banner already says so
    this.rpc('send', { sessionId: 'main', command: { type: 'abort' } }).catch((e) => this.add({ kind: 'notice', text: said(e) }));
  }

  // ---- approvals ----

  async loadProposals() {
    try {
      const r = await this.rpc('zephyr.proposals');
      // Stamped on arrival, so the time left can count down between reads.
      const receivedAt = Date.now();
      this.set({ proposals: (r.proposals || []).map((p: Proposal) => ({ ...p, receivedAt })) });
    } catch {
      // keep what we have
    }
  }

  /** Notification tap / button: open the card (after the list is in). */
  hold(id: number | null) {
    this.set({ held: id });
    if (id !== null) void this.loadProposals();
  }

  /**
   * A card's verb. Approve and approve-once are signed over the card's hash with the Keystore key
   * (BiometricPrompt per approval); deny and cancel only take away, so the cookie is enough.
   * Resolves to the daemon's reply text, and whether it was done.
   */
  async decide(p: Proposal, verb: 'ok' | 'once' | 'no' | 'cancel'): Promise<{ ok: boolean; text: string; signing?: true }> {
    // Set while the passkey signs: a failure there is the device's, not the daemon's or the link's.
    let signing = false;
    try {
      let params: any = { id: p.id, verb };
      if (verb === 'ok' || verb === 'once') {
        const made = await this.client!.rpc('zephyr.web_challenge', { op: 'decide', id: p.id, verb, card_sha256: cardHash(p) });
        signing = true;
        const assertion = await passkey.assert(this.client!, made.publicKey.challenge, `Approve #${p.id}`);
        signing = false;
        params = { ...params, challengeId: made.challengeId, assertion };
      }
      const done = await this.rpc('zephyr.decide', params);
      void this.loadProposals();
      return { ok: !!done.ok, text: clean(String(done.text || (done.ok ? 'done' : ''))) };
    } catch (e: any) {
      void this.loadProposals();
      return { ok: false, text: e?.cancelled ? 'cancelled' : clean(said(e)), ...(signing && { signing: true as const }) };
    }
  }

  /** A notification button: the daemon decides what the cookie alone may approve. */
  async quick(id: number, verb: 'ok' | 'no'): Promise<boolean> {
    try {
      const r = await this.client!.http('POST', '/api/push/decide', { id, verb });
      return r.ok;
    } catch {
      return false;
    }
  }

  // ---- push ----

  private async syncPush() {
    const on = await push.isRegistered();
    this.set({ pushOn: on });
    // The FCM token can change; registering again is idempotent on the daemon.
    if (on && this.client) await push.register(this.client).catch(() => null);
  }

  async enablePush(): Promise<string> {
    try {
      await push.register(this.client!);
      this.set({ pushOn: true });
      return 'notifications are on';
    } catch (e) {
      return said(e);
    }
  }

  async disablePush() {
    await push.unregister(this.client!);
    this.set({ pushOn: false });
  }
}

export const session = new Session();
