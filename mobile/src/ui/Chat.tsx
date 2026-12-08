import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, Share, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { clean } from '../markdown';
import { Item, session, View as V } from '../session';
import { c, elevation, radius, type } from '../theme';
import { Markdown } from './Markdown';
import { Glow, Icon, IconName, Mark } from './icons';
import { Chip, IconButton, ring } from './kit';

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

// Reply and message actions: bare 44 dp buttons, 20 dp glyphs (DESIGN-UI.md "Action row").
const iconButton = (label: string, name: IconName, onPress: () => void, color: string = c.strong) => (
  <IconButton key={label} name={name} label={label} onPress={onPress} iconSize={20} color={color} />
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
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 2, marginRight: -15 }}>
      {iconButton('Edit last message', 'edit', () => onEdit(text), c.muted)}
      {iconButton('Copy message', copied ? 'check' : 'copy', () => void copy(), c.muted)}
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
    // −15, not −12: the glyphs' ink starts 3 inside their 20 box, and the ink is what lines up with the text.
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 8, marginBottom: 12, marginLeft: -15 }}>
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
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row', gap: 6, height: 26, alignItems: 'center', marginBottom: 24 }}>
      {v.map((x, i) => <Animated.View key={i} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.muted, opacity: x }} />)}
    </View>
  );
}

// session.ts writes `▸ 2 tools  bash ×2 ✓ 1.2s`; the icon replaces the glyph and dots replace the marks.
const toolText = (t: string) =>
  t.replace(/^▸\s*/, '').replace(/ {2,}/, ' · ').replace(/ ✓ /, ' · ').replace(/ ✗ /, ' · failed · ');

// `/undo done` beside a `/undo` chip reads `done`: the chip already names the command.
const noticeText = (item: { text: string; band?: string }) => {
  const t = clean(item.text).replace(/^\[zephyr\] /, '');
  const band = item.band ? clean(item.band) : '';
  return band && t.startsWith(band + ' ') ? t.slice(band.length + 1) : t;
};

