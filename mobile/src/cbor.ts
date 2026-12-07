// The part of CBOR (RFC 8949) a WebAuthn attestation object needs: integers, byte and text
// strings, arrays, and maps. Maps keep insertion order, so the caller writes keys in CTAP2
// canonical order (shorter encodings first), which is what an authenticator emits.
import { concat, utf8 } from './bytes';

export type Cbor = number | string | Uint8Array | Cbor[] | Map<number | string, Cbor>;

function head(major: number, n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('cbor: bad length');
  const m = major << 5;
  if (n < 24) return Uint8Array.of(m | n);
  if (n < 0x100) return Uint8Array.of(m | 24, n);
  if (n < 0x10000) return Uint8Array.of(m | 25, n >> 8, n & 255);
  if (n < 0x100000000) return Uint8Array.of(m | 26, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  throw new Error('cbor: too long');
}

export function encode(v: Cbor): Uint8Array {
  if (typeof v === 'number') {
    if (!Number.isInteger(v)) throw new Error('cbor: integers only');
    return v >= 0 ? head(0, v) : head(1, -1 - v);
  }
  if (typeof v === 'string') {
    const b = utf8(v);
    return concat(head(3, b.length), b);
  }
  if (v instanceof Uint8Array) return concat(head(2, v.length), v);
  if (Array.isArray(v)) return concat(head(4, v.length), ...v.map(encode));
  if (v instanceof Map) {
    const parts: Uint8Array[] = [head(5, v.size)];
    for (const [k, val] of v) parts.push(encode(k), encode(val));
    return concat(...parts);
  }
  throw new Error('cbor: unsupported value');
}
