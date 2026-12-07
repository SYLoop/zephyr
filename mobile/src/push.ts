// FCM push, data-only: `data.z` is an RFC 8291 body the daemon encrypted to a key pair made
// here. A background task decrypts it and shows the notification sw.js would (DESIGN §4.3.3).
import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import { Client } from './api';
import { fromB64, toB64 } from './bytes';
import { decrypt, newPushKeys, parsePush, PushKeys, PushMessage } from './rfc8291';
import * as store from './storage';

export const TASK = 'zephyr-push';
const KEYS = 'push';
export const CHANNEL = 'zephyr';
/** Whether this build has google-services.json (app.config.ts sets it). */
export const pushBuilt = (): boolean => !!(Constants.expoConfig?.extra as { push?: boolean } | undefined)?.push;

type Saved = { priv: string; pub: string; auth: string; token?: string };

async function keys(): Promise<{ keys: PushKeys; saved: Saved }> {
  const raw = await store.load(KEYS);
  let saved: Saved | null = raw ? JSON.parse(raw) : null;
  if (!saved) {
    const k = newPushKeys(Crypto.getRandomBytes);
    saved = { priv: toB64(k.priv), pub: toB64(k.pub), auth: toB64(k.auth) };
    await store.save(KEYS, JSON.stringify(saved));
  }
  return { saved, keys: { priv: fromB64(saved.priv), pub: fromB64(saved.pub), auth: fromB64(saved.auth) } };
}

export async function resetPushKeys() {
  await store.remove(KEYS);
}

/** Subscribes this device: the raw FCM token, and the keys the daemon encrypts to. */
export async function register(client: Client): Promise<void> {
  if (!pushBuilt()) throw { message: 'this build has no google-services.json, so push is off' };
  await ensureChannel();
  const perm = await Notifications.requestPermissionsAsync();
  if (!perm.granted) throw { message: 'notifications are blocked for zephyr in system settings' };
  const token = (await Notifications.getDevicePushTokenAsync()).data as string;
  const { keys: k, saved } = await keys();
  const res = await client.http('POST', '/api/push', {
    endpoint: 'fcm:' + token,
    keys: { p256dh: toB64(k.pub), auth: toB64(k.auth) },
  });
  if (!res.ok) throw { message: res.body.error || 'the daemon does not send to this push service' };
  saved.token = token;
  await store.save(KEYS, JSON.stringify(saved));
}

export async function unregister(client: Client): Promise<void> {
  const raw = await store.load(KEYS);
  const token = raw ? (JSON.parse(raw) as Saved).token : undefined;
  if (token) await client.http('DELETE', '/api/push', { endpoint: 'fcm:' + token }).catch(() => null);
  await resetPushKeys();
}

export async function isRegistered(): Promise<boolean> {
  const raw = await store.load(KEYS);
  return !!raw && !!(JSON.parse(raw) as Saved).token;
}

async function ensureChannel() {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(CHANNEL, {
    name: 'zephyr approvals and replies',
    importance: Notifications.AndroidImportance.HIGH,
  });
}

async function ensureCategories() {
  const btn = (identifier: string, buttonTitle: string) => ({ identifier, buttonTitle, options: { opensAppToForeground: true } });
  await Notifications.setNotificationCategoryAsync('card-quick', [btn('ok', 'Approve'), btn('no', 'Deny')]);
  await Notifications.setNotificationCategoryAsync('card', [btn('no', 'Deny')]);
}

/** Exactly what sw.js shows: a card (title, body, tag card-<id>, Approve if quick, Deny) or a reply. */
export async function show(m: PushMessage): Promise<void> {
  await ensureChannel();
  await ensureCategories();
  const content: Notifications.NotificationContentInput =
    m.kind === 'card'
      ? { title: m.title, body: m.body, data: { id: m.id }, categoryIdentifier: m.quick ? 'card-quick' : 'card', autoDismiss: false }
      : { title: 'zephyr', body: m.body, data: {} };
  await Notifications.scheduleNotificationAsync({
    identifier: m.kind === 'card' ? 'card-' + m.id : 'reply', // same tag replaces, as in a browser
    content,
    trigger: { channelId: CHANNEL },
  });
}

/** The FCM data message's `z`, in whichever place expo-notifications put it. */
export function bodyOf(task: any): Uint8Array | null {
  const z = task?.data?.data?.z ?? task?.data?.z ?? task?.data?.notification?.data?.z ?? task?.notification?.data?.z;
  if (typeof z !== 'string') return null;
  try {
    return fromB64(z);
  } catch {
    return null;
  }
}

export async function handle(task: any): Promise<void> {
  const body = bodyOf(task);
  if (!body) return;
  const { keys: k } = await keys();
  const m = parsePush(decrypt(k, body));
  if (m) await show(m);
}

// Must run at module load, in the headless JS context too (index.ts imports this file).
if (Platform.OS !== 'web') TaskManager.defineTask(TASK, async ({ data, error }) => {
  if (error) return;
  try {
    await handle({ data });
  } catch {
    // a message we cannot read is dropped, never shown half-decoded
  }
});

export async function init() {
  if (Platform.OS === 'web') return;
  Notifications.setNotificationHandler({
    handleNotification: async (n) => {
      // The raw FCM data message has no content of its own: only our local notifications show.
      const remote = (n.request.trigger as { type?: string } | null)?.type === 'push';
      return { shouldShowBanner: !remote, shouldShowList: !remote, shouldPlaySound: false, shouldSetBadge: false };
    },
  });
  if (pushBuilt()) {
    await ensureChannel();
    await ensureCategories();
    await Notifications.registerTaskAsync(TASK).catch(() => null);
  }
}
