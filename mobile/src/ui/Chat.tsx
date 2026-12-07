import React, { useEffect, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, Share, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { clean } from '../markdown';
import { Item, session, View as V } from '../session';
import { c, radius, TARGET, type } from '../theme';
import { Markdown } from './Markdown';
import { Glow, Icon, IconName, Mark } from './icons';

export function statusText(snap: any, now = Date.now()): string {
  const run = (snap && snap.run) || {};
  if (!run.busy) return snap && snap.model ? 'idle · ' + snap.model : 'idle';
  const secs = run.since_unix_ms ? Math.max(0, Math.floor((now - run.since_unix_ms) / 1000)) : 0;
  const parts = ['working', Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0')];
  if (run.current_tool) parts.push(run.current_tool);
  if (run.tools_done) parts.push(run.tools_done + (run.tools_done === 1 ? ' tool' : ' tools'));
  return parts.join(' · ');
}

const SUGGESTIONS: { text: string; icon: IconName }[] = [
  { text: 'Summarise what you did today', icon: 'summary' },
  { text: "What's scheduled this week?", icon: 'calendar' },
  { text: 'Remind me tomorrow at 9 am', icon: 'bell' },
];

const round = (bg: string, size: number) => ({ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, justifyContent: 'center' as const, alignItems: 'center' as const });

const iconButton = (label: string, name: IconName, onPress: () => void) => (
  <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => ({ ...round('transparent', 40), opacity: pressed ? 0.6 : 1 })}>
    <Icon name={name} size={20} color={c.muted} />
  </Pressable>
);

function Actions({ text, last, busy }: { text: string; last: boolean; busy: boolean }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try { await Clipboard.setStringAsync(text); } catch { return; }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  const share = async () => {
    if (Platform.OS === 'web' && !(globalThis as any).navigator?.share) return copy();
    try { await Share.share({ message: text }); } catch { /* dismissed */ }
  };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: -8, marginBottom: 20, marginLeft: -8 }}>
      {iconButton('Copy reply', copied ? 'check' : 'copy', () => void copy())}
      {iconButton('Share reply', 'share', () => void share())}
      {last && !busy && iconButton('Retry', 'retry', () => void session.send('/retry'))}
      {copied && <Text accessibilityLiveRegion="polite" style={[type.caption, { color: c.muted, marginLeft: 4 }]}>Copied</Text>}
    </View>
  );
}

function Bubble({ item, last, busy }: { item: Item; last?: boolean; busy?: boolean }) {
  if (item.kind === 'user') {
    const band = item.band && item.band !== 'web' && item.band !== 'you' ? item.band : '';
    return (
      <View style={{ alignItems: 'flex-end', marginBottom: 20 }}>
        {band ? <Text style={[type.caption, { color: c.muted, marginBottom: 4 }]}>{clean(band)}</Text> : null}
        <View style={{ maxWidth: '85%', backgroundColor: c.panel, borderRadius: radius.bubble, paddingVertical: 12, paddingHorizontal: 18 }}>
          <Text selectable style={[type.body, { color: c.text }]}>{clean(item.text)}</Text>
        </View>
      </View>
    );
  }
  if (item.kind === 'notice') {
    return (
      <View style={{ backgroundColor: c.panel, borderRadius: radius.card, padding: 16, marginBottom: 20 }}>
        {item.band ? <Text style={[type.caption, { color: c.muted, marginBottom: 4 }]}>{clean(item.band)}</Text> : null}
        <Text selectable style={[type.small, { color: c.text }]}>{clean(item.text)}</Text>
      </View>
    );
  }
  if (item.kind === 'tools') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 20 }}>
        <Icon name="activity" size={14} color={c.muted} />
        <Text style={[type.caption, { color: c.muted, flexShrink: 1 }]}>{clean(item.text)}</Text>
      </View>
    );
  }
  const streaming = !!last && !!busy;
  return (
    <View style={{ marginBottom: streaming ? 20 : 0 }}>
      <Markdown text={item.text} />
      {streaming ? null : <Actions text={item.text} last={!!last} busy={!!busy} />}
    </View>
  );
}

// Kept outside the component: Chat unmounts while another screen is shown, and a draft must survive that.
let kept = '';

