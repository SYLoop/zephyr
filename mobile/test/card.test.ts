import { cardLines, kindWord, span, subject } from '../src/card';

describe('approval card', () => {
  const signed = [
    '[zephyr] approve #7: message (email)',
    'to: alice@example.com (new) · subject: "Invoice: March"',
    'command: "himalaya message send"',
    'the agent says: "the owner asked"',
    'merchant (the agent\'s words): "Shop"',
    '/ok 7 · /ok 7 once · /no 7',
  ].join('\n');

  it('keeps every line in order, labels split off for styling only', () => {
    const lines = cardLines({ id: 7, signed, card: signed + ' · expires in 24 h' });
    expect(lines.map((l) => (l.label ? l.label + ': ' : '') + l.value).join('\n')).toBe(signed);
    expect(lines.map((l) => l.label)).toEqual([undefined, 'to', 'command', 'the agent says', "merchant (the agent's words)", undefined]);
    expect(lines.map((l) => l.code)).toEqual([false, false, true, false, false, false]);
  });

  it('a proposed command is one code text, never split', () => {
    expect(cardLines({ id: 3, card: 'set model: x', kind: 'command' })).toEqual([{ value: 'set model: x', code: true }]);
  });

  it('subject and kind words', () => {
    expect(subject({ id: 7, signed })).toBe('message (email)');
    expect(subject({ id: 7, summary: 'send it', signed })).toBe('send it');
    expect(kindWord({ id: 7, class: 'messages', kind: 'run' })).toBe('message');
    expect(kindWord({ id: 7, class: 'outbound', kind: 'pass' })).toBe('connector call');
  });

  it('span, short and long', () => {
    expect([span(86000), span(86000, true), span(60, true), span(5)]).toEqual(['23h', '23 hours', '1 minute', '5s']);
  });
});
