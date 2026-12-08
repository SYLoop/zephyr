// The app's whole state, in one external store (no state library): what app.js keeps in `state`.
import * as Crypto from 'expo-crypto';
import { AppState } from 'react-native';
import { Client, cleanHost, said } from './api';
import { Proposal, cardHash } from './card';
import { clean } from './markdown';
import * as passkey from './passkey';
import * as push from './push';

export type Item =
  | { key: number; kind: 'user' | 'agent' | 'notice'; text: string; band?: string }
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

export class Session {
  view: View = { phase: 'loading', host: '', note: '', linked: false, items: [], snapshot: null, proposals: [], held: null, busy: false, pushOn: false };
  private listeners = new Set<() => void>();
  client: Client | null = null;
  private key = 1;
  private live: number | null = null;
  private turn: { key: number; names: string[]; started: number; failed: boolean } | null = null;
  private clearAtSettle = false;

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

  private renderHistory(messages: any[]) {
    this.live = null;
    this.turn = null;
    const items: Item[] = [];
    for (const m of messages) {
      const text = textOf(m);
      if (role(m) === 'user') items.push({ key: this.key++, kind: 'user', text, band: m.origin?.channel || 'you' });
      else if (role(m) === 'assistant' && text.trim()) items.push({ key: this.key++, kind: 'agent', text });
    }
    this.set({ items });
  }

  private toolLine(done: boolean) {
    const t = this.turn;
    if (!t) return;
    const counts = new Map<string, number>();
    for (const n of t.names) counts.set(n, (counts.get(n) || 0) + 1);
    const names = Array.from(counts, ([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(', ');
    // `2 tools · bash ×2 · 1.2s`, with `failed · ` before the time when one failed.
    let line = `${t.names.length} ${t.names.length === 1 ? 'tool' : 'tools'} · ${names}`;
    if (done) line += ` · ${t.failed ? 'failed · ' : ''}${((Date.now() - t.started) / 1000).toFixed(1)}s`;
    this.update(t.key, clean(line));
  }

  onEvent(e: any) {
    switch (e.type) {
      case 'zephyr_status': {
        const before = this.view.snapshot ? this.view.snapshot.proposals : -1;
        this.set({ snapshot: e.snapshot || {} });
        if ((e.snapshot?.proposals || 0) !== before) void this.loadProposals();
        break;
      }
      case 'zephyr_reply':
        this.add({ kind: 'notice', text: String(e.text || ''), band: e.command });
        void this.loadProposals();
        break;
      case 'agent_start':
        this.turn = null;
        this.live = null;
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
        if (this.live === null && text.trim()) this.live = this.add({ kind: 'agent', text });
        else if (this.live !== null) this.update(this.live, text);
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
    this.rpc('send', { sessionId: 'main', command: { type: 'abort' } }).catch((e) => this.add({ kind: 'notice', text: said(e) }));
  }

  // ---- approvals ----

  async loadProposals() {
    try {
      const r = await this.rpc('zephyr.proposals');
      this.set({ proposals: r.proposals || [] });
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
  async decide(p: Proposal, verb: 'ok' | 'once' | 'no' | 'cancel'): Promise<{ ok: boolean; text: string }> {
    try {
      let params: any = { id: p.id, verb };
      if (verb === 'ok' || verb === 'once') {
        const signed = await passkey.signOp(
          this.client!,
          { op: 'decide', id: p.id, verb, card_sha256: cardHash(p) },
          `Approve #${p.id}`,
        );
        params = { ...params, ...signed };
      }
      const done = await this.rpc('zephyr.decide', params);
      void this.loadProposals();
      return { ok: !!done.ok, text: clean(String(done.text || (done.ok ? 'done' : ''))) };
    } catch (e: any) {
      void this.loadProposals();
      return { ok: false, text: e?.cancelled ? 'cancelled' : clean(said(e)) };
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
