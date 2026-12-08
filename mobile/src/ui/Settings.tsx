import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Platform, RefreshControl, ScrollView, Text, View } from 'react-native';
import { said } from '../api';
import { availability } from '../keystore';
import { clean } from '../markdown';
import { pushBuilt } from '../push';
import { session, View as V } from '../session';
import { c, space, type } from '../theme';
import { Button, Group, Heading, Muted, Note, Row } from './kit';

// Secondary's fill is the group's own; a step up so the button reads inside a row.
const onPanel = { backgroundColor: c.raised };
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
    <ScrollView refreshControl={<RefreshControl refreshing={refreshing} tintColor={c.accent} onRefresh={() => { setRefreshing(true); void load().finally(() => setRefreshing(false)); }} />} contentContainerStyle={{ paddingHorizontal: space.gutter, paddingBottom: space.x3 }}>
      <Heading style={{ marginTop: space.md }}>This phone</Heading>
      <Group>
        <Row icon="phone" title="zephyr" subtitle={`${v.host} · ${v.linked ? 'connected' : 'not connected'}`} />
        <Row icon="key" title="Passkey" subtitle={`hardware-backed key; screen lock check: ${availability()}`} />
        <Row
          icon="bell"
          title="Notifications"
          subtitle={built ? (v.pushOn ? 'on' : 'off') : 'off: built without push (see "Enable push" in mobile/README.md)'}
          trailing={
            <>
              {built && !v.pushOn && <Button size="sm" variant="secondary" title="Turn on" label="Turn notifications on" style={onPanel} onPress={() => void session.enablePush().then(setPushNote)} />}
              {built && v.pushOn && <Button size="sm" variant="secondary" title="Turn off" label="Turn notifications off" style={onPanel} onPress={() => void session.disablePush()} />}
            </>
          }
        />
      </Group>
      <Note>{pushNote}</Note>
      <View style={{ marginTop: space.lg }}>
        <Group>
          <Row icon="logout" title="Sign out" label="Sign out" onPress={() => void session.signOut()} />
          <Row icon="trash" iconColor={c.danger} titleColor={c.danger} title="Forget this phone" label="Forget this phone" onPress={forget} />
        </Group>
      </View>
      <Muted style={{ marginTop: space.sm, marginHorizontal: space.lg }}>Signing out also turns notifications off; turn them on again after you sign in. Forgetting deletes this phone's key; to remove it from zephyr too, run /web rm NAME in zephyr chat.</Muted>
      <Note>{note}</Note>
      {(settings?.sections || []).map((sec: any) => (
        <View key={sec.name}>
          <Heading>{clean(String(sec.name))}</Heading>
          <Group>
            {(sec.settings || []).map((row: any) => (
              <Row key={row.key} title={clean(String(row.label))} subtitle={clean(`${row.value === null || row.value === undefined ? 'unset' : row.value} · ${row.source}`)}>
                {row.help ? <Text style={[type.caption, { color: c.muted, marginTop: space.xxs }]}>{clean(String(row.help))}</Text> : null}
              </Row>
            ))}
          </Group>
        </View>
      ))}
    </ScrollView>
  );
}
