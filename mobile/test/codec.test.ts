import { toB64, fromB64, hex, unhex, utf8, fromUtf8 } from '../src/bytes';
import { encode } from '../src/cbor';
import { clean, blocks, inline } from '../src/markdown';

describe('base64', () => {
  it('round-trips url-safe without padding and reads standard', () => {
    for (const len of [0, 1, 2, 3, 4, 31, 32]) {
      const b = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 250) & 255);
      expect(toB64(b)).not.toMatch(/[+/=]/);
      expect(Array.from(fromB64(toB64(b)))).toEqual(Array.from(b));
      expect(Array.from(fromB64(toB64(b, false)))).toEqual(Array.from(b));
    }
    expect(toB64(utf8('hello?>'))).toBe(Buffer.from('hello?>').toString('base64url'));
  });
});

describe('cbor', () => {
  const e = (v: Parameters<typeof encode>[0]) => hex(encode(v));
  it('encodes the RFC 8949 Appendix A integers', () => {
    expect([0, 1, 10, 23, 24, 25, 100, 1000, 1000000, -1, -10, -100, -1000].map(e)).toEqual([
      '00', '01', '0a', '17', '1818', '1819', '1864', '1903e8', '1a000f4240', '20', '29', '3863', '3903e7',
    ]);
  });
  it('encodes strings, bytes, arrays and maps', () => {
    expect(e('')).toBe('60');
    expect(e('IETF')).toBe('6449455446');
    expect(e('ü')).toBe('62c3bc');
    expect(e(unhex('01020304'))).toBe('4401020304');
    expect(e([1, [2, 3]])).toBe('8201820203');
    expect(e(new Map())).toBe('a0');
    expect(e(new Map<number, number>([[1, 2], [3, 4]]))).toBe('a201020304');
    expect(e(new Map<string, string>([['a', 'A'], ['b', 'B']]))).toBe('a2616161416162 6142'.replace(' ', ''));
  });
  it('encodes byte strings over 255 bytes with a 2-byte length', () => {
    expect(hex(encode(new Uint8Array(300))).slice(0, 6)).toBe('59012c');
  });
  it('refuses what it cannot encode', () => {
    expect(() => encode(1.5)).toThrow();
  });
});

describe('markdown', () => {
  it('splits fences into code blocks and prose', () => {
    const b = blocks('hi **there**\n```ts\nlet a = "<b>";\n```\nbye');
    expect(b.map((x) => x.t)).toEqual(['prose', 'code', 'prose']);
    expect(b[1]).toEqual({ t: 'code', text: 'let a = "<b>";' });
  });
  it('keeps HTML as literal text and only links http(s)', () => {
    const s = inline('<script>x</script> [a](https://e.com/p?q=1) [b](javascript:alert(1)) see https://z.org/x.');
    expect(s[0]).toEqual({ t: 'text', text: '<script>x</script> ' });
    expect(s[1]).toEqual({ t: 'link', text: 'a', href: 'https://e.com/p?q=1' });
    expect(s.some((x) => x.href?.startsWith('javascript'))).toBe(false);
    expect(s[s.length - 2]).toEqual({ t: 'link', text: 'https://z.org/x', href: 'https://z.org/x' });
  });
  it('drops control and direction marks', () => {
    expect(clean('a‮b\u0000c\nd')).toBe('abc\nd');
    expect(inline('`co\u0001de` **b**').map((x) => x.t)).toEqual(['code', 'text', 'bold']);
  });
  it('renders Korean untouched', () => {
    expect(inline('안녕하세요 **세계**')).toEqual([{ t: 'text', text: '안녕하세요 ' }, { t: 'bold', text: '세계' }]);
  });
});

describe('utf8', () => {
  it('matches TextEncoder/TextDecoder for Korean, emoji and ASCII', () => {
    for (const s of ['', 'abc', '안녕하세요 zephyr', 'é ü', '😀 emoji', '€']) {
      expect(Array.from(utf8(s))).toEqual(Array.from(new TextEncoder().encode(s)));
      expect(fromUtf8(utf8(s))).toBe(s);
    }
  });
});
