import { blocks, clean, inline, notice } from '../src/markdown';

const txt = (s: { text: string }[]) => s.map((x) => x.text).join('');

describe('markdown blocks', () => {
  it('headings h1..h3 (deeper levels cap at 3)', () => {
    const b = blocks('# A\n## B\n### C\n###### D');
    expect(b.map((x) => (x as any).level)).toEqual([1, 2, 3, 3]);
    expect(txt((b[0] as any).spans)).toBe('A');
  });
  it('nested bullets by indentation, with all three markers', () => {
    const b = blocks('- a\n  - b\n    * c\n• d');
    expect(b).toHaveLength(1);
    const items = (b[0] as any).items;
    expect(items.map((i: any) => i.level)).toEqual([0, 1, 2, 0]);
    expect(items.map((i: any) => txt(i.spans))).toEqual(['a', 'b', 'c', 'd']);
  });
  it('4-space nesting is one level too', () => {
    expect((blocks('- a\n    - b') [0] as any).items.map((i: any) => i.level)).toEqual([0, 1]);
  });
  it('ordered lists with . and )', () => {
    const items = (blocks('1. one\n2) two\n   - sub')[0] as any).items;
    expect(items.map((i: any) => i.n)).toEqual([1, 2, undefined]);
    expect(items[2].level).toBe(1);
  });
  it('a wrapped list line continues its item and keeps its styling', () => {
    const items = (blocks('- **EULA** x\n  more')[0] as any).items;
    expect(items).toHaveLength(1);
    expect(items[0].spans[0]).toEqual({ t: 'bold', text: 'EULA' });
    expect(txt(items[0].spans)).toBe('EULA x more');
  });
  it('quotes and rules', () => {
    const b = blocks('> one\n> two\n\n---\n***\ntext');
    expect(b.map((x) => x.t)).toEqual(['quote', 'rule', 'rule', 'prose']);
    expect(txt((b[0] as any).spans)).toBe('one\ntwo');
  });
  it('paragraphs split on blank lines', () => {
    expect(blocks('a\nb\n\nc').map((x) => x.t)).toEqual(['prose', 'prose']);
  });
  it('tables', () => {
    const b = blocks('| a | b |\n|---|:-:|\n| 1 | **2** |\n| 3 |\nafter');
    expect(b.map((x) => x.t)).toEqual(['table', 'prose']);
    const t = b[0] as any;
    expect(t.head.map(txt)).toEqual(['a', 'b']);
    expect(t.rows).toHaveLength(2);
    expect(t.rows[0][1][0]).toEqual({ t: 'bold', text: '2' });
    expect(t.rows[1][1]).toEqual([]);
  });
  it('a lone pipe line is not a table', () => {
    expect(blocks('a | b\nc')[0].t).toBe('prose');
  });
  it('fenced code stays code, markdown inside is literal', () => {
    const b = blocks('```\n# not heading\n- not item\n```');
    expect(b).toEqual([{ t: 'code', text: '# not heading\n- not item' }]);
  });
});

describe('markdown inline', () => {
  it('italic with * and _, not snake_case or maths', () => {
    expect(inline('*a* and _b_')).toEqual([
      { t: 'italic', text: 'a' }, { t: 'text', text: ' and ' }, { t: 'italic', text: 'b' },
    ]);
    expect(inline('snake_case_name a*b*c 2 * 3 * 4')).toEqual([{ t: 'text', text: 'snake_case_name a*b*c 2 * 3 * 4' }]);
  });
  it('bold beats italic, strike works', () => {
    expect(inline('**b** ~~s~~')).toEqual([{ t: 'bold', text: 'b' }, { t: 'text', text: ' ' }, { t: 'strike', text: 's' }]);
  });
  it('underscores in a bare URL stay in the link', () => {
    expect(inline('see https://e.com/a_b_c now')[1]).toEqual({ t: 'link', text: 'https://e.com/a_b_c', href: 'https://e.com/a_b_c' });
  });
  it('only http(s) become links', () => {
    for (const u of ['javascript:alert(1)', 'data:text/html,x', 'ftp://x.y', 'JAVASCRIPT:1']) {
      const s = inline(`[x](${u}) ${u}`);
      expect(s.some((x) => x.t === 'link')).toBe(false);
    }
    expect(inline('[x](http://a.b)')[0]).toEqual({ t: 'link', text: 'x', href: 'http://a.b' });
  });
  it('clean() hits every span, in every block kind', () => {
    const o = '‮';
    const all = blocks(`# h${o}1\n\n- l${o}i **b${o}b** [k${o}k](https://e.com)\n\n> q${o}q\n\n| a${o} |\n|---|\n| c${o} |\n\n\`x${o}\` ~~s${o}~~ *i${o}i*`);
    expect(JSON.stringify(all)).not.toContain(o);
    expect(JSON.stringify(all)).not.toContain('202e');
    expect(clean('a\tb\u0000')).toBe('a\tb');
  });
  it('Korean text', () => {
    const s = inline('**이용약관(EULA)** 위반: [Medium 분석](https://m.com/x)(참고)');
    expect(s[0]).toEqual({ t: 'bold', text: '이용약관(EULA)' });
    expect(s[2]).toEqual({ t: 'link', text: 'Medium 분석', href: 'https://m.com/x' });
    expect(s[3]).toEqual({ t: 'text', text: '(참고)' });
  });
});

