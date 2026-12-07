import Native from '../modules/zephyr-keystore';
import { fromB64, toB64 } from './bytes';

export type Availability = 'ready' | 'none_enrolled' | 'none';
export const availability = (): Availability => Native.availability();
export const hasKey = async (alias: string) => Native.hasKey(alias);
export const deleteKey = async (alias: string) => Native.deleteKey(alias);

/** Makes the hardware-backed key; returns the raw 32-byte public coordinates. */
export async function createKey(alias: string): Promise<{ x: Uint8Array; y: Uint8Array }> {
  const k = await Native.createKey(alias);
  return { x: fromB64(k.x), y: fromB64(k.y) };
}

/** BiometricPrompt, then an ECDSA P-256/SHA-256 signature in DER over `data`. */
export async function sign(alias: string, data: Uint8Array, title: string): Promise<Uint8Array> {
  return fromB64(await Native.sign(alias, toB64(data), title));
}
