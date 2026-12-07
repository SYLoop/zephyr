import React, { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { said } from '../api';
import { availability } from '../keystore';
import { clean } from '../markdown';
import { pushBuilt } from '../push';
import { session, View as V } from '../session';
import { Button, Muted, Note, Row, s } from './kit';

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
    <ScrollView contentContainerStyle={{ padding: 12 }}>
      <Text style={s.h}>This phone</Text>
      <Row><Text style={s.text}>{v.host}</Text><Muted>{v.linked ? 'connected' : 'not connected'}</Muted></Row>
      <Row><Text style={s.text}>Passkey</Text><Muted>{`hardware-backed key; screen lock check: ${availability()}`}</Muted></Row>
      <Row>
        <Text style={s.text}>Notifications</Text>
        <Muted>{built ? (v.pushOn ? 'on' : 'off') : 'off: this build has no google-services.json (see mobile/README.md, "Enable push")'}</Muted>
      </Row>
      <Note>{pushNote}</Note>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        {built && !v.pushOn && <Button title="Turn notifications on" onPress={() => void session.enablePush().then(setPushNote)} />}
        {built && v.pushOn && <Button title="Turn notifications off" onPress={() => void session.disablePush()} />}
        <Button title="Sign out" onPress={() => void session.signOut()} />
        <Button title="Forget this phone" onPress={() => void session.forget()} />
      </View>
      <Muted style={{ marginTop: 6 }}>Forgetting deletes this phone's key; remove it on the daemon with /web rm NAME.</Muted>
      <Note>{note}</Note>
      {(settings?.sections || []).map((sec: any) => (
        <View key={sec.name}>
          <Text style={s.h}>{clean(String(sec.name))}</Text>
          {(sec.settings || []).map((row: any) => (
            <Row key={row.key}>
              <Text style={s.text}>{clean(String(row.label))}</Text>
              <Muted>{clean(`${row.value === null || row.value === undefined ? 'unset' : row.value} · ${row.source}`)}</Muted>
            </Row>
          ))}
        </View>
      ))}
    </ScrollView>
  );
}
