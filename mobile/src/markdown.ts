// The PWA's renderer (app.js fill/inline) as data: agent text becomes blocks (prose, headings, lists,
// quotes, rules, tables, fenced code) of spans (`code`, **bold**, *italic*, ~~strike~~, https links).
// Nothing is HTML; every shown string went through clean().
export type Span = { t: 'text' | 'code' | 'bold' | 'italic' | 'strike' | 'link'; text: string; href?: string };
export type ListItem = { level: number; n?: number; spans: Span[] }; // level 0..2; n set for ordered items
export type Block =
  | { t: 'prose'; spans: Span[] }
  | { t: 'code'; text: string }
  | { t: 'heading'; level: 1 | 2 | 3; spans: Span[] }
  | { t: 'list'; items: ListItem[] }
  | { t: 'quote'; spans: Span[] }
  | { t: 'rule' }
  | { t: 'table'; head: Span[][]; rows: Span[][][] };

/** Control and direction marks are dropped for display so text cannot hide or reorder a card. */
export const clean = (s: string) => s.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/g, '');

// Italic only at word boundaries, so snake_case and a*b*c stay text.
const INLINE = new RegExp(
  [
    '`([^`\\n]+)`', // 1 code
    '\\*\\*([^*\\n]+)\\*\\*', // 2 bold
    '~~([^~\\n]+)~~', // 3 strike
    '\\[([^\\]\\n]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)', // 4 label, 5 href
    '(https?:\\/\\/[^\\s<>()]*[^\\s<>().,;:!?\'"])', // 6 bare link
    '(?<![\\w*])\\*([^\\s*](?:[^*\\n]*[^\\s*])?)\\*(?![\\w*])', // 7 *italic*
    '(?<!\\w)_([^\\s_](?:[^_\\n]*[^\\s_])?)_(?!\\w)', // 8 _italic_
  ].join('|'),
  'g',
);

