// The PWA's renderer (app.js fill/inline) as data: text with ``` fences becomes prose and code
// blocks; `code`, **bold**, [text](https://..) and bare links become spans. Nothing is HTML.
export type Span = { t: 'text' | 'code' | 'bold' | 'link'; text: string; href?: string };
export type Block = { t: 'prose'; spans: Span[] } | { t: 'code'; text: string };

/** Control and direction marks are dropped for display so text cannot hide or reorder a card. */
export const clean = (s: string) => s.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/g, '');

const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/g;

export function inline(text: string): Span[] {
  const spans: Span[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    const i = m.index ?? 0;
    if (i > at) spans.push({ t: 'text', text: clean(text.slice(at, i)) });
    if (m[1] !== undefined) spans.push({ t: 'code', text: clean(m[1]) });
    else if (m[2] !== undefined) spans.push({ t: 'bold', text: clean(m[2]) });
    else spans.push({ t: 'link', text: clean(m[3] ?? m[5]), href: m[4] ?? m[5] });
    at = i + m[0].length;
  }
  if (at < text.length) spans.push({ t: 'text', text: clean(text.slice(at)) });
  return spans;
}

export function blocks(text: string): Block[] {
  const out: Block[] = [];
  text.split(/^```.*$/m).forEach((part, i) => {
    if (i % 2 === 0) {
      if (part.trim()) out.push({ t: 'prose', spans: inline(part.trim()) });
    } else {
      out.push({ t: 'code', text: clean(part.replace(/^\n/, '').replace(/\n$/, '')) });
    }
  });
  return out;
}
