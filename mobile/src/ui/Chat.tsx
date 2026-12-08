import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, Share, Text, TextInput, View } from 'react-native';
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

const iconButton = (label: string, name: IconName, onPress: () => void, size = 40) => (
  <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => ({ ...round('transparent', size), opacity: pressed ? 0.6 : 1 })}>
    <Icon name={name} size={20} color="#c4c7c5" />
  </Pressable>
);

function useCopy(text: string) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try { await Clipboard.setStringAsync(text); } catch { return; }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  return { copied, copy };
}

function UserActions({ text, onEdit }: { text: string; onEdit: (t: string) => void }) {
  const { copied, copy } = useCopy(text);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 2 }}>
      {iconButton('Edit last message', 'edit', () => onEdit(text), 36)}
      {iconButton('Copy message', copied ? 'check' : 'copy', () => void copy(), 36)}
    </View>
  );
}

function Actions({ text, last, busy }: { text: string; last: boolean; busy: boolean }) {
  const { copied, copy } = useCopy(text);
  const share = async () => {
    if (Platform.OS === 'web' && !(globalThis as any).navigator?.share) return copy();
    try { await Share.share({ message: text }); } catch { /* dismissed */ }
  };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 12, marginBottom: 8, marginLeft: -8 }}>
      {iconButton('Copy reply', copied ? 'check' : 'copy', () => void copy())}
      {iconButton('Share reply', 'share', () => void share())}
      {last && !busy && iconButton('Retry', 'retry', () => void session.send('/retry'))}
      {/* visually hidden: announces the copy without moving the row */}
      <View accessibilityLiveRegion="polite" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 }}>
        {copied && <Text>Copied</Text>}
      </View>
    </View>
  );
}

function Typing() {
  const v = useRef([0, 1, 2].map(() => new Animated.Value(0.3))).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.stagger(180, v.map((x) => Animated.sequence([Animated.timing(x, { toValue: 1, duration: 300, useNativeDriver: false }), Animated.timing(x, { toValue: 0.3, duration: 300, useNativeDriver: false })]))));
    loop.start();
    return () => loop.stop();
  }, [v]);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row', gap: 6, height: 26, alignItems: 'center', paddingHorizontal: 4, marginBottom: 20 }}>
      {v.map((x, i) => <Animated.View key={i} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.muted, opacity: x }} />)}
    </View>
  );
}

