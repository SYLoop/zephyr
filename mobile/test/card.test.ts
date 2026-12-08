import { cardLines, kindOf, kindWord, lapsed, secsLeft, span, subject, urgentFirst } from '../src/card';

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
    expect(lines.map((l) => !!l.meta)).toEqual([true, false, false, false, false, true]);
  });

  it('a delayed card\'s foot is meta too; a label line never is', () => {
    const lines = cardLines({ id: 4, card: '[zephyr] approve #4: post\nwhere: x\nsending at 9:05 unless /cancel 4' });
    expect(lines.map((l) => l.meta)).toEqual(['head', undefined, 'foot']);
  });

  it('a `run #N: …` head is the daemon\'s head too; a one-line card has no foot', () => {
    expect(cardLines({ id: 9, card: 'run #9: exec\nwhat: ls' }).map((l) => l.meta)).toEqual(['head', undefined]);
    expect(cardLines({ id: 9, card: '/ok 9' }).map((l) => l.meta)).toEqual([undefined]);
  });

  it('the time left counts down from when the list was read', () => {
    expect(secsLeft({ id: 1, expires_in_secs: 120, receivedAt: 1_000_000 }, 1_030_000)).toBe(90);
    expect(secsLeft({ id: 1, expires_in_secs: 10, receivedAt: 0 }, 60_000)).toBe(0);
    expect(secsLeft({ id: 1, expires_in_secs: 50 })).toBe(50);
  });

  it('a card lapses at 0 left; one with no countdown never does', () => {
    expect(lapsed({ id: 1, expires_in_secs: 10, receivedAt: 0 }, 10_000)).toBe(true);
    expect(lapsed({ id: 1, expires_in_secs: 10, receivedAt: 0 }, 9_000)).toBe(false);
    expect(lapsed({ id: 1 })).toBe(false);
  });

  it('a proposed command is one code text, never split', () => {
    expect(cardLines({ id: 3, card: 'set model: x', kind: 'command' })).toEqual([{ value: 'set model: x', code: true }]);
  });

  it('subject and kind words', () => {
    expect(subject({ id: 7, signed })).toBe('message (email)');
    expect(subject({ id: 7, summary: 'send it', signed })).toBe('send it');
    expect(kindWord({ id: 7, class: 'messages', kind: 'run' })).toBe('message');
    expect(kindWord({ id: 7, class: 'outbound', kind: 'pass' })).toBe('connector call');
    expect(kindOf({ id: 7, class: 'outbound', kind: 'pass' })).toBe('connector');
  });

  it('cards expiring within the hour go first, soonest first; the rest keep their order', () => {
    const at = (id: number, expires_in_secs?: number) => ({ id, expires_in_secs, receivedAt: 0 });
    const list = [at(1, 86000), at(2, 3000), at(3), at(4, 120), at(5, 7200), at(6, 3600)];
    expect(urgentFirst(list, 0).map((p) => p.id)).toEqual([4, 2, 6, 1, 3, 5]);
    // Counted on the clock: 3700 s later card 5 is within the hour too (2, 4 and 6 at 0 keep their order).
    expect(urgentFirst(list, 3_700_000).map((p) => p.id)).toEqual([2, 4, 6, 5, 1, 3]);
  });

  it('span, short and long', () => {
    expect([span(86000), span(86000, true), span(60, true), span(5)]).toEqual(['23h', '23 hours', '1 minute', '5s']);
  });
});
