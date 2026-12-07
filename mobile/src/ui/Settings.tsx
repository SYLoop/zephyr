import React, { useEffect, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { said } from '../api';
import { availability } from '../keystore';
import { clean } from '../markdown';
import { pushBuilt } from '../push';
import { session, View as V } from '../session';
import { c, radius } from '../theme';
import { Button, Muted, Note, s } from './kit';

const card = { backgroundColor: c.panel, borderRadius: radius.card, overflow: 'hidden' as const };
const cell = { paddingVertical: 14, paddingHorizontal: 16, gap: 2 };
const divider = { height: 1, backgroundColor: c.line };

const forget = () => {
  const go = () => void session.forget();
  const msg = "This deletes this phone's key. Remove it on the daemon with /web rm NAME.";
  if (Platform.OS === 'web') {
    if (window.confirm('Forget this phone? ' + msg)) go();
  } else {
    Alert.alert('Forget this phone?', msg, [{ text: 'Cancel', style: 'cancel' }, { text: 'Forget', style: 'destructive', onPress: go }]);
  }
};

/** Read-only for now: the daemon's settings as `zephyr.settings` lists them, then this device. */
export function Settings({ v }: { v: V }) {
  const [settings, setSettings] = useState<any>(null);
  const [note, setNote] = useState('');
  const [pushNote, setPushNote] = useState('');
  useEffect(() => {
    if (!v.linked) return;
    session.rpc('zephyr.settings').then((r) => setSettings(r), (e) => setNote(clean(said(e))));
  }, [v.linked]);
  const built = pushBuilt();
  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 32 }}>
      <Text style={s.h}>This phone</Text>
      <View style={card}>
        <View style={cell}><Text style={s.text}>{v.host}</Text><Muted>{v.linked ? 'connected' : 'not connected'}</Muted></View>
        <View style={divider} />
        <View style={cell}><Text style={s.text}>Passkey</Text><Muted>{`hardware-backed key; screen lock check: ${availability()}`}</Muted></View>
        <View style={divider} />
        <View style={[cell, { flexDirection: 'row', alignItems: 'center', gap: 12 }]}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={s.text}>Notifications</Text>
            <Muted>{built ? (v.pushOn ? 'on' : 'off') : 'off: this copy of the app was built without push (mobile/README.md, "Enable push", says how to add it)'}</Muted>
          </View>
          {built && !v.pushOn && <Button title="Turn notifications on" onPress={() => void session.enablePush().then(setPushNote)} />}
          {built && v.pushOn && <Button title="Turn notifications off" onPress={() => void session.disablePush()} />}
        </View>
      </View>
      <Note>{pushNote}</Note>
      <View style={{ gap: 8, marginTop: 16 }}>
        <Button title="Sign out" onPress={() => void session.signOut()} hint="Ends this session; sign in again with this phone's passkey" />
        <Pressable accessibilityRole="button" accessibilityLabel="Forget this phone" onPress={forget} style={({ pressed }) => [s.btn, pressed && { opacity: 0.7 }]}>
          <Text style={[s.btnText, { color: c.danger }]}>Forget this phone</Text>
        </Pressable>
      </View>
      <Muted style={{ marginTop: 8, marginLeft: 4 }}>Sign out ends this session; you sign in again with the same passkey. Forgetting deletes this phone's key: to also remove it from zephyr, run /web rm NAME in zephyr chat.</Muted>
      <Note>{note}</Note>
      {(settings?.sections || []).map((sec: any) => (
        <View key={sec.name}>
          <Text style={s.h}>{clean(String(sec.name))}</Text>
          <View style={card}>
            {(sec.settings || []).map((row: any, i: number) => (
              <View key={row.key}>
                {i > 0 && <View style={divider} />}
                <View style={cell}>
                  <Text style={s.text}>{clean(String(row.label))}</Text>
                  <Muted>{clean(`${row.value === null || row.value === undefined ? 'unset' : row.value} · ${row.source}`)}</Muted>
                </View>
              </View>
            ))}
          </View>
        </View>
      ))}
    </ScrollView>
  );
}