function Bubble({ item, last, busy, onEdit }: { item: Item; last?: boolean; busy?: boolean; onEdit?: (t: string) => void }) {
  if (item.kind === 'user') {
    const band = item.band && item.band !== 'web' && item.band !== 'you' ? item.band : '';
    return (
      <View style={{ alignItems: 'flex-end', marginBottom: 20 }}>
        {band ? <Text style={[type.caption, { color: c.muted, marginBottom: 4 }]}>{clean(band)}</Text> : null}
        <View style={{ maxWidth: '85%', backgroundColor: c.raised, borderRadius: radius.bubble, paddingVertical: 12, paddingHorizontal: 18 }}>
          <Text selectable style={[type.body, { color: c.text }]}>{clean(item.text)}</Text>
        </View>
        {onEdit && <UserActions text={clean(item.text)} onEdit={onEdit} />}
      </View>
    );
  }
  if (item.kind === 'notice') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginVertical: 6 }}>
        {item.band ? <Text style={[type.caption, { color: c.muted, backgroundColor: c.panel, borderRadius: 8, paddingVertical: 2, paddingHorizontal: 8, overflow: 'hidden', flexShrink: 0 }]}>{clean(item.band)}</Text> : null}
        <Text selectable style={[type.small, { color: c.muted, flexShrink: 1 }]}>{clean(item.text).replace(/^\[zephyr\] /, '')}</Text>
      </View>
    );
  }
  if (item.kind === 'tools') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 20 }}>
        <Icon name="activity" size={14} color="#a0a4ab" />
        <Text style={[type.caption, { color: '#a0a4ab', flexShrink: 1 }]}>{clean(item.text)}</Text>
      </View>
    );
  }
  const streaming = !!last && !!busy;
  return (
    <View style={{ marginBottom: streaming ? 20 : 0, paddingHorizontal: 4 }}>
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
  const [inputH, setInputH] = useState(52);
  // On the web the reported height includes the padding and never shrinks by itself: start over when the draft empties.
  useEffect(() => { if (!draft) setInputH(52); }, [draft]);
  const [focused, setFocused] = useState(false);
  const lastY = useRef(0);
  const list = useRef<FlatList<Item>>(null);
  const input = useRef<TextInput>(null);
  const atEnd = useRef(true);
  const [away, setAway] = useState(false);
  const [stopping, setStopping] = useState(false);
  const busy = !!v.snapshot?.run?.busy;
  useEffect(() => { if (!busy) setStopping(false); }, [busy]);
  const wasBusy = useRef(busy);
  const hasAgent = v.items.some((i) => i.kind === 'agent');
  useEffect(() => {
    if (wasBusy.current && !busy && hasAgent) AccessibilityInfo.announceForAccessibility('zephyr replied');
    wasBusy.current = busy;
  }, [busy, hasAgent]);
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
  const lastUser = [...v.items].reverse().find((i) => i.kind === 'user')?.key;
  const edit = async (text: string) => {
    if (!(await session.send('/undo'))) return;
    setDraft(text);
    input.current?.focus();
  };
  const jump = () => {
    atEnd.current = true;
    setAway(false);
    // Instant on the web, and again a frame later, as follow() does: a smooth scroll across a
    // virtualised list that is still measuring rows can stop short of the end there.
    const animated = Platform.OS !== 'web';
    list.current?.scrollToEnd({ animated });
    if (!animated) requestAnimationFrame(() => list.current?.scrollToEnd({ animated }));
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
      {empty && <Glow />}
      {empty ? (
        <View style={{ flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' }}>
          {v.items.length > 0 && (
            <ScrollView style={{ flexGrow: 0, maxHeight: '40%' }} contentContainerStyle={{ padding: 16 }}>
              {v.items.map((item) => <Bubble key={item.key} item={item} />)}
            </ScrollView>
          )}
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', gap: 20, paddingHorizontal: 24, paddingBottom: 96 }}>
            <Mark size={56} />
            <Text accessibilityRole="header" style={[type.greeting, { color: c.text, textAlign: 'center', fontSize: 30, fontWeight: '300', lineHeight: 38, paddingHorizontal: 24 }]}>What should zephyr do?</Text>
          </View>
          <View style={{ paddingHorizontal: 28, paddingBottom: 8 }}>
            {SUGGESTIONS.map(({ text, icon }) => (
              <Pressable
                key={text}
                accessibilityRole="button"
                accessibilityLabel={text}
                onPress={() => { setDraft(text); input.current?.focus(); }}
                style={({ pressed }) => ({ minHeight: 48, flexDirection: 'row', alignItems: 'center', opacity: pressed ? 0.6 : 1 })}
              >
                <View style={{ width: 28, height: 28, marginRight: 16, alignItems: 'center', justifyContent: 'center' }}><Icon name={icon} size={22} color={c.text} /></View>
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
          renderItem={({ item }) => <Bubble item={item} last={item.key === lastAgent} busy={busy} onEdit={item.key === lastUser && !busy ? edit : undefined} />}
          contentContainerStyle={{ padding: 16, width: '100%', maxWidth: 760, alignSelf: 'center' }}
          scrollEventThrottle={100}
          onScroll={(e) => {
            const { contentOffset: o, contentSize: z, layoutMeasurement: l } = e.nativeEvent;
            if (z.height - o.y - l.height < 80) atEnd.current = true;
            else if (o.y < lastY.current - 4) atEnd.current = false;
            lastY.current = o.y;
            setAway(!atEnd.current);
          }}
          onContentSizeChange={follow}
          onLayout={follow}
          ListFooterComponent={busy && v.items[v.items.length - 1]?.kind !== 'agent' ? <Typing /> : null}
        />
      )}
      {mine.length > 0 && <Text style={[type.caption, { color: c.muted, paddingHorizontal: 20, width: '100%', maxWidth: 760, alignSelf: 'center' }]}>{clean(mine.length + ' queued: ' + (mine[0]?.preview ?? ''))}</Text>}
      {!empty && away && (
        <View style={{ height: 0, zIndex: 1 }}>
          <Pressable accessibilityRole="button" accessibilityLabel="Jump to latest" onPress={jump} style={({ pressed }) => ({ ...round(c.raised, 40), position: 'absolute', right: 16, bottom: 8, opacity: pressed ? 0.6 : 1, shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 6 })}>
            <Icon name="chevronDown" size={22} color={c.text} />
          </Pressable>
        </View>
      )}
      {v.snapshot?.paused && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: 'rgba(255,184,107,0.14)', paddingVertical: 8, paddingHorizontal: 16 }}>
          <Text style={[type.small, { color: c.warn, flex: 1 }]}>zephyr is paused; messages wait until you resume.</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Resume zephyr" onPress={() => void session.send('/resume')} style={({ pressed }) => ({ borderRadius: radius.pill, borderWidth: 1, borderColor: c.warn, paddingVertical: 6, paddingHorizontal: 14, minHeight: 32, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
            <Text style={[type.small, { color: c.warn }]}>Resume</Text>
          </Pressable>
        </View>
      )}
      <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: c.panel, borderRadius: radius.pill, minHeight: 56, paddingVertical: 6, paddingLeft: 20, paddingRight: 6, borderWidth: 1, borderColor: focused ? 'rgba(124,196,255,0.45)' : 'transparent', maxWidth: 760, width: '100%', alignSelf: 'center' }}>
        <TextInput
          ref={input}
          accessibilityLabel="message"
          style={{ flex: 1, maxHeight: 160, minHeight: 24, paddingHorizontal: 0, paddingVertical: 14, color: c.text, fontSize: 17, textAlignVertical: 'center', ...(Platform.OS === 'web' ? ({ height: Math.min(160, inputH), outlineStyle: 'none' } as object) : null) }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onContentSizeChange={(e) => setInputH(Math.max(52, e.nativeEvent.contentSize.height))}
          value={draft}
          onChangeText={setDraft}
          multiline
          placeholder={v.linked ? 'Ask zephyr' : 'Not connected; your draft is kept'}
          onKeyPress={(e: any) => {
            const n = e.nativeEvent;
            if (Platform.OS === 'web' && n.key === 'Enter' && (n.ctrlKey || n.metaKey) && !n.isComposing) { e.preventDefault?.(); void send(); }
          }}
          placeholderTextColor={c.muted}
        />
        <View style={{ alignSelf: inputH > 56 ? 'flex-end' : 'center', flexDirection: 'row', gap: 8 }}>
        {busy && (
          <Pressable accessibilityRole="button" accessibilityLabel={stopping ? 'Stopping' : 'Stop the agent'} disabled={stopping} onPress={() => { setStopping(true); session.stop(); }} style={{ ...round(c.text, 44), opacity: stopping ? 0.5 : 1 }}>
            <Icon name="stop" size={14} color={c.bg} />
          </Pressable>
        )}
        {(!busy || !!draft.trim()) && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send message"
            accessibilityState={{ disabled: !canSend }}
            disabled={!canSend}
            onPress={() => void send()}
            style={round(canSend ? c.accent : 'rgba(255,255,255,0.08)', 44)}
          >
            <Icon name="send" size={22} color={canSend ? c.onAccent : c.muted} />
          </Pressable>
        )}
        </View>
      </View>
      <Text style={[type.caption, { fontSize: 12, color: c.muted, textAlign: 'center', marginTop: 8, width: '100%', maxWidth: 760, alignSelf: 'center' }]}>zephyr can make mistakes; it asks before sending or paying.</Text>
      </View>
    </KeyboardAvoidingView>
  );
}
