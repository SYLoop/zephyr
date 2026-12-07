import { StatusBar } from 'expo-status-bar';
import * as Notifications from 'expo-notifications';
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as push from './src/push';
import { session } from './src/session';
import { c, TARGET } from './src/theme';
import { Activity } from './src/ui/Activity';
import { Approvals, waiting } from './src/ui/Approvals';
import { Chat } from './src/ui/Chat';
import { Settings } from './src/ui/Settings';
import { SignIn, Setup } from './src/ui/Setup';

type Tab = 'chat' | 'approvals' | 'activity' | 'settings';

function useResponses() {
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const handle = async (r: Notifications.NotificationResponse | null) => {
      const id = Number((r?.notification.request.content.data as { id?: number } | undefined)?.id);
      if (!r || !id) return;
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
  const [tab, setTab] = useState<Tab>('chat');
  useEffect(() => {
    void push.init();
    void session.init();
  }, []);
  useResponses();
  useEffect(() => {
    if (v.held !== null) setTab('approvals');
  }, [v.held]);
  const n = waiting(v.proposals).length;
  const tabs: [Tab, string][] = [['chat', 'Chat'], ['approvals', n ? `Approvals (${n})` : 'Approvals'], ['activity', 'Activity'], ['settings', 'Settings']];
  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <StatusBar style="light" />
        {v.phase === 'loading' && <View />}
        {v.phase === 'setup' && <Setup v={v} />}
        {v.phase === 'signin' && <SignIn v={v} />}
        {v.phase === 'app' && (
          <View style={{ flex: 1 }}>
            <View style={{ flex: 1 }}>
              {tab === 'chat' && <Chat v={v} />}
              {tab === 'approvals' && <Approvals v={v} />}
              {tab === 'activity' && <Activity v={v} />}
              {tab === 'settings' && <Settings v={v} />}
            </View>
            <View accessibilityRole="tablist" style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: c.line }}>
              {tabs.map(([id, title]) => (
                <Pressable
                  key={id}
                  accessibilityRole="tab"
                  accessibilityLabel={title}
                  accessibilityState={{ selected: tab === id }}
                  onPress={() => setTab(id)}
                  style={{ flex: 1, minHeight: TARGET, justifyContent: 'center', alignItems: 'center' }}
                >
                  <Text style={{ color: tab === id ? c.accent : c.muted, fontSize: 14 }}>{title}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
