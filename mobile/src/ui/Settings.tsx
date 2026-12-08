import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Platform, RefreshControl, ScrollView, Text, View, useWindowDimensions } from 'react-native';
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

/** Where a setting's value came from, in plain words (the daemon says `default`, `preset`, `you`, `agent (#N)`, `until HH:MM`); `preset`: the approval preset's name, when known. */
export function source(s: unknown, preset?: string): string {
  const t = String(s ?? '');
  if (t === 'default') return 'Default';
  if (t === 'preset') return preset ? `From the ${sentence(preset)} preset` : 'From the approval preset';
  if (t === 'you') return 'Set by you';
  const agent = /^agent(?: \(#(\d+)\))?$/.exec(t);
  if (agent) return agent[1] ? `Set by the agent (#${agent[1]})` : 'Set by the agent';
  return sentence(t);
}

/** A row's one value: muted, right-aligned in its own column (at most 45%). `stacked`: under the row's text instead, left-aligned (under 300 wide). */
const Value = ({ children, color = c.muted, stacked }: { children: string; color?: string; stacked?: boolean }) => (
  <Text numberOfLines={2} style={[type.small, { color, textAlign: stacked ? 'left' : 'right' }, stacked ? { marginTop: space.xxs } : { flexShrink: 1, maxWidth: '45%' }]}>{children}</Text>
);

/** Where a daemon setting's value came from, a caption under its help: the row keeps one value at the right. */
const From = ({ children }: { children: string }) => <Text style={[type.caption, { color: c.muted }]}>{children}</Text>;

/** A setting's value as words: a choice or a flag in sentence case ("Semi", "On"); anything else (a model, a text, a list) as the daemon wrote it. */
export function shown(row: { value: unknown; kind?: { type?: string; inner?: any } }): string {
  const t = String(row.value);
  const k = row.kind?.type === 'optional' ? row.kind.inner : row.kind;
  if (k?.type === 'bool') return t === 'true' ? 'On' : t === 'false' ? 'Off' : sentence(t);
  return clean(k?.type === 'choice' || k?.type === 'mode' ? sentence(t) : t);
}

const LOCK = { ready: 'Ready', none_enrolled: 'No screen lock', none: 'Unavailable' } as const;

/** This phone, then the daemon's settings as `zephyr.settings` lists them: read-only but the model (`onModel`, the model sheet). */
export function Settings({ v, onModel }: { v: V; onModel?: () => void }) {
  const [settings, setSettings] = useState<any>(null);
  const [note, setNote] = useState('');
  const [pushNote, setPushNote] = useState('');
  const load = useCallback(
    () => session.rpc('zephyr.settings').then((r) => { setSettings(r); setNote(''); }, (e) => setNote(clean(said(e)))),
    [],
  );
  const [refreshing, setRefreshing] = useState(false);
  // Again when the model changes (the model sheet), so its row is never stale.
  const model = v.snapshot?.model;
  useEffect(() => {
    if (v.linked) void load();
  }, [v.linked, load, model]);
  // Under 300 (a small phone at large text) a value goes under its row's text: a right column would leave it a word wide.
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const stacked = width > 0 && width / Math.max(1, fontScale) < 300;
  const at = (value: React.ReactElement<{ stacked?: boolean }>) => (stacked ? { children: React.cloneElement(value, { stacked }) } : { trailing: value });
  const built = pushBuilt();
  const lock = availability();
  const preset = (settings?.sections || []).flatMap((sec: any) => sec.settings || []).find((r: any) => r.key === 'approvals.preset')?.value;
  return (
    <ScrollView onLayout={(e) => setWidth(e.nativeEvent.layout.width)} refreshControl={<RefreshControl refreshing={refreshing} tintColor={c.accent} onRefresh={() => { setRefreshing(true); void load().finally(() => setRefreshing(false)); }} />} contentContainerStyle={{ paddingHorizontal: space.gutter, paddingBottom: space.x3 }}>
      {/* No icons on these rows, as in the drawer's Upcoming: every text starts on the headings' line. */}
      <Heading style={{ marginTop: space.md }}>Connection</Heading>
      <Group>
        <Row title="zephyr" subtitle={v.host} {...at(<Value color={v.linked ? c.muted : c.warn}>{v.linked ? 'Connected' : 'Not connected'}</Value>)} />
      </Group>
      <Heading>This phone</Heading>
      <Group>
        <Row title="Passkey" subtitle="Kept in this phone's secure hardware" {...at(<Value color={lock === 'ready' ? c.muted : c.warn}>{LOCK[lock]}</Value>)} />
        <Row
          title="Notifications"
          subtitle={built ? (v.pushOn ? 'On' : 'Off') : 'This build has no notifications'}
          trailing={
            !built ? undefined
            : v.pushOn ? <Button size="sm" variant="onPanel" title="Turn off" label="Turn notifications off" onPress={() => void session.disablePush()} />
            : <Button size="sm" variant="onPanel" title="Turn on" label="Turn notifications on" onPress={() => void session.enablePush().then(setPushNote)} />
          }
        />
      </Group>
      <Note>{sentence(pushNote)}</Note>
      <Note>{sentence(note)}</Note>
      {(settings?.sections || []).map((sec: any) => (
        <View key={sec.name}>
          <Heading>{clean(String(sec.name))}</Heading>
          <Group>
            {(sec.settings || []).map((row: any) => {
              const unset = row.value === null || row.value === undefined || row.value === '';
              // The daemon sends an approval class's value in effect; should one come without it, it still follows the preset.
              const value = unset ? (row.source === 'preset' ? 'Follows the preset' : 'Not set') : shown(row);
              const src = clean(source(row.source, preset));
              const from = src ? <From>{src}</From> : null;
              // The model opens the model sheet, which changes it.
              const pick = row.key === 'model' && onModel ? { onPress: onModel, chevron: true, label: `Model, ${value}`, hint: 'Opens the model list' } : {};
              // A row named like its section ("Model" under "Model") shows its value as the title instead.
              return String(row.label) === String(sec.name)
                ? <Row key={row.key} title={value} subtitle={row.help ? clean(String(row.help)) : undefined} {...pick}>{from}</Row>
                : <Row key={row.key} title={clean(String(row.label))} subtitle={row.help ? clean(String(row.help)) : undefined} {...pick}
                    {...(stacked ? { children: <>{from}<Value stacked>{value}</Value></> } : { children: from, trailing: <Value>{value}</Value> })} />;
            })}
          </Group>
        </View>
      ))}
      {settings?.sections?.length ? <Muted style={{ marginTop: space.sm, marginHorizontal: space.lg }}>{onModel && settings.sections.some((sec: any) => sec.settings?.some((r: any) => r.key === 'model')) ? 'Change the others by asking zephyr in chat.' : 'Change these by asking zephyr in chat.'}</Muted> : null}
      {/* Last: leaving this phone is the rarest thing done here. */}
      <View style={{ marginTop: space.x3 }}>
        <Group>
          <Row title="Sign out" label="Sign out" onPress={() => void session.signOut()} />
          <Row titleColor={c.danger} title="Forget this phone" label="Forget this phone" onPress={forget} />
        </Group>
      </View>
      {built && v.pushOn ? <Muted style={{ marginTop: space.sm, marginHorizontal: space.lg }}>Signing out turns notifications off until you sign in again.</Muted> : null}
    </ScrollView>
  );
}
