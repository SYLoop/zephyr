// What the approval sheet shows and a passkey signs (app.js openSheet/signedText).
import { sha256, hex, utf8 } from './bytes';
import { clean } from './markdown';

export type Proposal = {
  id: number;
  card?: string;
  signed?: string;
  class?: string;
  summary?: string;
  status?: string;
  age_secs?: number;
  expires_in_secs?: number;
  due_at?: number;
  once?: boolean;
  strong?: boolean;
  kind?: string;
  /** When the app read the list (`Date.now()`): the time left counts down from here. */
  receivedAt?: number;
};

/** The card without its countdown, as the daemon sent it. The hash is of this exact text. */
export const signedText = (p: Proposal): string => String(p.signed !== undefined ? p.signed : p.card || '');
export const cardHash = (p: Proposal): string => hex(sha256(utf8(signedText(p))));
export const firstLine = (card?: string): string => String(card || '').split('\n')[0];

/**
 * The sheet's body: every line of the signed card, in order, none dropped. A line the daemon
 * starts with a label (`to: …`, `command: …`) splits into label and value for styling only;
 * the rest stays one text, its `[zephyr] approve #N: …` (or `run #N: …`) head and `/ok N · /no N`
 * foot tagged `meta` by position.
 */
export type CardLine = { label?: string; value: string; code: boolean; meta?: 'head' | 'foot' };
const HEAD = /^(\[zephyr\] )?[a-z]+ #\d+: /i;
const LABEL = /^([a-z][a-z ()'’]{0,39}): (.+)$/i;
const CODE = new Set(['command', 'tool', 'what']);
export function cardLines(p: Proposal): CardLine[] {
  // A proposed command or setting is the stored command itself: code, never split.
  const whole = p.kind === 'command' || p.kind === 'setting';
  const lines = clean(signedText(p)).split('\n');
  return lines.map((line, i) => {
    const m = whole ? null : LABEL.exec(line);
    if (m) return { label: m[1], value: m[2], code: CODE.has(m[1].toLowerCase()) };
    const meta = whole ? undefined : i === 0 && HEAD.test(line) ? 'head' : i > 0 && i === lines.length - 1 && /\/(ok|no|cancel) \d+/.test(line) ? 'foot' : undefined;
    return meta ? { value: line, code: false, meta } : { value: line, code: whole };
  });
}

/** Seconds left now: the daemon's `expires_in_secs`, less the time since the list was read. */
export const secsLeft = (p: Proposal, now = Date.now()): number =>
  Math.max(0, (p.expires_in_secs ?? 0) - Math.max(0, now - (p.receivedAt ?? now)) / 1000);

/** Past its time: the daemon no longer takes an answer (a card with no countdown never lapses). */
export const lapsed = (p: Proposal, now = Date.now()): boolean => p.expires_in_secs != null && secsLeft(p, now) <= 0;

/** The list's order: cards expiring within the hour first, soonest first; the rest keep theirs. */
export function urgentFirst(list: Proposal[], now = Date.now()): Proposal[] {
  const urgent = (p: Proposal) => p.expires_in_secs != null && secsLeft(p, now) <= 3600;
  return [...list.filter(urgent).sort((a, b) => secsLeft(a, now) - secsLeft(b, now)), ...list.filter((p) => !urgent(p))];
}

/** What a card is about, in one word for its icon and its accessible name. */
export type Kind = 'message' | 'post' | 'payment' | 'command' | 'call' | 'browser' | 'connector' | 'other';
export function kindOf(p: Proposal): Kind {
  if (p.class === 'messages') return 'message';
  if (p.class === 'posts') return 'post';
  if (p.class === 'money' || p.kind === 'card') return 'payment';
  if (p.kind === 'call') return 'call';
  if (p.kind === 'wait') return 'browser';
  if (p.kind === 'pass') return 'connector';
  if (p.kind === 'run' || p.kind === 'command' || p.class === 'run') return 'command';
  return 'other';
}
const WORDS: Record<string, string> = { messages: 'message', posts: 'post', money: 'payment', run: 'command', pass: 'connector call', wait: 'browser', card: 'virtual card', call: 'phone call', command: 'command', setting: 'setting' };
/** The class as a word: the daemon's class, or for `outbound` its kind. */
export const kindWord = (p: Proposal): string =>
  clean(WORDS[p.class && p.class !== 'outbound' ? p.class : p.kind || ''] || p.class || p.kind || 'card');
/** The subject: the daemon's summary, else its card's first line without `[zephyr] approve #N: `. */
export const subject = (p: Proposal): string =>
  clean(p.summary || firstLine(signedText(p)).replace(/^\[zephyr\] \w+ #\d+: /, '') || `#${p.id}`);

/** `23h`, or with `long` `23 hours` (for screen readers). */
export function span(secs: number, long = false): string {
  const s = Math.max(0, Math.floor(secs));
  const [n, u] = s < 60 ? [s, 'second'] : s < 3600 ? [Math.floor(s / 60), 'minute'] : s < 86400 ? [Math.floor(s / 3600), 'hour'] : [Math.floor(s / 86400), 'day'];
  return long ? `${n} ${u}${n === 1 ? '' : 's'}` : n + u[0];
}