describe('long reply', () => {
  it('mixes everything', () => {
    const b = blocks(
      '## 2. 저작권 외의 법률·계약 리스크\n\n- **이용약관(EULA) 위반:** 금지됩니다.\n  - 세부 *항목*\n- 특허권 침해(참고 [Medium](https://m.com), ~~x~~)\n\n1. 하나\n2. 둘\n\n> (위 내용은 일반 정보)\n\n---\n\n| 법 | 위험 |\n|---|---|\n| 특허 | 높음 |\n\n```py\nprint(1)\n```\n\n끝 `code`.',
    );
    expect(b.map((x) => x.t)).toEqual(['heading', 'list', 'list', 'quote', 'rule', 'table', 'code', 'prose']);
  });
});

describe('an open span at the end', () => {
  it('a stopped **bold runs to the end without its marker', () => {
    expect(inline('You said **héllo 한국어*')).toEqual([{ t: 'text', text: 'You said ' }, { t: 'bold', text: 'héllo 한국어' }]);
    expect(inline('run `ls -l')).toEqual([{ t: 'text', text: 'run ' }, { t: 'code', text: 'ls -l' }]);
  });
  it('maths and closed spans are left alone', () => {
    expect(inline('2**10 is big')).toEqual([{ t: 'text', text: '2**10 is big' }]);
    expect(inline('a ** b')).toEqual([{ t: 'text', text: 'a ** b' }]);
    expect(inline('**a** b')).toEqual([{ t: 'bold', text: 'a' }, { t: 'text', text: ' b' }]);
  });
});

describe('notices', () => {
  it('known short replies read as sentences', () => {
    expect(notice('[zephyr] /pause done', '/pause')).toEqual({ text: 'Paused', short: true });
    expect(notice('[zephyr] /model other-model done', '/model other-model')).toEqual({ text: 'Model set to other-model', short: true });
    expect(notice('[zephyr] paused: messages wait in the inbox until /resume', '/pause').text).toBe('Paused');
    expect(notice('[zephyr] compacted').text).toBe('Conversation compacted');
    expect(notice('[zephyr] new conversation now; memory and rules are kept', '/new')).toEqual({ text: 'New conversation', short: true, kind: 'new' });
    expect(notice('[zephyr] undone; sending your last message again as #12', '/retry').text).toBe('Sending your last message again');
  });
  it('anything else keeps its words (a short one capitalised), long replies in full', () => {
    const help = '[zephyr] commands:\n/new starts over\n/undo takes back';
    expect(notice(help, '/help')).toEqual({ text: 'commands:\n/new starts over\n/undo takes back', short: false });
    expect(notice('[zephyr] paused; /resume first')).toEqual({ text: 'Paused; /resume first', short: true });
    expect(notice('[zephyr] /usage failed: x', '/usage')).toEqual({ text: 'Failed: x', short: true });
    expect(notice('[zephyr] unknown command /foo; try /help', '/foo')).toEqual({ text: 'Unknown command /foo; try /help', short: true });
    expect(notice('[zephyr] zephyr is paused').text).toBe('zephyr is paused');
    expect(notice('[zephyr] undone: the agent no longer sees your last 3 messages or their replies; files it changed stay changed (see /rollback)', '/undo 3').short).toBe(false);
  });
});
