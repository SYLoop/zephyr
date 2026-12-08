import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Platform, RefreshControl, ScrollView, Text, View } from 'react-native';
import { said, sentence } from '../api';
import { availability } from '../keystore';
import { clean } from '../markdown';
import { pushBuilt } from '../push';
import { session, View as V } from '../session';
import { c, space, type } from '../theme';
import { Button, Group, Heading, Muted, Note, Row } from './kit';
const forget = () => {
  const go = () => void session.forget();
  const msg = "This deletes this phone's key. Remove it on the daemon with /web rm NAME.";
  if (Platform.OS === 'web') {
    if (window.confirm('Forget this phone? ' + msg)) go();
  } else {
    Alert.alert('Forget this phone?', msg, [{ text: 'Cancel', style: 'cancel' }, { text: 'Forget', style: 'destructive', onPress: go }]);
  }
};

/** Where a setting's value came from, in plain words (the daemon says `default`, `preset`, `you`, `agent (#N)`, `until HH:MM`). */
export function source(s: unknown): string {
  const t = String(s ?? '');
  if (t === 'default') return 'Default';
  if (t === 'preset') return 'From the approval preset';
  if (t === 'you') return 'Set by you';
  const agent = /^agent(?: \(#(\d+)\))?$/.exec(t);
  if (agent) return agent[1] ? `Set by the agent (#${agent[1]})` : 'Set by the agent';
  return sentence(t);
}

/** A value at the right of a row, muted and right-aligned in its own column (at most 45%, wrapping on narrow screens); a caption under it. */
const Value = ({ children, color = c.muted, under }: { children: string; color?: string; under?: string }) => (
  <View style={{ flexShrink: 1, maxWidth: '45%', alignItems: 'flex-end', gap: space.xxs }}>
    <Text numberOfLines={3} style={[type.small, { color, textAlign: 'right' }]}>{children}</Text>
    {under ? <Text style={[type.caption, { color: c.muted, textAlign: 'right' }]}>{under}</Text> : null}
  </View>
);

const LOCK = { ready: 'Ready', none_enrolled: 'No screen lock', none: 'Unavailable' } as const;

/** Read-only for now: this phone, then the daemon's settings as `zephyr.settings` lists them. */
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
  const lock = availability();
  return (
    <ScrollView refreshControl={<RefreshControl refreshing={refreshing} tintColor={c.accent} onRefresh={() => { setRefreshing(true); void load().finally(() => setRefreshing(false)); }} />} contentContainerStyle={{ paddingHorizontal: space.gutter, paddingBottom: space.x3 }}>
      <Heading style={{ marginTop: space.md }}>This phone</Heading>
      <Group>
        <Row icon="phone" title="zephyr" subtitle={v.host} trailing={<Value color={v.linked ? c.muted : c.warn}>{v.linked ? 'Connected' : 'Not connected'}</Value>} />
        <Row icon="key" title="Passkey" subtitle="Kept in this phone's secure hardware" trailing={<Value color={lock === 'ready' ? c.muted : c.warn}>{LOCK[lock]}</Value>} />
        <Row
          icon="bell"
          title="Notifications"
          subtitle={built ? (v.pushOn ? 'On' : 'Off') : 'This build has no notifications'}
          trailing={
            !built ? <Value>Off</Value>
            : v.pushOn ? <Button size="sm" variant="onPanel" title="Turn off" label="Turn notifications off" onPress={() => void session.disablePush()} />
            : <Button size="sm" variant="onPanel" title="Turn on" label="Turn notifications on" onPress={() => void session.enablePush().then(setPushNote)} />
          }
        />
      </Group>
      <Note>{sentence(pushNote)}</Note>
      <View style={{ marginTop: space.lg }}>
        <Group>
          <Row icon="logout" title="Sign out" label="Sign out" onPress={() => void session.signOut()} />
          <Row icon="trash" iconColor={c.danger} titleColor={c.danger} title="Forget this phone" label="Forget this phone" onPress={forget} />
        </Group>
      </View>
      <Muted style={{ marginTop: space.sm, marginHorizontal: space.lg }}>Signing out turns notifications off until you sign in again. Forgetting deletes this phone's key; to remove it from zephyr too, run /web rm NAME in zephyr chat.</Muted>
      <Note>{sentence(note)}</Note>
      {(settings?.sections || []).map((sec: any) => {
        const rows: any[] = sec.settings || [];
        // A section holding one row named like itself ("Model" › "Model") needs no heading over it.
        const fold = rows.length === 1 && String(rows[0].label) === String(sec.name);
        return (
          <View key={sec.name} style={fold ? { marginTop: space.xxl } : undefined}>
            {!fold && <Heading>{clean(String(sec.name))}</Heading>}
            <Group>
              {rows.map((row: any) => (
                <Row key={row.key} title={clean(String(row.label))} subtitle={row.help ? clean(String(row.help)) : undefined}
                  trailing={<Value under={clean(source(row.source))}>{row.value === null || row.value === undefined || row.value === '' ? 'Not set' : clean(String(row.value))}</Value>} />
              ))}
            </Group>
          </View>
        );
      })}
    </ScrollView>
  );
}
