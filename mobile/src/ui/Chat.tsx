import React, { useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { clean } from '../markdown';
import { Item, session, View as V } from '../session';
import { c, radius, TARGET } from '../theme';
import { Markdown } from './Markdown';
import { Mark, SendIcon, StopIcon } from './icons';
import { Muted, s } from './kit';

export function statusText(snap: any, now = Date.now()): string {
  const run = (snap && snap.run) || {};
  if (!run.busy) return snap && snap.model ? 'idle · ' + snap.model : 'idle';
  const secs = run.since_unix_ms ? Math.max(0, Math.floor((now - run.since_unix_ms) / 1000)) : 0;
  const parts = ['working', Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0')];
  if (run.current_tool) parts.push(run.current_tool);
  if (run.tools_done) parts.push(run.tools_done + (run.tools_done === 1 ? ' tool' : ' tools'));
  return parts.join(' · ');
}

const SUGGESTIONS = ['Summarise what you did today', "What's scheduled this week?", 'Remind me tomorrow at 9 am'];

function Bubble({ item }: { item: Item }) {
  if (item.kind === 'user') {
    const band = item.band && item.band !== 'web' && item.band !== 'you' ? item.band : '';
    return (
      <View style={{ alignItems: 'flex-end', marginBottom: 16 }}>
        {band ? <Muted style={{ marginBottom: 4 }}>{clean(band)}</Muted> : null}
        <View style={{ maxWidth: '85%', backgroundColor: c.panel, borderRadius: radius.bubble, paddingVertical: 12, paddingHorizontal: 16 }}>
          <Text selectable style={s.text}>{clean(item.text)}</Text>
        </View>
      </View>
    );
  }
  if (item.kind === 'notice') {
    return (
      <View style={{ backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: radius.card, padding: 12, marginBottom: 16 }}>
        {item.band ? <Muted style={{ marginBottom: 4 }}>{clean(item.band)}</Muted> : null}
        <Text selectable style={[s.text, { fontSize: 14 }]}>{clean(item.text)}</Text>
      </View>
    );
  }
  if (item.kind === 'tools') return <Muted style={{ marginBottom: 16, fontSize: 12 }}>{clean(item.text)}</Muted>;
  return (
    <View style={{ marginBottom: 16 }}>
      <Markdown text={item.text} />
    </View>
  );
}

const round = (bg: string, size: number) => ({ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, justifyContent: 'center' as const, alignItems: 'center' as const });

// Kept outside the component: Chat unmounts while another screen is shown, and a draft must survive that.
let kept = '';

export function Chat({ v }: { v: V }) {
  const [draft, setDraftState] = useState(kept);
  const setDraft = (t: string) => setDraftState((kept = t));
  const [inputH, setInputH] = useState(44);
  const [focused, setFocused] = useState(false);
  const lastY = useRef(0);
  const list = useRef<FlatList<Item>>(null);
  const input = useRef<TextInput>(null);
  const atEnd = useRef(true);
  const busy = !!v.snapshot?.run?.busy;
  const top = useSafeAreaInsets().top;
  const mine = (v.snapshot?.queue || []).filter((q: any) => q.channel === 'web');
  const canSend = v.linked && !!draft.trim();
  const send = async () => {
    if (!canSend) return;
    const text = draft;
    setDraft('');
    atEnd.current = true; // your own message is followed to the end
    if (!(await session.send(text)) && !kept) setDraft(text);
  };
  // A frame later as well: a virtualised list can still be laying out rows it just measured.
  const follow = () => {
    if (!atEnd.current) return;
    list.current?.scrollToEnd({ animated: false });
    requestAnimationFrame(() => atEnd.current && list.current?.scrollToEnd({ animated: false }));
  };
  // Only the daemon's notices (as after /new) still count as an empty conversation: they show above the greeting.
  const empty = !v.items.some((i) => i.kind === 'user' || i.kind === 'agent');
  if (empty) atEnd.current = true; // a new conversation follows its replies again
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={top + 56}>
      {!v.linked && (
        <View accessibilityRole="alert" accessibilityLabel="not connected; trying again" style={{ backgroundColor: c.warn, paddingVertical: 8, paddingHorizontal: 16 }}>
          <Text style={{ color: c.bg }}>not connected; trying again</Text>
        </View>
      )}
      {empty ? (
        <View style={{ flex: 1, justifyContent: 'space-between' }}>
          {v.items.length > 0 && (
            <ScrollView style={{ flexGrow: 0, maxHeight: '50%' }} contentContainerStyle={{ padding: 16 }}>
              {v.items.map((item) => <Bubble key={item.key} item={item} />)}
            </ScrollView>
          )}
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', gap: 16, paddingHorizontal: 16 }}>
            <Mark size={48} />
            <Text accessibilityRole="header" style={{ color: c.text, fontSize: 28, fontWeight: '400', textAlign: 'center' }}>What should zephyr do?</Text>
          </View>
          <View style={{ paddingHorizontal: 16 }}>
            {SUGGESTIONS.map((t) => (
              <Pressable
                key={t}
                accessibilityRole="button"
                accessibilityLabel={t}
                onPress={() => { setDraft(t); input.current?.focus(); }}
                style={({ pressed }) => ({ minHeight: TARGET, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
              >
                <Text style={{ color: c.text, fontSize: 16 }}>{t}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : (
        <FlatList
          ref={list}
          style={{ flex: 1 }}
          data={v.items}
          keyExtractor={(i) => String(i.key)}
          renderItem={({ item }) => <Bubble item={item} />}
          contentContainerStyle={{ padding: 16, width: '100%', maxWidth: 760, alignSelf: 'center' }}
          scrollEventThrottle={100}
          onScroll={(e) => {
            const { contentOffset: o, contentSize: z, layoutMeasurement: l } = e.nativeEvent;
            if (z.height - o.y - l.height < 80) atEnd.current = true;
            else if (o.y < lastY.current - 4) atEnd.current = false;
            lastY.current = o.y;
          }}
          onContentSizeChange={follow}
          onLayout={follow}
        />
      )}
      {mine.length > 0 && <Muted style={{ paddingHorizontal: 16 }}>{clean(mine.length + ' queued: ' + (mine[0]?.preview ?? ''))}</Muted>}
      <View style={{ padding: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, backgroundColor: c.panel, borderRadius: radius.pill, padding: 6, borderWidth: 1, borderColor: focused ? c.accent : 'transparent', maxWidth: 760, width: '100%', alignSelf: 'center' }}>
        <TextInput
          ref={input}
          accessibilityLabel="message"
          style={{ flex: 1, maxHeight: 160, minHeight: 44, paddingHorizontal: 12, paddingVertical: 10, color: c.text, fontSize: 16, textAlignVertical: 'top', ...(Platform.OS === 'web' ? ({ height: Math.min(160, inputH), outlineStyle: 'none' } as object) : null) }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onContentSizeChange={(e) => setInputH(Math.max(44, e.nativeEvent.contentSize.height))}
          value={draft}
          onChangeText={setDraft}
          multiline
          placeholder="Ask zephyr"
          placeholderTextColor={c.muted}
        />
        {busy && (
          <Pressable accessibilityRole="button" accessibilityLabel="Stop the agent" onPress={() => session.stop()} style={round(c.text, 44)}>
            <StopIcon color={c.bg} />
          </Pressable>
        )}
        {(!busy || !!draft.trim()) && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send message"
            accessibilityState={{ disabled: !canSend }}
            disabled={!canSend}
            onPress={() => void send()}
            style={{ ...round(c.accent, TARGET), opacity: canSend ? 1 : 0.45 }}
          >
            <SendIcon />
          </Pressable>
        )}
      </View>
      </View>
    </KeyboardAvoidingView>
  );
}
