// The messages a browser's WebAuthn stack would build, built here because the app is its own
// authenticator (README, "Why the app is its own passkey"). Verified by the daemon in
// crates/zephyr/src/web/passkey.rs: rpIdHash, origin, flags UP+UV(+AT), ES256, counter.
import { concat, fromB64, sha256, toB64, utf8 } from './bytes';
import { Cbor, encode } from './cbor';

export const FLAG_UP = 0x01;
export const FLAG_UV = 0x04;
export const FLAG_AT = 0x40;

/** DER prefix of "EC public key, P-256, uncompressed point" (what getPublicKey() returns). */
export const SPKI_PREFIX = Uint8Array.of(
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
);

const u32 = (n: number) => Uint8Array.of((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);

export const rpIdHash = (host: string) => sha256(utf8(host));
export const origin = (host: string) => `https://${host}`;

/** The JSON a browser puts in clientDataJSON. `challenge` is base64url, as the daemon sent it. */
export function clientDataJSON(type: 'webauthn.create' | 'webauthn.get', challenge: string, host: string): Uint8Array {
  return utf8(JSON.stringify({ type, challenge, origin: origin(host) }));
}

export function coseKey(x: Uint8Array, y: Uint8Array): Uint8Array {
  // EC2, ES256, P-256; keys in CTAP2 canonical order: 1, 3, -1, -2, -3.
  return encode(new Map<number, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, x], [-3, y]]));
}

export function spki(x: Uint8Array, y: Uint8Array): Uint8Array {
  return concat(SPKI_PREFIX, Uint8Array.of(4), x, y);
}

/** authData of a registration: UP|UV|AT, count 0, zero AAGUID, the credential id and its key. */
export function registrationAuthData(host: string, credId: Uint8Array, x: Uint8Array, y: Uint8Array): Uint8Array {
  if (credId.length < 16 || credId.length > 32) throw new Error('credential id must be 16 to 32 bytes');
  return concat(
    rpIdHash(host),
    Uint8Array.of(FLAG_UP | FLAG_UV | FLAG_AT),
    u32(0),
    new Uint8Array(16),
    Uint8Array.of(credId.length >> 8, credId.length & 255),
    credId,
    coseKey(x, y),
  );
}

export function attestationObject(authData: Uint8Array): Uint8Array {
  return encode(new Map<string, Cbor>([
    ['fmt', 'none'],
    ['attStmt', new Map()],
    ['authData', authData],
  ]));
}

/** authData of an assertion: UP|UV and the counter, which must grow with every one. */
export function assertionAuthData(host: string, counter: number): Uint8Array {
  return concat(rpIdHash(host), Uint8Array.of(FLAG_UP | FLAG_UV), u32(counter));
}

export type Registration = {
  challengeId: string;
  /** base64url challenge from /api/enrol/start */
  challenge: string;
  host: string;
  credId: Uint8Array;
  x: Uint8Array;
  y: Uint8Array;
  name?: string;
};

/** The body app.js sends to /api/enrol/finish, plus the attestationObject a browser would hold. */
export function registrationBody(r: Registration) {
  const authData = registrationAuthData(r.host, r.credId, r.x, r.y);
  const body: Record<string, unknown> = {
    challengeId: r.challengeId,
    id: toB64(r.credId),
    clientDataJSON: toB64(clientDataJSON('webauthn.create', r.challenge, r.host)),
    authenticatorData: toB64(authData),
    publicKey: toB64(spki(r.x, r.y)),
    alg: -7,
  };
  if (r.name) body.name = r.name;
  return { body, attestationObject: attestationObject(authData) };
}

export type Prepared = { clientData: Uint8Array; authData: Uint8Array; toSign: Uint8Array };

/** What the key signs for an assertion: authData || SHA-256(clientDataJSON). */
export function prepareAssertion(host: string, challenge: string, counter: number): Prepared {
  const clientData = clientDataJSON('webauthn.get', challenge, host);
  const authData = assertionAuthData(host, counter);
  return { clientData, authData, toSign: concat(authData, sha256(clientData)) };
}

/** The body app.js's assertion() yields, with the daemon's challengeId in front. */
export function assertionBody(p: Prepared, credId: Uint8Array, signatureDer: Uint8Array, userHandle: string | null, challengeId?: string) {
  const body: Record<string, unknown> = {
    id: toB64(credId),
    clientDataJSON: toB64(p.clientData),
    authenticatorData: toB64(p.authData),
    signature: toB64(signatureDer),
    userHandle,
  };
  return challengeId === undefined ? body : { challengeId, ...body };
}

export const challengeBytes = (c: string) => fromB64(c);