export function Chat({ v }: { v: V }) {
  const [draft, setDraftState] = useState(kept);
  const setDraft = (t: string) => setDraftState((kept = t));
  const [inputH, setInputH] = useState(TARGET);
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
  const lastAgent = [...v.items].reverse().find((i) => i.kind === 'agent')?.key;
  const empty = !v.items.some((i) => i.kind === 'user' || i.kind === 'agent');
  if (empty) atEnd.current = true; // a new conversation follows its replies again
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={top + 56}>
      {!v.linked && (
        <View accessibilityRole="alert" accessibilityLabel="not connected; trying again" style={{ backgroundColor: c.warn, borderRadius: radius.pill, paddingVertical: 8, paddingHorizontal: 16, marginHorizontal: 16, marginTop: 4, alignSelf: 'center' }}>
          <Text style={[type.small, { color: c.onAccent }]}>not connected; trying again</Text>
        </View>
      )}
      {empty ? (
        <View style={{ flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' }}>
          <Glow />
          {v.items.length > 0 && (
            <ScrollView style={{ flexGrow: 0, maxHeight: '40%' }} contentContainerStyle={{ padding: 16 }}>
              {v.items.map((item) => <Bubble key={item.key} item={item} />)}
            </ScrollView>
          )}
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', gap: 20, paddingHorizontal: 16, paddingBottom: 96 }}>
            <Mark size={56} />
            <Text accessibilityRole="header" style={[type.greeting, { color: c.text, textAlign: 'center' }]}>What should zephyr do?</Text>
          </View>
          <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
            {SUGGESTIONS.map(({ text, icon }) => (
              <Pressable
                key={text}
                accessibilityRole="button"
                accessibilityLabel={text}
                onPress={() => { setDraft(text); input.current?.focus(); }}
                style={({ pressed }) => ({ height: 52, flexDirection: 'row', alignItems: 'center', gap: 16, opacity: pressed ? 0.6 : 1 })}
              >
                <Icon name={icon} size={22} color={c.text} />
                <Text style={{ color: c.text, fontSize: 17, flexShrink: 1 }}>{text}</Text>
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
          renderItem={({ item }) => <Bubble item={item} last={item.key === lastAgent} busy={busy} />}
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
      {mine.length > 0 && <Text style={[type.caption, { color: c.muted, paddingHorizontal: 20, width: '100%', maxWidth: 760, alignSelf: 'center' }]}>{clean(mine.length + ' queued: ' + (mine[0]?.preview ?? ''))}</Text>}
      <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, backgroundColor: c.panel, borderRadius: radius.pill, minHeight: 56, paddingVertical: 4, paddingLeft: 16, paddingRight: 4, borderWidth: 1, borderColor: focused ? c.accent : 'transparent', maxWidth: 760, width: '100%', alignSelf: 'center' }}>
        <TextInput
          ref={input}
          accessibilityLabel="message"
          style={{ flex: 1, maxHeight: 160, minHeight: TARGET, paddingHorizontal: 0, paddingVertical: 12, color: c.text, fontSize: 17, textAlignVertical: 'top', ...(Platform.OS === 'web' ? ({ height: Math.min(160, inputH), outlineStyle: 'none' } as object) : null) }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onContentSizeChange={(e) => setInputH(Math.max(TARGET, e.nativeEvent.contentSize.height))}
          value={draft}
          onChangeText={setDraft}
          multiline
          placeholder="Ask zephyr"
          placeholderTextColor={c.muted}
        />
        {busy && (
          <Pressable accessibilityRole="button" accessibilityLabel="Stop the agent" onPress={() => session.stop()} style={round(c.text, TARGET)}>
            <Icon name="stop" size={18} color={c.bg} />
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
            <Icon name="send" size={22} color={c.onAccent} />
          </Pressable>
        )}
      </View>
      <Text style={[type.caption, { color: c.muted, textAlign: 'center', marginTop: 8, width: '100%', maxWidth: 760, alignSelf: 'center' }]}>zephyr can make mistakes; it asks before it sends, posts or pays.</Text>
      </View>
    </KeyboardAvoidingView>
  );
}
