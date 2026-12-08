// The ceremonies of app.js (enrol(), signIn(), sign()) with the Keystore key as authenticator.
import { Client, answered, said } from './api';
import { fromB64, toB64 } from './bytes';
import * as keystore from './keystore';
import * as store from './storage';
import { assertionBody, prepareAssertion, registrationBody } from './webauthn';

export type Identity = { host: string; credId: string; userHandle: string | null; counter: number; name?: string };
const KEY = 'identity';
export const alias = (host: string) => `zephyr-passkey:${host}`;

export async function loadIdentity(): Promise<Identity | null> {
  const raw = await store.load(KEY);
  return raw ? (JSON.parse(raw) as Identity) : null;
}
const saveIdentity = (id: Identity) => store.save(KEY, JSON.stringify(id));
export async function forget(): Promise<void> {
  const id = await loadIdentity();
  if (id) await keystore.deleteKey(alias(id.host));
  await store.remove(KEY);
}

export type Randomness = (n: number) => Uint8Array;

/** Enrolment: the one-time code from `/web enrol phone`, then a new hardware key as the passkey. */
export async function enrol(client: Client, code: string, name: string, random: Randomness): Promise<Identity> {
  const start = await client.http('POST', '/api/enrol/start', { code });
  if (!start.ok) throw { message: start.body?.error || answered(client.host, start.status) };
  const o = start.body.publicKey;
  // The key is made before the daemon hears of it; a refusal leaves an unused key we replace next time.
  const { x, y } = await keystore.createKey(alias(client.host));
  const credId = random(16 + (random(1)[0] % 17));
  const { body } = registrationBody({
    challengeId: start.body.challengeId, challenge: o.challenge, host: client.host, credId, x, y, name: name || undefined,
  });
  const done = await client.http('POST', '/api/enrol/finish', body);
  if (!done.ok) {
    await keystore.deleteKey(alias(client.host));
    throw { message: done.body?.error || answered(client.host, done.status) };
  }
  const id: Identity = { host: client.host, credId: toB64(credId), userHandle: o.user?.id ?? null, counter: 0, name: done.body.name };
  await saveIdentity(id);
  return id;
}

let queue: Promise<unknown> = Promise.resolve();

/** One biometric signature over a daemon challenge. Counters are persisted before use, in order. */
export function assert(client: Client, challenge: string, title: string, challengeId?: string): Promise<Record<string, unknown>> {
  const run = async () => {
    const id = await loadIdentity();
    if (!id || id.host !== client.host) throw { message: 'this device has no passkey for that host; enrol again' };
    id.counter += 1; // WebAuthn: strictly increasing, and a skipped number is harmless
    await saveIdentity(id);
    const p = prepareAssertion(client.host, challenge, id.counter);
    let sig: Uint8Array;
    try {
      sig = await keystore.sign(alias(client.host), p.toSign, title);
    } catch (e: any) {
      throw { message: e?.code === 'E_CANCELLED' ? 'cancelled' : said(e), cancelled: e?.code === 'E_CANCELLED' };
    }
    return assertionBody(p, fromB64(id.credId), sig, id.userHandle, challengeId);
  };
  const next = queue.then(run, run);
  queue = next.catch(() => null);
  return next;
}

/** Sign-in when the cookie has lapsed. */
export async function login(client: Client): Promise<string> {
  const start = await client.http('POST', '/api/login/start', {});
  if (!start.ok) throw { message: start.body?.error || answered(client.host, start.status) };
  const body = await assert(client, start.body.publicKey.challenge, 'Sign in to zephyr', start.body.challengeId);
  const done = await client.http('POST', '/api/login/finish', body);
  if (!done.ok) throw { message: done.body?.error || answered(client.host, done.status) };
  return done.body.name;
}

/** `zephyr.web_challenge` for `op`, signed: what app.js's sign() returns. */
export async function signOp(client: Client, op: object, title: string) {
  const made = await client.rpc('zephyr.web_challenge', op);
  const a = await assert(client, made.publicKey.challenge, title);
  return { challengeId: made.challengeId, assertion: a };
}
