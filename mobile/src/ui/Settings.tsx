import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Platform, RefreshControl, ScrollView, View } from 'react-native';
import { said } from '../api';
import { availability } from '../keystore';
import { clean } from '../markdown';
import { pushBuilt } from '../push';
import { session, View as V } from '../session';
import { c } from '../theme';
import { Button, Group, Heading, Muted, Note, Row } from './kit';

const small = { height: 36, paddingHorizontal: 14 };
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
  const load = useCallback(
    () => session.rpc('zephyr.settings').then((r) => { setSettings(r); setNote(''); }, (e) => setNote(clean(said(e)))),
    [],
  );
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    if (v.linked) void load();
  }, [v.linked, load]);
  const built = pushBuilt();
  return (
    <ScrollView refreshControl={<RefreshControl refreshing={refreshing} tintColor={c.accent} onRefresh={() => { setRefreshing(true); void load().finally(() => setRefreshing(false)); }} />} contentContainerStyle={{ padding: 16, paddingTop: 0, paddingBottom: 32 }}>
      <Heading>This phone</Heading>
      <Group>
        <Row icon="phone" title="zephyr" subtitle={`${v.host} · ${v.linked ? 'connected' : 'not connected'}`} />
        <Row icon="key" title="Passkey" subtitle={`hardware-backed key; screen lock check: ${availability()}`} />
        <Row
          icon="bell"
          title="Notifications"
          subtitle={built ? (v.pushOn ? 'on' : 'off') : 'off: built without push (see "Enable push" in mobile/README.md)'}
          trailing={
            <>
              {built && !v.pushOn && <Button title="Turn notifications on" style={small} onPress={() => void session.enablePush().then(setPushNote)} />}
              {built && v.pushOn && <Button title="Turn notifications off" style={small} onPress={() => void session.disablePush()} />}
            </>
          }
        />
      </Group>
      <Note>{pushNote}</Note>
      <View style={{ marginTop: 16 }}>
        <Group>
          <Row icon="logout" title="Sign out" label="Sign out" onPress={() => void session.signOut()} />
          <Row icon="trash" iconColor={c.danger} titleColor={c.danger} title="Forget this phone" label="Forget this phone" onPress={forget} />
        </Group>
      </View>
      <Muted style={{ marginTop: 8, marginLeft: 16 }}>Sign out ends this session; it turns notifications off, so turn them on again after you sign in with the same passkey. Forgetting deletes this phone's key: to also remove it from zephyr, run /web rm NAME in zephyr chat.</Muted>
      <Note>{note}</Note>
      {(settings?.sections || []).map((sec: any) => (
        <View key={sec.name}>
          <Heading>{clean(String(sec.name))}</Heading>
          <Group>
            {(sec.settings || []).map((row: any) => (
              <Row key={row.key} title={clean(String(row.label))} subtitle={clean(`${row.value === null || row.value === undefined ? 'unset' : row.value} · ${row.source}`)} />
            ))}
          </Group>
        </View>
      ))}
    </ScrollView>
  );
}
