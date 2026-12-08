import { StatusBar } from 'expo-status-bar';
import * as Notifications from 'expo-notifications';
import React, { useEffect, useSyncExternalStore } from 'react';
import { Platform, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as push from './src/push';
import { session } from './src/session';
import * as store from './src/storage';
import { c, useAppFonts } from './src/theme';
import { Shell } from './src/ui/Shell';
import { SignIn, Setup } from './src/ui/Setup';

let lastHandled = '';

function useResponses() {
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const handle = async (r: Notifications.NotificationResponse | null) => {
      const id = Number((r?.notification.request.content.data as { id?: number } | undefined)?.id);
      if (!r || !id) return;
      // The last response is returned again on every launch: handle each notification once.
      const nid = r.notification.request.identifier + ':' + r.actionIdentifier;
      if (nid === lastHandled || nid === (await store.load('lastNotif').catch(() => null))) return;
      lastHandled = nid;
      void store.save('lastNotif', nid).catch(() => null);
      const action = r.actionIdentifier;
      // Like sw.js: a button decides through the cookie; if the daemon refuses, show the card.
      if ((action === 'ok' || action === 'no') && (await session.quick(id, action))) return;
      session.hold(id);
    };
    Notifications.getLastNotificationResponseAsync().then(handle).catch(() => null);
    const sub = Notifications.addNotificationResponseReceivedListener((r) => void handle(r));
    return () => sub.remove();
  }, []);
}

export default function App() {
  const v = useSyncExternalStore(session.subscribe, session.getView);
  const fonts = useAppFonts(); // nothing is drawn until the face is ready (web: at most 1.5 s)
  useEffect(() => {
    void push.init();
    void session.init();
  }, []);
  useResponses();
  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <StatusBar style="light" />
        {(v.phase === 'loading' || !fonts) && <View />}
        {fonts && v.phase === 'setup' && <Setup v={v} />}
        {fonts && v.phase === 'signin' && <SignIn v={v} />}
        {fonts && v.phase === 'app' && (
          <Shell v={v} />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
