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
};

/** The card without its countdown, as the daemon sent it. The hash is of this exact text. */
export const signedText = (p: Proposal): string => String(p.signed !== undefined ? p.signed : p.card || '');
export const cardHash = (p: Proposal): string => hex(sha256(utf8(signedText(p))));
export const firstLine = (card?: string): string => String(card || '').split('\n')[0];

/**
 * The sheet's body: every line of the signed card, in order, none dropped. A line the daemon
 * starts with a label (`to: …`, `command: …`) splits into label and value for styling only;
 * the rest (its `[zephyr] approve #N: …` head, the `/ok N · /no N` foot) stays one text.
 */
export type CardLine = { label?: string; value: string; code: boolean };
const LABEL = /^([a-z][a-z ()'’]{0,39}): (.+)$/i;
const CODE = new Set(['command', 'tool', 'what']);
export function cardLines(p: Proposal): CardLine[] {
  // A proposed command or setting is the stored command itself: code, never split.
  const whole = p.kind === 'command' || p.kind === 'setting';
  return clean(signedText(p)).split('\n').map((line) => {
    const m = whole ? null : LABEL.exec(line);
    return m ? { label: m[1], value: m[2], code: CODE.has(m[1].toLowerCase()) } : { value: line, code: whole };
  });
}

/** What a card is about, in one word for its icon and its accessible name. */
export type Kind = 'message' | 'post' | 'payment' | 'command' | 'call' | 'browser' | 'other';
export function kindOf(p: Proposal): Kind {
  if (p.class === 'messages') return 'message';
  if (p.class === 'posts') return 'post';
  if (p.class === 'money' || p.kind === 'card') return 'payment';
  if (p.kind === 'call') return 'call';
  if (p.kind === 'wait') return 'browser';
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
