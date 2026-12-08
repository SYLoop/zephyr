// WEB BUILD ONLY, for the UI test: a software P-256 key in WebCrypto stands in for the
// AndroidKeyStore module. It is never part of the Android bundle (Metro picks keystore.ts there).
import { fromB64 } from './bytes';
import type { Availability } from './keystore';

const mem = new Map<string, CryptoKeyPair>();
const subtle = () => globalThis.crypto.subtle;
export const availability = (): Availability => 'ready';
export const hasKey = async (alias: string) => mem.has(alias) || localStorage.getItem('sw:' + alias) !== null;
export const deleteKey = async (alias: string) => {
  mem.delete(alias);
  localStorage.removeItem('sw:' + alias);
};

async function pair(alias: string): Promise<CryptoKeyPair> {
  const hit = mem.get(alias);
  if (hit) return hit;
  const jwk = JSON.parse(localStorage.getItem('sw:' + alias) ?? 'null');
  if (!jwk) throw new Error('no passkey');
  const alg = { name: 'ECDSA', namedCurve: 'P-256' };
  const { d: _d, key_ops: _ops, ext: _ext, ...pub } = jwk; // the private key's ops would refuse a verify import
  const k = { privateKey: await subtle().importKey('jwk', jwk, alg, false, ['sign']), publicKey: await subtle().importKey('jwk', pub, alg, true, ['verify']) };
  mem.set(alias, k);
  return k;
}

export async function createKey(alias: string) {
  const k = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await subtle().exportKey('jwk', k.privateKey);
  localStorage.setItem('sw:' + alias, JSON.stringify(jwk));
  mem.set(alias, k);
  return { x: fromB64(jwk.x!), y: fromB64(jwk.y!) };
}

/** WebCrypto yields r||s; WebAuthn (and the daemon) want ASN.1 DER. */
function der(raw: Uint8Array): Uint8Array {
  const int = (v: Uint8Array) => {
    let i = 0;
    while (i < v.length - 1 && v[i] === 0) i++;
    const body = v[i] & 0x80 ? Uint8Array.of(0, ...v.slice(i)) : v.slice(i);
    return Uint8Array.of(2, body.length, ...body);
  };
  const r = int(raw.slice(0, 32));
  const s = int(raw.slice(32));
  return Uint8Array.of(0x30, r.length + s.length, ...r, ...s);
}

export async function sign(alias: string, data: Uint8Array, _title: string): Promise<Uint8Array> {
  const k = await pair(alias);
  // The test page can veto a signature to exercise the cancelled-prompt path.
  if ((globalThis as { __denyBiometric?: boolean }).__denyBiometric) throw Object.assign(new Error('cancelled'), { code: 'E_CANCELLED' });
  return der(new Uint8Array(await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, k.privateKey, data)));
}
