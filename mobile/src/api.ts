// The daemon's HTTP + WebSocket JSON-RPC, as app.js speaks it (DESIGN §4.3.3). The daemon's
// `admit` wants an `Origin: https://<host>` on every POST/DELETE and on the socket, and JSON bodies
// (but an upload's raw bytes).
import { AppState } from 'react-native';

export type Reply = { ok: boolean; status: number; body: any };
export type RpcError = { message: string; code?: number };

/** Plain HTTP only for a developer's own machine; a tailnet host is always https. */
export const transport = (host: string) => (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? 'http' : 'https');

/** `name.ts.net`, `https://name.ts.net/` and `zephyr://enrol?host=…` all mean a host. */
export function cleanHost(input: string): string {
  return input.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
}

// Dot-separated labels of letters, digits and inner hyphens (a tailnet name or an IP), or localhost; an optional port.
const HOST = /^(localhost|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)(:\d{1,5})?$/;

/** What is wrong with an address the owner typed, before anything is fetched; null when it looks like a host. */
export function checkHost(input: string): string | null {
  const host = cleanHost(input);
  if (!host) return 'Enter the address of your zephyr.';
  return HOST.test(host) ? null : "That isn't an address. It looks like name.tailnet.ts.net";
}

/** The words for a request that never reached the daemon (fetch's own "Failed to fetch" / "Network request failed"). */
export const unreachable = (host: string) => `Can't reach ${host}. Check the address and that Tailscale is on.`;

/** The words for a server that answered, but not as zephyr does (an HTML page, an empty refusal); a 5xx is a proxy (tailscale serve) with no zephyr behind it. */
export const answered = (host: string, status: number) =>
  status >= 500 ? `${host} answered ${status}. Is zephyr running there?` : `${host} answered but isn't zephyr. Check the address.`;

export class Client {
  readonly base: string;
  readonly origin: string;
  private ws: WebSocket | null = null;
  private next = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: RpcError) => void }>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private backoff = 1000;
  private wanted = false;
  onEvent: (event: any) => void = () => {};
  /** Called with true when the socket is subscribed, false when it drops. */
  onLink: (up: boolean) => void = () => {};
  /** Called when the daemon says the session is over (401 on the check). */
  onSignedOut: () => void = () => {};
  /** Run once after each (re)connect, with the subscribe result. */
  onSubscribed: (sub: any) => void = () => {};

  constructor(readonly host: string) {
    this.base = `${transport(host)}://${host}`;
    this.origin = `https://${host}`;
  }

  async http(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<Reply> {
    const headers: Record<string, string> = {};
    const init: RequestInit = { method, headers };
    if (method !== 'GET') headers.Origin = this.origin;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return this.request(path, init);
  }

  /** One file, as app.js's "File" sends it: the raw bytes, the name in `X-Zephyr-Name`; the daemon answers the draft line. */
  async upload(name: string, body: Blob): Promise<string> {
    const r = await this.request('/api/upload', {
      method: 'POST',
      headers: { Origin: this.origin, 'Content-Type': 'application/octet-stream', 'X-Zephyr-Name': encodeURIComponent(name) },
      body,
    });
    if (!r.ok || !r.body.line) throw { message: r.body.error || 'the file was not sent' };
    return String(r.body.line);
  }

  private async request(path: string, init: RequestInit): Promise<Reply> {
    let res: Response;
    try {
      res = await fetch(this.base + path, init);
    } catch {
      throw { message: unreachable(this.host) };
    }
    // zephyr answers JSON or nothing at all; any other body is another server.
    const raw = await res.text().catch(() => '');
    let data: any = {};
    if (raw.trim()) {
      try {
        data = JSON.parse(raw);
      } catch {
        throw { message: answered(this.host, res.status) };
      }
    }
    return { ok: res.ok, status: res.status, body: data };
  }

  rpc<T = any>(method: string, params: object = {}): Promise<T> {
    return new Promise((resolve, reject) => {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) return reject({ message: 'not connected; trying again' });
      const id = this.next++;
      this.pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  /** Opens the socket when wanted (foreground), and keeps it open with backoff. */
  start() {
    this.wanted = true;
    this.backoff = 1000;
    void this.connect();
  }

  stop() {
    this.wanted = false;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
  }

  private retry() {
    if (this.timer) clearTimeout(this.timer);
    if (!this.wanted) return;
    this.timer = setTimeout(() => void this.connect(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, 30000);
  }

  private async connect() {
    if (this.timer) clearTimeout(this.timer);
    if (!this.wanted || this.ws || AppState.currentState === 'background') return;
    // A refused upgrade's status is invisible to a socket, so the session is checked first.
    let key: Reply;
    try {
      key = await this.http('GET', '/api/push/key');
    } catch {
      this.onLink(false);
      return this.retry();
    }
    if (key.status === 401) return this.onSignedOut();
    if (this.ws || !this.wanted) return;
    // React Native's third argument sets the Origin header; protocols is [] rather than undefined
    // because Chromium 153 (the test flow's browser) reads a third argument after undefined as them.
    const ws = new (WebSocket as any)(`${this.base.replace(/^http/, 'ws')}/api/ws`, [], { headers: { Origin: this.origin } }) as WebSocket;
    this.ws = ws;
    ws.onopen = async () => {
      this.backoff = 1000;
      try {
        const sub = await this.rpc('zephyr.subscribe');
        this.onLink(true);
        this.onSubscribed(sub);
      } catch {
        // the close handler reconnects
      }
    };
    ws.onmessage = (frame) => this.frame(String(frame.data));
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      for (const w of this.pending.values()) w.reject({ message: 'the connection closed; try again' });
      this.pending.clear();
      this.onLink(false);
      this.retry();
    };
    ws.onerror = () => {};
  }

  private frame(text: string) {
    let f: any;
    try {
      f = JSON.parse(text);
    } catch {
      return;
    }
    if (f.id !== undefined && f.id !== null) {
      const w = this.pending.get(f.id);
      this.pending.delete(f.id);
      if (!w) return;
      if (f.error) w.reject(f.error);
      else w.resolve(f.result);
    } else if (f.method === 'event' && f.params) {
      this.onEvent(f.params.event ?? {});
    }
  }
}

export const said = (e: any): string => (e && e.message) || 'that did not work; try again';

/** A line that stands alone on a screen starts with a capital ("wrong enrolment code" -> "Wrong enrolment code"). */
export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
