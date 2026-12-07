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
};

/** The card without its countdown, as the daemon sent it. The hash is of this exact text. */
export const signedText = (p: Proposal): string => String(p.signed !== undefined ? p.signed : p.card || '');
export const cardHash = (p: Proposal): string => hex(sha256(utf8(signedText(p))));
export const firstLine = (card?: string): string => String(card || '').split('\n')[0];

/** The sheet's body: the card text exactly, with "the agent says: …" set apart. */
export function sheetParts(p: Proposal): { card: string; reason: string | null } {
  const lines = signedText(p).split('\n');
  const at = lines.findIndex((l) => l.startsWith('the agent says: '));
  const reason = at >= 0 ? lines.splice(at, 1)[0] : null;
  return { card: clean(lines.join('\n')), reason: reason === null ? null : clean(reason) };
}

export function span(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  return Math.floor(s / 86400) + 'd';
}