export function inline(raw: string): Span[] {
  const text = clean(raw);
  const spans: Span[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    const i = m.index ?? 0;
    if (i > at) spans.push({ t: 'text', text: text.slice(at, i) });
    if (m[1] !== undefined) spans.push({ t: 'code', text: m[1] });
    else if (m[2] !== undefined) spans.push({ t: 'bold', text: m[2] });
    else if (m[3] !== undefined) spans.push({ t: 'strike', text: m[3] });
    else if (m[5] !== undefined) spans.push({ t: 'link', text: m[4], href: m[5] });
    else if (m[6] !== undefined) spans.push({ t: 'link', text: m[6], href: m[6] });
    else spans.push({ t: 'italic', text: m[7] ?? m[8] });
    at = i + m[0].length;
  }
  if (at < text.length) {
    // A streaming or stopped reply can end inside **bold** or `code`: the open span runs to the end, its marker unshown.
    const m = /^([\s\S]*?)(?<![\w*`])(\*\*|`)(?=\S)([^*`]*?)\*?$/.exec(text.slice(at));
    if (!m) spans.push({ t: 'text', text: text.slice(at) });
    else {
      if (m[1]) spans.push({ t: 'text', text: m[1] });
      spans.push({ t: m[2] === '`' ? 'code' : 'bold', text: m[3] });
    }
  }
  return spans;
}

/** How a daemon notice shows: `short` a centred caption, else the daemon's text in full. `kind: 'new'` is `/new`'s. */
export type Notice = { text: string; short: boolean; kind?: 'new' };

// The known short replies, by command verb: the command alone, or the daemon's own words for it.
const SAID: Record<string, (arg: string) => string> = {
  new: () => 'New conversation',
  pause: () => 'Paused',
  resume: () => 'Resumed',
  stop: () => 'Stopped',
  compact: () => 'Conversation compacted',
  undo: () => 'Last exchange undone',
  retry: () => 'Sending your last message again',
  model: (arg) => (arg ? `Model set to ${arg}` : ''),
};
const OWN: [RegExp, string][] = [
  [/^new conversation\b/, 'new'],
  [/^paused: messages wait in the inbox until \/resume$/, 'pause'],
  [/^resumed$/, 'resume'],
  [/^stopped$/, 'stop'],
  [/^compacted$/, 'compact'],
  [/^undone; sending your last message again as #\d+$/, 'retry'],
];

/**
 * A daemon reply (`zephyr_reply`) for the transcript. `command` is the command's text as the daemon
 * sends it (`/model x`). Known short replies become a plain sentence; anything else stays word for
 * word (minus `[zephyr] ` and an echo of the command).
 */
export function notice(raw: string, command = ''): Notice {
  let t = clean(raw).trim().replace(/^\[zephyr\]\s*/, '');
  const cmd = clean(command).trim();
  const [, verb = '', arg = ''] = /^\/(\w+)\s*(.*)$/.exec(cmd) || [];
  const said = SAID[verb]?.(arg.trim());
  if (said && (t === 'done' || t === cmd + ' done')) return { text: said, short: true, ...(verb === 'new' ? { kind: 'new' } : {}) };
  for (const [re, v] of OWN) {
    if (re.test(t)) return { text: SAID[v](''), short: true, ...(v === 'new' ? { kind: 'new' } : {}) };
  }
  if (/^undone: the agent no longer sees your last message or its reply; /.test(t)) {
    return { text: 'Last exchange undone. Files it changed stay changed (see /rollback).', short: true };
  }
  if (cmd && t.startsWith(cmd + ' ')) t = t.slice(cmd.length + 1);
  const short = !t.includes('\n') && t.length <= 80;
  // A short reply reads as a caption: its first letter capitalised (not zephyr's own name), its words kept.
  if (short && !/^zephyr\b/.test(t)) t = t.charAt(0).toUpperCase() + t.slice(1);
  return { text: t, short };
}

const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE = /^\s{0,3}([-*])(?:\s*\1){2,}\s*$/;
const ITEM = /^([ \t]*)([-*•]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)+\|?\s*$|^\s*\|\s*:?-{1,}:?\s*\|?\s*$/;
// shortcut: no escaped `\|` inside table cells; add it if agents start emitting pipes in cells.
const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

function prose(text: string, out: Block[]) {
  const lines = text.split('\n');
  let para: string[] = [];
  let quote: string[] = [];
  let list: { level: number; n?: number; raw: string }[] = [];
  let indents: number[] = [];
  const flush = () => {
    if (para.length) out.push({ t: 'prose', spans: inline(para.join('\n')) });
    if (quote.length) out.push({ t: 'quote', spans: inline(quote.join('\n')) });
    if (list.length) out.push({ t: 'list', items: list.map(({ raw, ...it }) => ({ ...it, spans: inline(raw) })) });
    para = []; quote = []; list = []; indents = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m: RegExpMatchArray | null;
    if (!line.trim()) { flush(); continue; }
    if (RULE.test(line)) { flush(); out.push({ t: 'rule' }); continue; }
    if ((m = line.match(HEADING))) {
      flush();
      out.push({ t: 'heading', level: Math.min(m[1].length, 3) as 1 | 2 | 3, spans: inline(m[2]) });
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      flush();
      const head = cells(line).map(inline);
      const rows: Span[][][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) {
        const r = cells(lines[i]).map(inline);
        while (r.length < head.length) r.push([]);
        rows.push(r.slice(0, head.length));
      }
      i--;
      out.push({ t: 'table', head, rows });
      continue;
    }
    if ((m = line.match(QUOTE))) {
      if (!quote.length) flush();
      quote.push(m[1]);
      continue;
    }
    if ((m = line.match(ITEM))) {
      if (!list.length) flush();
      const indent = m[1].replace(/\t/g, '  ').length;
      while (indents.length && indent < indents[indents.length - 1]) indents.pop();
      if (!indents.length || indent > indents[indents.length - 1]) indents.push(indent);
      list.push({ level: Math.min(indents.length - 1, 2), ...(/^\d/.test(m[2]) ? { n: parseInt(m[2], 10) } : {}), raw: m[3] });
      continue;
    }
    if (list.length && /^\s/.test(line)) { list[list.length - 1].raw += ' ' + line.trim(); continue; } // wrapped item
    if (!para.length) flush();
    para.push(line);
  }
  flush();
}

export function blocks(text: string): Block[] {
  const out: Block[] = [];
  text.replace(/\r\n?/g, '\n').split(/^```.*$/m).forEach((part, i) => {
    if (i % 2 === 0) prose(part, out);
    else out.push({ t: 'code', text: clean(part.replace(/^\n/, '').replace(/\n$/, '')) });
  });
  return out;
}
