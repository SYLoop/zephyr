import React, { useEffect, useId, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, Share, Text, TextInput, useWindowDimensions, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { clean, notice } from '../markdown';
import { Item, session, View as V } from '../session';
import { c, elevation, icon, radius, type } from '../theme';
import { hangul, Markdown, unbroken, wraps } from './Markdown';
import { Glow, Icon, IconName, Mark } from './icons';
import { Chip, glassFocus, IconButton, ring } from './kit';
import { useReducedMotion } from './motion';

/** A model id as shown: without its `provider/` prefix or its date (`anthropic/claude-x-20250514` → `claude-x`). */
export const shortModel = (m: string): string => String(m).replace(/^.*\//, '').replace(/-\d{8}(?=-|$)/, '');

export function statusText(snap: any, now = Date.now()): string {
  const run = (snap && snap.run) || {};
  if (!run.busy) return snap && snap.model ? 'idle · ' + shortModel(snap.model) : 'idle';
  const secs = run.since_unix_ms ? Math.max(0, Math.floor((now - run.since_unix_ms) / 1000)) : 0;
  const parts = ['working', secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`];
  if (run.current_tool) parts.push(run.current_tool);
  if (run.tools_done) parts.push(run.tools_done + (run.tools_done === 1 ? ' tool' : ' tools'));
  return parts.join(' · ');
}

const SUGGESTIONS: { text: string; icon: IconName }[] = [
  { text: 'Summarise what you did today', icon: 'summary' },
  { text: "What's scheduled this week?", icon: 'calendar' },
  { text: 'Remind me tomorrow at 9 am', icon: 'bell' },
];

// Reply and message actions: bare 44 dp targets, 22 dp glyphs, side by side (DESIGN-UI.md "Action row").
const iconButton = (label: string, name: IconName, onPress: () => void, color: string = c.strong) => (
  <IconButton key={label} name={name} label={label} onPress={onPress} size={44} iconSize={icon.row} color={color} />
);
// Read by screen readers, never seen: who said a message. On the web a hidden element just before the text
// (outside it, so the text is still found whole); native reads the text's label.
const srOnly = { position: 'absolute' as const, width: 1, height: 1, overflow: 'hidden' as const, opacity: 0 };
const Who = ({ who }: { who: string }) => (Platform.OS === 'web' ? <Text style={srOnly}>{who + ': '}</Text> : null);
const spoken = (who: string, text: string) => (Platform.OS === 'web' ? undefined : `${who}: ${text}`);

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
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 0, marginRight: -14 }}>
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
    // −14: 11 to the 22 glyph's box, 3 more to its ink, and the ink is what lines up with the text.
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4, marginBottom: 10, marginLeft: -14 }}>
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

// `reduced` comes from Chat, which stays mounted: the setting is known before the dots first show.
function Typing({ reduced }: { reduced: boolean }) {
  const v = useRef([0, 1, 2].map(() => new Animated.Value(0.3))).current;
  useEffect(() => {
    // Reduced motion: three still dots, a little brighter so they still read as "working".
    if (reduced) { v.forEach((x) => x.setValue(0.6)); return; }
    const loop = Animated.loop(Animated.stagger(180, v.map((x) => Animated.sequence([Animated.timing(x, { toValue: 1, duration: 300, useNativeDriver: false }), Animated.timing(x, { toValue: 0.3, duration: 300, useNativeDriver: false })]))));
    loop.start();
    return () => loop.stop();
  }, [v, reduced]);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row', gap: 6, height: 26, alignItems: 'center', marginBottom: 24 }}>
      {v.map((x, i) => <Animated.View key={i} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.muted, opacity: x }} />)}
    </View>
  );
}

// Consecutive daemon notices show as one group; `/new`'s is not shown on the empty state it made.
type Said = { key: number; text: string; band?: string };
type Row = Item | { key: number; kind: 'notices'; parts: Said[] };
function rows(items: Item[], empty: boolean): Row[] {
  const out: Row[] = [];
  for (const i of items) {
    if (i.kind !== 'notice') { out.push(i); continue; }
    if (empty && notice(i.text, i.band).kind === 'new') continue;
    const prev = out[out.length - 1];
    // A pause and then its resume, with nothing between: together they changed nothing, so neither shows.
    const said = (x: Said) => notice(x.text, x.band).text;
    if (prev && prev.kind === 'notices' && said(i) === 'Resumed' && said(prev.parts[prev.parts.length - 1]) === 'Paused') {
      prev.parts.pop();
      if (!prev.parts.length) out.pop();
      continue;
    }
    if (prev && prev.kind === 'notices') prev.parts.push(i);
    else out.push({ key: i.key, kind: 'notices', parts: [i] });
  }
  return out;
}

/** The daemon's replies: a known short one as a centred caption, anything else word for word in a quiet panel. */
function Notices({ parts }: { parts: Said[] }) {
  return (
    <View style={{ marginTop: 4, marginBottom: 16, gap: 8 }}>
      {parts.map((p) => {
        const n = notice(p.text, p.band);
        if (n.short) {
          return (
            <View key={p.key}>
              <Who who="zephyr notice" />
              <Text selectable {...hangul} accessibilityLabel={spoken('zephyr notice', n.text)} style={[type.caption, { color: c.muted, textAlign: 'center', paddingHorizontal: 12 }, wraps]}>{unbroken(n.text)}</Text>
            </View>
          );
        }
        return (
          <View key={p.key} style={{ backgroundColor: c.sunken, borderRadius: radius.md, paddingVertical: 12, paddingHorizontal: 16, gap: 4 }}>
            {p.band ? <Text style={[type.caption, { color: c.muted }]}>{clean(p.band)}</Text> : null}
            <Who who="zephyr notice" />
            <Text selectable {...hangul} accessibilityLabel={spoken('zephyr notice', n.text)} style={[type.small, { color: c.text }, wraps]}>{unbroken(n.text)}</Text>
          </View>
        );
      })}
    </View>
  );
}

function Bubble({ item, last, busy, onEdit }: { item: Row; last?: boolean; busy?: boolean; onEdit?: (t: string) => void }) {
  if (item.kind === 'notices') return <Notices parts={item.parts} />;
  if (item.kind === 'user') {
    // The channel, only when the message came from somewhere other than this app.
    const band = item.band && item.band !== 'web' && item.band !== 'you' ? 'from ' + clean(item.band) : '';
    const text = clean(item.text);
    return (
      <View style={{ alignItems: 'flex-end', marginTop: 8, marginBottom: 16 }}>
        {band ? <Text style={[type.caption, { color: c.muted, marginBottom: 6 }]}>{band}</Text> : null}
        <View style={{ maxWidth: '85%', backgroundColor: c.panel, borderRadius: radius.bubble, borderTopRightRadius: 6, paddingVertical: 11, paddingHorizontal: 18 }}>
          <Who who="You" />
          <Text selectable {...hangul} accessibilityLabel={spoken('You', text)} style={[type.body, { color: c.text }, wraps]}>{unbroken(text)}</Text>
        </View>
        {onEdit && <UserActions text={text} onEdit={onEdit} />}
      </View>
    );
  }
  if (item.kind === 'notice') return <Notices parts={[item]} />;
  if (item.kind === 'tools') {
    // toolText's ` · failed` (before the time, or last): that word in the warning colour.
    const [head, tail] = clean(item.text).split(/ · failed(?= · [\d.]+s$|$)/);
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14 }}>
        <Icon name="activity" size={14} color={c.muted} />
        <Text style={[type.caption, { color: c.muted, flexShrink: 1 }]}>
          {head}
          {tail !== undefined && <>{' · '}<Text style={{ color: c.warn }}>failed</Text>{tail}</>}
        </Text>
      </View>
    );
  }
  const streaming = !!last && !!busy;
  return (
    <View style={{ marginBottom: streaming ? 24 : 0 }}>
      <Who who="Agent" />
      <Markdown text={item.text} />
      {item.stopped ? <Text style={[type.caption, { color: c.muted, marginTop: 8 }]}>Stopped</Text> : null}
      {streaming ? null : <Actions text={item.text} last={!!last} busy={!!busy} />}
    </View>
  );
}

/** 20 of `c.bg` fading to clear over the transcript's edge (the bar's fade, DESIGN-UI.md 4.3), so text going under is not cut sharp. */
const FADE = 20;
function Fade({ edge }: { edge: 'top' | 'bottom' }) {
  const id = 'chatfade' + useId().replace(/[^a-zA-Z0-9]/g, '');
  const stops: [number, number][] = [[0, 1], [0.35, 0.75], [1, 0]];
  return (
    // Height 0 in the flow: it draws over the list beside it and moves nothing.
    <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ height: 0, zIndex: 1 }}>
      <Svg width="100%" height={FADE} style={{ position: 'absolute', left: 0, right: 0, [edge]: 0 }}>
        <Defs>
          <LinearGradient id={id} x1="0" y1={edge === 'top' ? '0' : '1'} x2="0" y2={edge === 'top' ? '1' : '0'}>
            {stops.map(([o, a]) => <Stop key={o} offset={o} stopColor={c.bg} stopOpacity={a} />)}
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height={FADE} fill={`url(#${id})`} />
      </Svg>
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
  const list = useRef<FlatList<Row>>(null);
  const input = useRef<TextInput>(null);
  const atEnd = useRef(true);
  // When the owner last moved the list themselves. Only that leaves the end: a row above shrinking (the
  // Edit row going at a send) clamps the scroll upward too, and its event can come after new rows grew.
  const touched = useRef(0);
  const intent = () => { touched.current = Date.now(); };
  const [away, setAway] = useState(false);
  const [stopping, setStopping] = useState(false);
  const busy = !!v.snapshot?.run?.busy;
  const reduced = useReducedMotion();
  useEffect(() => { if (!busy) setStopping(false); }, [busy]);
  const wasBusy = useRef(busy);
  const hasAgent = v.items.some((i) => i.kind === 'agent');
  useEffect(() => {
    if (wasBusy.current && !busy && hasAgent) AccessibilityInfo.announceForAccessibility('zephyr replied');
    wasBusy.current = busy;
  }, [busy, hasAgent]);
  const top = useSafeAreaInsets().top;
  const narrow = useWindowDimensions().width < 400;
  const mine = (v.snapshot?.queue || []).filter((q: any) => q.channel === 'web');
  const canSend = v.linked && !!draft.trim();
  const send = async () => {
    if (!canSend) return;
    const text = draft;
    setDraft('');
    atEnd.current = true; // your own message is followed to the end
    if (!(await session.send(text)) && !kept) setDraft(text);
  };
  // "File", as app.js's: each file goes up on its own, saved for the agent, and its line joins the draft.
  const [uploading, setUploading] = useState(false);
  const attach = async () => {
    const picked = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true }).catch(() => null);
    if (!picked || picked.canceled) return;
    setUploading(true);
    for (const a of picked.assets) {
      const line = await session.upload(a.name, a.uri, a.size);
      if (line) setDraft(kept ? kept + '\n' + line : line);
    }
    setUploading(false);
  };
  const lastUser = [...v.items].reverse().find((i) => i.kind === 'user')?.key;
  const edit = async (text: string) => {
    if (!(await session.send('/undo'))) return;
    setDraft(text);
    input.current?.focus();
  };
  // The ScrollView's own scrollToEnd: FlatList's goes by row heights it estimated, which run short
  // after a tall reply, so following "to the end" scrolled up and looked like the owner leaving it.
  const toEnd = (animated: boolean) => (list.current?.getNativeScrollRef() as any)?.scrollToEnd?.({ animated });
  const jump = () => {
    atEnd.current = true;
    setAway(false);
    // Instant on the web, and again a frame later, as follow() does: a smooth scroll across a
    // virtualised list that is still measuring rows can stop short of the end there.
    const animated = Platform.OS !== 'web' && !reduced;
    toEnd(animated);
    if (!animated) requestAnimationFrame(() => toEnd(false));
    // The button goes once at the end: keep focus in the composer, not lost to the page (web; native would raise the keyboard).
    if (Platform.OS === 'web') input.current?.focus();
  };
  // A frame later as well: a virtualised list can still be laying out rows it just measured.
  const follow = () => {
    if (!atEnd.current) return;
    toEnd(false);
    requestAnimationFrame(() => atEnd.current && toEnd(false));
  };
  // The web has no drag events for a wheel, the keyboard or the scrollbar: listen on the list's node.
  const hasList = v.items.some((i) => i.kind === 'user' || i.kind === 'agent');
  useEffect(() => {
    const el = Platform.OS === 'web' ? (list.current?.getNativeScrollRef() as unknown as HTMLElement | null) : null;
    if (!el?.addEventListener) return;
    const kinds = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    kinds.forEach((k) => el.addEventListener(k, intent, { passive: true }));
    return () => kinds.forEach((k) => el.removeEventListener(k, intent));
  }, [hasList]);
  const lastAgent = [...v.items].reverse().find((i) => i.kind === 'agent')?.key;
  // A reply that arrived while scrolled up: the jump button says so.
  const [fresh, setFresh] = useState(false);
  const seen = useRef(lastAgent);
  useEffect(() => {
    if (!away) { seen.current = lastAgent; setFresh(false); } else if (lastAgent !== seen.current) setFresh(true);
  }, [away, lastAgent]);
  // Only the daemon's notices (as after /new) still count as an empty conversation: they show above the greeting.
  const empty = !v.items.some((i) => i.kind === 'user' || i.kind === 'agent');
  if (empty) atEnd.current = true; // a new conversation follows its replies again
  const shown = rows(v.items, empty);
  const W = { width: '100%' as const, maxWidth: 760, alignSelf: 'center' as const };
  // Offline is said by the chip and the bar; Send disabled is enough here.
  const placeholder = v.linked && busy ? 'Queued after this reply' : 'Ask zephyr';
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={top + 56}>
      {empty && <Glow />}
      {/* In the flow under the bar, so it pushes the transcript down rather than covering its first line. */}
      {!v.linked && (
        <View accessibilityRole="alert" accessibilityLabel="Not connected; trying again" style={{ alignItems: 'center', paddingTop: 4, paddingBottom: 4, zIndex: 2 }}>
          <Chip tone="warn" icon="warn" label="Not connected; trying again" style={{ height: 32, paddingHorizontal: 14, alignSelf: 'center' }} />
        </View>
      )}
      {/* The bar's own fade falls on the chip: the list's first line, just under it, fades in instead of being cut. */}
      {!v.linked && !empty && <Fade edge="top" />}
      {empty ? (
        // A short screen (or large text) scrolls the greeting and suggestions instead of overlapping them.
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, ...W }} keyboardShouldPersistTaps="handled">
          {shown.length > 0 && (
            <ScrollView style={{ flexGrow: 0, maxHeight: '40%' }} contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8 }}>
              {shown.map((item) => <Bubble key={item.key} item={item} />)}
            </ScrollView>
          )}
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', gap: 16, paddingHorizontal: 28, paddingBottom: 40 }}>
            <Mark size={40} />
            {/* Two even lines when narrow, never "do?" alone. */}
            <Text accessibilityRole="header" style={[type.display, { color: c.text, textAlign: 'center' }]}>{narrow ? 'What should\nzephyr do?' : 'What should zephyr do?'}</Text>
          </View>
          <View style={{ paddingLeft: 28, paddingRight: 20, paddingBottom: 16 }}>
            {SUGGESTIONS.map(({ text, icon: name }) => (
              <Pressable
                key={text}
                accessibilityRole="button"
                accessibilityLabel={text}
                onPress={() => { setDraft(text); input.current?.focus(); }}
                style={(st) => [{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 16, opacity: st.pressed ? 0.6 : 1 }, ring(st)]}
              >
                <Icon name={name} size={icon.suggestion} color={c.text} />
                <Text style={[type.row, { fontSize: 17, color: c.text, flexShrink: 1 }]}>{text}</Text>
              </Pressable>
            ))}
          </View>
        </ScrollView>
      ) : (
        <FlatList
          ref={list}
          // No scroll anchoring (web): when a row above shrinks (the Edit row going while busy), the browser
          // scrolled up to keep its anchor still, which read as the owner leaving the end.
          style={[{ flex: 1 }, Platform.OS === 'web' && ({ overflowAnchor: 'none' } as object)]}
          data={shown}
          keyExtractor={(i) => String(i.key)}
          renderItem={({ item }) => <Bubble item={item} last={item.key === lastAgent} busy={busy} onEdit={item.key === lastUser && !busy ? edit : undefined} />}
          contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8, ...W }}
          scrollEventThrottle={100}
          onScroll={(e) => {
            const { contentOffset: o, contentSize: z, layoutMeasurement: l } = e.nativeEvent;
            if (z.height - o.y - l.height < 80) atEnd.current = true;
            else if (o.y < lastY.current - 4 && Date.now() - touched.current < 1500) atEnd.current = false;
            lastY.current = o.y;
            setAway(!atEnd.current);
          }}
          onContentSizeChange={follow}
          onLayout={follow}
          onScrollBeginDrag={intent}
          onMomentumScrollBegin={intent}
          // The dots stop while offline: the snapshot saying "busy" is stale then.
          ListFooterComponent={busy && v.linked && v.items[v.items.length - 1]?.kind !== 'agent' ? <Typing reduced={reduced} /> : null}
        />
      )}
      {!empty && <Fade edge="bottom" />}
      {!empty && away && (
        <View style={{ height: 0, zIndex: 1, alignItems: 'center' }}>
          {fresh ? (
            <Pressable accessibilityRole="button" accessibilityLabel="New reply, jump to latest" onPress={jump}
              style={(st) => [{ position: 'absolute', bottom: 16, height: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 16, paddingRight: 12, borderRadius: radius.pill, borderWidth: 1, borderColor: c.rim, borderTopColor: c.rimTop, backgroundColor: st.pressed ? c.raised : c.panel, ...elevation.float }, ring(st)]}>
              <Text style={[type.label, { fontSize: 15, color: c.text }]}>New reply</Text>
              <Icon name="chevronDown" size={18} color={c.text} />
            </Pressable>
          ) : (
            <IconButton variant="filled" name="chevronDown" label="Jump to latest" size={44} iconSize={20} onPress={jump} style={{ position: 'absolute', bottom: 16, ...elevation.float }} />
          )}
        </View>
      )}
      {mine.length > 0 && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 28, paddingBottom: 4, ...W }}>
          <Icon name="clock" size={14} color={c.muted} />
          <Text numberOfLines={1} style={[type.caption, { color: c.text, flexShrink: 1 }]}>{clean((mine.length > 1 ? mine.length + ' queued: ' : 'Queued: ') + (mine[0]?.preview ?? ''))}</Text>
        </View>
      )}
      {v.snapshot?.paused && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: c.warnSoft, borderRadius: radius.card, paddingVertical: 6, paddingLeft: 16, paddingRight: 6, marginHorizontal: 20, marginBottom: 4, ...W, width: undefined }}>
          <Icon name="pause" size={18} color={c.warn} />
          <Text style={[type.small, { color: c.warn, flex: 1 }]}>zephyr is paused; messages wait until you resume.</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Resume zephyr" onPress={() => {
            void session.send('/resume');
            // The bar goes once resumed: keep focus in the composer, not lost to the page (web; native would raise the keyboard).
            if (Platform.OS === 'web') input.current?.focus();
          }} style={(st) => [{ minHeight: 44, paddingHorizontal: 14, borderRadius: radius.pill, justifyContent: 'center', backgroundColor: st.pressed ? 'rgba(255,184,107,0.24)' : 'transparent' }, ring(st)]}>
            <Text style={[type.label, { fontSize: 15, color: c.warn }]}>Resume</Text>
          </Pressable>
        </View>
      )}
      <View style={{ paddingHorizontal: 20, paddingTop: 6, paddingBottom: 8 }}>
      <View style={[
        { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 32, minHeight: 64, paddingVertical: 10, paddingLeft: 22, paddingRight: 10, borderWidth: 1, ...W },
        // Over the glow: glass a step brighter than the glow behind it, with a lit top edge and a soft violet bloom.
        empty ? { backgroundColor: c.glass, borderColor: c.glassRim, borderTopColor: c.glassRimTop, ...elevation.bloom } : { backgroundColor: c.panel, borderColor: c.rim, borderTopColor: c.rimTop, ...elevation.float },
        // The glass's own rim is already bright: focus there is kit's 2 dp focus rim.
        focused && (empty ? glassFocus : { borderColor: 'rgba(124,196,255,0.45)', borderTopColor: 'rgba(124,196,255,0.45)' }),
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
          placeholder={placeholder}
          onKeyPress={(e: any) => {
            const n = e.nativeEvent;
            if (Platform.OS === 'web' && n.key === 'Enter' && (n.ctrlKey || n.metaKey) && !n.isComposing) { e.preventDefault?.(); void send(); }
          }}
          placeholderTextColor={empty ? c.glassInk : c.muted}
        />
        <View style={{ alignSelf: inputH > 56 ? 'flex-end' : 'center', flexDirection: 'row', gap: 8 }}>
        <IconButton name="plus" label="Attach a file" disabled={!v.linked || uploading} onPress={() => void attach()} iconSize={22} />
        {busy && (
          <Pressable accessibilityRole="button" accessibilityLabel={stopping ? 'Stopping' : 'Stop the agent'} accessibilityState={{ disabled: stopping || !v.linked }} disabled={stopping || !v.linked} onPress={() => { setStopping(true); session.stop(); }}
            style={(st) => [{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.strong, justifyContent: 'center', alignItems: 'center', opacity: stopping || !v.linked ? 0.5 : st.pressed ? 0.8 : 1 }, ring(st)]}>
            <Icon name="stop" size={14} color={c.bg} />
          </Pressable>
        )}
        {(!busy || !!draft.trim()) && (
          <IconButton variant="accent" name="send" label="Send message" disabled={!canSend} onPress={() => void send()} iconSize={22} style={empty && !canSend ? { backgroundColor: c.glassOff } : undefined} />
        )}
        </View>
      </View>
      {/* Two whole sentences, one per line when narrow, so no word is left alone on the second line. */}
      <Text style={[type.caption, { fontSize: 12, lineHeight: 16, color: empty ? c.glassInk : c.muted, textAlign: 'center', marginTop: 8, ...W }]}>
        {'zephyr can make mistakes.' + (narrow ? '\n' : ' ') + 'It asks before sending or paying.'}
      </Text>
      </View>
    </KeyboardAvoidingView>
  );
}
