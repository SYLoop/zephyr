import React, { useEffect, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Text, TextInput, View } from 'react-native';
import { clean } from '../markdown';
import { Item, session, View as V } from '../session';
import { c } from '../theme';
import { Markdown } from './Markdown';
import { Button, Muted, s } from './kit';

export function statusText(snap: any, now = Date.now()): string {
  const run = (snap && snap.run) || {};
  if (!run.busy) return snap && snap.model ? 'idle · ' + snap.model : 'idle';
  const secs = run.since_unix_ms ? Math.max(0, Math.floor((now - run.since_unix_ms) / 1000)) : 0;
  const parts = ['working', Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0')];
  if (run.current_tool) parts.push(run.current_tool);
  if (run.tools_done) parts.push(run.tools_done + (run.tools_done === 1 ? ' tool' : ' tools'));
  return parts.join(' · ');
}

function Bubble({ item }: { item: Item }) {
  if (item.kind === 'user') {
    return (
      <View style={{ borderLeftWidth: 3, borderLeftColor: c.accent, paddingLeft: 10, marginBottom: 14 }}>
        <Muted>{item.band}</Muted>
        <Text selectable style={s.text}>{clean(item.text)}</Text>
      </View>
    );
  }
  if (item.kind === 'notice') {
    return (
      <View style={{ backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 8, padding: 10, marginBottom: 14 }}>
        {item.band ? <Muted>{item.band}</Muted> : null}
        <Text selectable style={[s.text, { fontSize: 14 }]}>{clean(item.text)}</Text>
      </View>
    );
  }
  if (item.kind === 'tools') return <Muted style={{ marginBottom: 14 }}>{item.text}</Muted>;
  return (
    <View style={{ marginBottom: 14 }}>
      <Markdown text={item.text} />
    </View>
  );
}

export function Chat({ v }: { v: V }) {
  const [draft, setDraft] = useState('');
  const [, tick] = useState(0);
  const list = useRef<FlatList<Item>>(null);
  const busy = !!v.snapshot?.run?.busy;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);
  const status = clean(statusText(v.snapshot));
  const mine = (v.snapshot?.queue || []).filter((q: any) => q.channel === 'web');
  const send = async () => {
    if (!v.linked || !draft.trim()) return;
    if (await session.send(draft)) setDraft('');
  };
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, minHeight: 48, borderBottomWidth: 1, borderBottomColor: c.line, gap: 8 }}>
        <Text accessibilityLiveRegion="polite" accessibilityLabel={'status: ' + status} numberOfLines={1} style={{ color: c.text, flex: 1 }}>{status}</Text>
        {v.snapshot?.paused ? <Muted>paused</Muted> : null}
        <Button title="Stop" hidden={!busy} onPress={() => session.stop()} label="Stop the agent" />
      </View>
      {!v.linked && (
        <View accessibilityRole="alert" accessibilityLabel="not connected" style={{ backgroundColor: c.warn, paddingVertical: 8, paddingHorizontal: 12 }}>
          <Text style={{ color: c.bg }}>not connected; trying again</Text>
        </View>
      )}
      <FlatList
        ref={list}
        data={v.items}
        keyExtractor={(i) => String(i.key)}
        renderItem={({ item }) => <Bubble item={item} />}
        contentContainerStyle={{ padding: 12 }}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}
        ListEmptyComponent={<Muted>Say something to your agent.</Muted>}
      />
      {mine.length > 0 && <Muted style={{ paddingHorizontal: 12 }}>{clean(mine.length + ' waiting: ' + (mine[0]?.preview ?? ''))}</Muted>}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 8, borderTopWidth: 1, borderTopColor: c.line }}>
        <TextInput
          accessibilityLabel="message"
          style={[s.input, { flex: 1, maxHeight: 160, paddingTop: 12, paddingBottom: 12, textAlignVertical: 'top' }]}
          value={draft}
          onChangeText={setDraft}
          multiline
          placeholder="Message"
          placeholderTextColor={c.muted}
        />
        <Button primary title="Send" disabled={!v.linked || !draft.trim()} onPress={() => void send()} label="Send message" />
      </View>
    </KeyboardAvoidingView>
  );
}
