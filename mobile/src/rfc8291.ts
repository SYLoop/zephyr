// Web Push message encryption (RFC 8291, aes128gcm content coding of RFC 8188), receiving side.
// The daemon (crates/zephyr/src/web/push.rs) encrypts to the key pair this app registers and
// hands the body to FCM as `data.z` (standard base64).
import { gcm } from '@noble/ciphers/aes.js';
import { p256 } from '@noble/curves/nist.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concat, fromUtf8, utf8 } from './bytes';

export type PushKeys = { priv: Uint8Array; pub: Uint8Array; auth: Uint8Array };

/** A fresh subscription: P-256 key (65-byte uncompressed public) and a 16-byte auth secret. */
export function newPushKeys(random: (n: number) => Uint8Array): PushKeys {
  const priv = p256.utils.randomSecretKey(random(48));
  return { priv, pub: p256.getPublicKey(priv, false), auth: random(16) };
}

/** Decrypts one aes128gcm body from the shared ECDH secret (x coordinate). Null if it does not open. */
export function decryptWithSecret(ecdh: Uint8Array, uaPublic: Uint8Array, auth: Uint8Array, body: Uint8Array): Uint8Array | null {
  try {
    if (body.length < 21) return null;
    const salt = body.subarray(0, 16);
    const rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
    const idlen = body[20];
    const asPublic = body.subarray(21, 21 + idlen);
    const data = body.subarray(21 + idlen);
    if (rs < 18 || asPublic.length !== idlen) return null;
    const keyInfo = concat(utf8('WebPush: info\0'), uaPublic, asPublic);
    const ikm = hkdf(sha256, ecdh, auth, keyInfo, 32);
    const cek = hkdf(sha256, ikm, salt, utf8('Content-Encoding: aes128gcm\0'), 16);
    const base = hkdf(sha256, ikm, salt, utf8('Content-Encoding: nonce\0'), 12);
    const out: Uint8Array[] = [];
    for (let at = 0, seq = 0; at < data.length; at += rs, seq++) {
      const nonce = base.slice();
      nonce[8] ^= (seq >>> 24) & 255;
      nonce[9] ^= (seq >>> 16) & 255;
      nonce[10] ^= (seq >>> 8) & 255;
      nonce[11] ^= seq & 255;
      const plain = gcm(cek, nonce).decrypt(data.subarray(at, at + rs));
      let end = plain.length;
      while (end > 0 && plain[end - 1] === 0) end--;
      if (end === 0 || (plain[end - 1] !== 1 && plain[end - 1] !== 2)) return null;
      out.push(plain.subarray(0, end - 1));
      if (plain[end - 1] === 2) break;
    }
    return concat(...out);
  } catch {
    return null;
  }
}

export function decrypt(keys: PushKeys, body: Uint8Array): Uint8Array | null {
  if (body.length < 21 + 65) return null;
  const asPublic = body.subarray(21, 21 + body[20]);
  try {
    const ecdh = p256.getSharedSecret(keys.priv, asPublic, true).subarray(1);
    return decryptWithSecret(ecdh, keys.pub, keys.auth, body);
  } catch {
    return null;
  }
}

export type PushMessage = { kind: 'card'; id: number; title: string; body: string; quick: boolean } | { kind: 'reply'; body: string };

/** The payload the daemon sends, as sw.js reads it; anything else is dropped. */
export function parsePush(plain: Uint8Array | null): PushMessage | null {
  if (!plain) return null;
  try {
    const p = JSON.parse(fromUtf8(plain));
    if (p.kind === 'card') {
      return { kind: 'card', id: Number(p.id), title: String(p.title || 'zephyr'), body: String(p.body || ''), quick: !!p.quick };
    }
    if (p.kind === 'reply') return { kind: 'reply', body: String(p.body || '') };
  } catch {
    // not ours
  }
  return null;
}