function Bubble({ item, last, busy, onEdit }: { item: Item; last?: boolean; busy?: boolean; onEdit?: (t: string) => void }) {
  if (item.kind === 'user') {
    const band = item.band && item.band !== 'web' && item.band !== 'you' ? item.band : '';
    return (
      <View style={{ alignItems: 'flex-end', marginTop: 8, marginBottom: 16 }}>
        {band ? <Text style={[type.caption, { color: c.muted, marginBottom: 6, marginRight: 4 }]}>{clean(band)}</Text> : null}
        <View style={{ maxWidth: '85%', backgroundColor: c.panel, borderRadius: radius.bubble, borderTopRightRadius: 6, paddingVertical: 11, paddingHorizontal: 18 }}>
          <Text selectable style={[type.body, { color: c.text }]}>{clean(item.text)}</Text>
        </View>
        {onEdit && <UserActions text={clean(item.text)} onEdit={onEdit} />}
      </View>
    );
  }
  if (item.kind === 'notice') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginVertical: 8 }}>
        {item.band ? <Chip label={clean(item.band)} style={{ marginTop: -2 }} /> : null}
        <Text selectable style={[type.small, { color: c.muted, flexShrink: 1 }]}>{noticeText(item)}</Text>
      </View>
    );
  }
  if (item.kind === 'tools') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14 }}>
        <Icon name="activity" size={14} color={c.muted} />
        <Text style={[type.caption, { color: c.muted, flexShrink: 1 }]}>{toolText(clean(item.text))}</Text>
      </View>
    );
  }
  const streaming = !!last && !!busy;
  return (
    <View style={{ marginBottom: streaming ? 24 : 0 }}>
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
  const [inputH, setInputH] = useState(42);
  // On the web the reported height includes the padding and never shrinks by itself: start over when the draft empties.
  useEffect(() => { if (!draft) setInputH(42); }, [draft]);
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
  const W = { width: '100%' as const, maxWidth: 760, alignSelf: 'center' as const };
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={top + 56}>
      {empty && <Glow />}
      {!v.linked && (
        <View accessibilityRole="alert" accessibilityLabel="not connected; trying again" style={{ position: 'absolute', top: 4, left: 0, right: 0, zIndex: 2, alignItems: 'center' }}>
          <Chip tone="warn" icon="warn" label="not connected; trying again" style={{ height: 32, paddingHorizontal: 14, alignSelf: 'center' }} />
        </View>
      )}
      {empty ? (
        <View style={{ flex: 1, ...W }}>
          {v.items.length > 0 && (
            <ScrollView style={{ flexGrow: 0, maxHeight: '40%' }} contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8 }}>
              {v.items.map((item) => <Bubble key={item.key} item={item} />)}
            </ScrollView>
          )}
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', gap: 16, paddingHorizontal: 28, paddingBottom: 40 }}>
            <Mark size={40} />
            <Text accessibilityRole="header" style={[type.display, { color: c.text, textAlign: 'center' }]}>What should zephyr do?</Text>
          </View>
          <View style={{ paddingLeft: 28, paddingRight: 20, paddingBottom: 12 }}>
            {SUGGESTIONS.map(({ text, icon }) => (
              <Pressable
                key={text}
                accessibilityRole="button"
                accessibilityLabel={text}
                onPress={() => { setDraft(text); input.current?.focus(); }}
                style={(st) => [{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 16, opacity: st.pressed ? 0.6 : 1 }, ring(st)]}
              >
                <Icon name={icon} size={22} color={c.text} />
                <Text style={[type.row, { color: c.text, flexShrink: 1 }]}>{text}</Text>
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
          contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8, ...W }}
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
      {!empty && away && (
        <View style={{ height: 0, zIndex: 1, alignItems: 'center' }}>
          <IconButton variant="filled" name="chevronDown" label="Jump to latest" onPress={jump} style={{ position: 'absolute', bottom: 12, ...elevation.float }} />
        </View>
      )}
      {mine.length > 0 && <Text numberOfLines={1} style={[type.caption, { color: c.muted, paddingHorizontal: 28, paddingBottom: 4, ...W }]}>{clean(mine.length + ' queued: ' + (mine[0]?.preview ?? ''))}</Text>}
      {v.snapshot?.paused && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: c.warnSoft, borderRadius: radius.card, paddingVertical: 6, paddingLeft: 16, paddingRight: 6, marginHorizontal: 20, marginBottom: 4, ...W, width: undefined }}>
          <Icon name="pause" size={18} color={c.warn} />
          <Text style={[type.small, { color: c.warn, flex: 1 }]}>zephyr is paused; messages wait until you resume.</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Resume zephyr" onPress={() => void session.send('/resume')} style={(st) => [{ minHeight: 44, paddingHorizontal: 14, borderRadius: radius.pill, justifyContent: 'center', backgroundColor: st.pressed ? 'rgba(255,184,107,0.24)' : 'transparent' }, ring(st)]}>
            <Text style={[type.label, { fontSize: 15, color: c.warn }]}>Resume</Text>
          </Pressable>
        </View>
      )}
      <View style={{ paddingHorizontal: 20, paddingTop: 6, paddingBottom: 8 }}>
      <View style={[
        { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 32, minHeight: 64, paddingVertical: 10, paddingLeft: 22, paddingRight: 10, borderWidth: 1, ...W },
        empty ? { backgroundColor: c.glass, borderColor: c.glassRim } : { backgroundColor: c.panel, borderColor: c.rim, borderTopColor: c.rimTop, ...elevation.float },
        focused && { borderColor: 'rgba(124,196,255,0.45)', borderTopColor: 'rgba(124,196,255,0.45)' },
      ]}>
        <TextInput
          ref={input}
          accessibilityLabel="message"
          style={{ ...type.body, flex: 1, maxHeight: 160, minHeight: 24, paddingHorizontal: 0, paddingVertical: 8, color: c.text, textAlignVertical: 'center', ...(Platform.OS === 'web' ? ({ height: Math.min(160, inputH), outlineStyle: 'none' } as object) : null) }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onContentSizeChange={(e) => setInputH(Math.max(42, e.nativeEvent.contentSize.height))}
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
          <Pressable accessibilityRole="button" accessibilityLabel={stopping ? 'Stopping' : 'Stop the agent'} disabled={stopping} onPress={() => { setStopping(true); session.stop(); }}
            style={(st) => [{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.strong, justifyContent: 'center', alignItems: 'center', opacity: stopping ? 0.5 : st.pressed ? 0.8 : 1 }, ring(st)]}>
            <Icon name="stop" size={14} color={c.bg} />
          </Pressable>
        )}
        {(!busy || !!draft.trim()) && (
          <IconButton variant="accent" name="send" label="Send message" disabled={!canSend} onPress={() => void send()} iconSize={22} />
        )}
        </View>
      </View>
      <Text style={[type.caption, { fontSize: 12, lineHeight: 16, color: c.muted, textAlign: 'center', marginTop: 8, ...W }]}>zephyr can make mistakes; it asks before sending or paying.</Text>
      </View>
    </KeyboardAvoidingView>
  );
}
