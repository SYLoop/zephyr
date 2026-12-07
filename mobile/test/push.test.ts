import { p256 } from '@noble/curves/nist.js';
import { fromB64, fromUtf8, toB64, utf8 } from '../src/bytes';
import { decrypt, decryptWithSecret, newPushKeys, parsePush } from '../src/rfc8291';

// RFC 8291 Appendix A, as in crates/zephyr/src/web/push.rs.
const ECDH_SECRET = 'kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs';
const UA_PRIVATE = 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94';
const AUTH = 'BTBZMqHH6r4Tts7J_aSIgg';
const UA_PUBLIC = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const BODY =
  'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN';

describe('RFC 8291 decrypt', () => {
  const body = fromB64(BODY);
  const text = 'When I grow up, I want to be a watermelon';
  it('opens the Appendix A message from the shared secret', () => {
    const out = decryptWithSecret(fromB64(ECDH_SECRET), fromB64(UA_PUBLIC), fromB64(AUTH), body);
    expect(out && fromUtf8(out)).toBe(text);
  });
  it('opens it from the user agent private key (the app\'s real path)', () => {
    const priv = fromB64(UA_PRIVATE);
    expect(toB64(p256.getPublicKey(priv, false))).toBe(UA_PUBLIC);
    const out = decrypt({ priv, pub: fromB64(UA_PUBLIC), auth: fromB64(AUTH) }, body);
    expect(out && fromUtf8(out)).toBe(text);
  });
  it('refuses a changed tag, a cut header and a wrong auth secret', () => {
    const open = (b: Uint8Array, auth = fromB64(AUTH)) => decryptWithSecret(fromB64(ECDH_SECRET), fromB64(UA_PUBLIC), auth, b);
    const bent = body.slice();
    bent[bent.length - 1] ^= 1;
    expect(open(bent)).toBeNull();
    expect(open(body.slice(0, 80))).toBeNull();
    expect(open(body, new Uint8Array(16))).toBeNull();
  });
  it('makes a key pair of the shape POST /api/push wants', () => {
    let n = 0;
    const k = newPushKeys((len) => Uint8Array.from({ length: len }, () => (n = (n * 31 + 17) & 255)));
    expect(k.pub.length).toBe(65);
    expect(k.pub[0]).toBe(4);
    expect(k.auth.length).toBe(16);
  });
});

describe('push payloads (sw.js)', () => {
  const p = (o: object) => parsePush(utf8(JSON.stringify(o)));
  it('reads cards and replies and drops the rest', () => {
    expect(p({ kind: 'card', id: 7, title: 'zephyr: approve #7', body: 'b', quick: true })).toEqual({
      kind: 'card', id: 7, title: 'zephyr: approve #7', body: 'b', quick: true,
    });
    expect(p({ kind: 'reply', body: 'hi' })).toEqual({ kind: 'reply', body: 'hi' });
    expect(p({ kind: 'other' })).toBeNull();
    expect(parsePush(utf8('not json'))).toBeNull();
    expect(parsePush(null)).toBeNull();
  });
});
