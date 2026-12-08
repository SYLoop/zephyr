import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, BackHandler, findNodeHandle, Keyboard, Platform, Pressable, ScrollView, Text, useWindowDimensions, View, ViewStyle } from 'react-native';
import { clean } from '../markdown';
import { session, View as V } from '../session';
import { BAR, c, font, icon, motion, radius, space, type } from '../theme';
import { when } from '../time';
import { Activity } from './Activity';
import { Approvals, waiting } from './Approvals';
import { Chat, shortModel, statusText } from './Chat';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Badge, Icon, IconName, Mark } from './icons';
import { IconButton, Pill, ring } from './kit';
import { Menu, useModal } from './Menu';
import { ModelSheet } from './ModelSheet';
import { useReducedMotion } from './motion';
import { Settings } from './Settings';

type Screen = 'chat' | 'approvals' | 'activity' | 'settings';
const NAMES: Record<Screen, string> = { chat: 'Chat', approvals: 'Approvals', activity: 'Activity', settings: 'Settings' };

const dim = ({ pressed }: { pressed: boolean }) => ({ opacity: pressed ? 0.6 : 1 });
// A drawer entry (New chat, the tabs): 44 tall, 8 from the edges, icon at x 24, text at x 60.
const entry: ViewStyle = { minHeight: 44, marginHorizontal: 8, paddingHorizontal: 16, gap: 14, flexDirection: 'row', alignItems: 'center', borderRadius: radius.pill };
// Kept in the tree for tests and screen readers, drawn nowhere.
const unseen: ViewStyle = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 };
const FADE = 28;

/** Shown beside the title on screens other than Chat while the agent works. */
function Pulse() {
  const o = useRef(new Animated.Value(1)).current;
  const still = useReducedMotion();
  useEffect(() => {
    if (still) return void o.setValue(1); // reduced motion: a steady dot
    const a = Animated.loop(Animated.sequence([
      Animated.timing(o, { toValue: 0.3, duration: 700, useNativeDriver: Platform.OS !== 'web' }),
      Animated.timing(o, { toValue: 1, duration: 700, useNativeDriver: Platform.OS !== 'web' }),
    ]));
    a.start();
    return () => a.stop();
  }, [o, still]);
  // An image with a name, so screen readers say it (a bare labelled div is skipped on the web).
  return <Animated.View accessible role="img" accessibilityLabel="zephyr is working" style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.accent, opacity: o, flexShrink: 0 }} />;
}

/** Moves screen-reader (native) or keyboard (web) focus to a title or button. */
function focusOn(target: unknown) {
  if (!target) return;
  if (Platform.OS === 'web') {
    const el = target as HTMLElement;
    if (!el.hasAttribute?.('tabindex')) {
      // A heading takes focus without becoming a Tab stop, and without a ring: it is not a control.
      el.setAttribute('tabindex', '-1');
      el.style.outline = 'none';
    }
    el.focus?.({ preventScroll: true });
    return;
  }
  const node = findNodeHandle(target as View);
  if (node) AccessibilityInfo.setAccessibilityFocus(node);
}

export function Shell({ v }: { v: V }) {
  const [screen, setScreen] = useState<Screen>('chat');
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [menu, setMenu] = useState(false);
  const [shown, setShown] = useState(false); // mounted: stays true through the close animation
  const slide = useRef(new Animated.Value(0)).current;
  const still = useReducedMotion();
  const first = useRef<View>(null);
  const drawer = useRef<View>(null);
  const head = useRef<View>(null);
  const moved = useRef(false); // a screen to announce: set on each change, the first mount included (after enrolment)
  const [, tick] = useState(0);
  // Measured, in layout units, so 150% text (web zoom) or a large font scale (native) narrows the bar too.
  const [barW, setBarW] = useState(0);
  const [titleW, setTitleW] = useState(0);
  const [fullW, setFullW] = useState(0);
  const [modelW, setModelW] = useState(0);
  const { width, fontScale } = useWindowDimensions();
  const n = waiting(v.proposals).length;
  const linked = v.linked;
  // The snapshot is stale while offline: no working state, no ticking timer.
  const busy = !!v.snapshot?.run?.busy && linked;

  useEffect(() => {
    if (v.held === null) return;
    setScreen('approvals');
    setOpen(false);
  }, [v.held]);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => tick((k) => k + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);
  useEffect(() => {
    if (open) setShown(true);
    Animated.timing(slide, { toValue: open ? 1 : 0, duration: still ? motion.fast : motion.base, useNativeDriver: Platform.OS !== 'web' }).start(({ finished }) => {
      if (finished && !open) setShown(false);
    });
    if (open && Platform.OS !== 'web') {
      const h = setTimeout(() => focusOn(first.current), 250);
      return () => clearTimeout(h);
    }
  }, [open, slide, still]);
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => (setOpen(false), true));
    // Escape closes it in the browser build, as back does on Android.
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    if (Platform.OS === 'web') window.addEventListener('keydown', esc);
    return () => {
      sub.remove();
      if (Platform.OS === 'web') window.removeEventListener('keydown', esc);
    };
  }, [open]);
  // Android back on Approvals, Activity or Settings goes to Chat, the start screen, rather than leaving the app.
  useEffect(() => {
    if (open || screen === 'chat') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => (setScreen('chat'), true));
    return () => sub.remove();
  }, [open, screen]);
  // Web: the drawer is modal (focus starts on New chat, stays inside, returns to Open menu).
  useModal(drawer, shown, first);
  // A new screen: focus its title, once the drawer (and its focus return) is gone.
  useEffect(() => {
    moved.current = true;
  }, [screen]);
  useEffect(() => {
    if (!moved.current || shown) return;
    moved.current = false;
    focusOn(head.current);
  }, [screen, shown]);

  const go = (s: Screen) => {
    setScreen(s);
    setOpen(false);
  };
  const fresh = () => {
    void session.newChat();
    go('chat');
  };
  // `anthropic/claude-sonnet-4-5-20250929` shows as `claude-sonnet-4-5`: the bar has no room for the rest.
  const model = shortModel(clean(String(v.snapshot?.model || '')));
  const snap = v.snapshot;
  const full = linked ? clean(statusText(snap)) : 'not connected';
  // Under 400 (layout units, so 150% text counts) the current tool stays out of the visible line.
  const narrow = barW > 0 && barW < 400;
  const seen = linked ? clean(statusText(narrow && snap?.run ? { ...snap, run: { ...snap.run, current_tool: undefined } } : snap)) : full;
  // The model is in the title; the visible line is the run state alone.
  const status = model && seen.endsWith(' · ' + model) ? seen.slice(0, -(model.length + 3)) : seen;
  const paused = !!v.snapshot?.paused;
  const spoken = 'status: ' + full + (paused ? ', paused' : '');
  // Idle and connected says nothing worth a line (the paused bar sits over the composer).
  const quiet = linked && !busy;

  // Changes of state for the screen reader, said once and then cleared, so the line is never read twice.
  const said = (!linked ? 'not connected' : busy ? 'working' : 'idle') + (paused ? ', paused' : '') + (n ? `, ${n} waiting for approval` : '');
  const [news, setNews] = useState('');
  const last = useRef(said);
  useEffect(() => {
    if (said === last.current) return;
    last.current = said;
    setNews(said);
    const t = setTimeout(() => setNews(''), 4000);
    return () => clearTimeout(t);
  }, [said]);

  // The bar narrows: tight insets under 360; New chat moves into More options under 300, or under 360
  // when the approvals count takes its room. On a title too narrow for both, `zephyr` gives way to the model.
  const eff = barW / Math.max(1, fontScale);
  const tight = eff > 0 && eff < 360;
  const lean = screen === 'chat' && eff > 0 && (eff < 300 || (tight && n > 0));
  // Under 260 (a small phone at large text) the count rides on the menu button instead.
  const ultra = eff > 0 && eff < 260;
  const pad = tight ? 4 : 8;
  // `zephyr` stays down to 360, or 400 when the approvals count shares the bar (the model then clips); below that only when all of it fits.
  const room = titleW - pad - 18; // 18: the chevron and its gap
  const brand = !model || !fullW || !titleW || fullW <= room || eff >= (n ? 400 : 360);
  const shownTitle = brand ? ('zephyr ' + model).trim() : model;
  // A clipped title ends in a fade rather than an ellipsis, so the chevron sits right at its edge.
  const clipped = titleW > 0 && (brand ? fullW : modelW) > room;
  const cramped = titleW > 0 && titleW < 90;

  const sched = v.proposals.filter((p) => p.status === 'scheduled');
  const upcoming: { key: string; name: string; at?: number }[] = [
    ...sched.map((p) => ({ key: 'p' + p.id, name: clean(p.summary || `#${p.id}`), at: p.due_at })),
    ...(v.snapshot?.jobs || []).map((j: any, i: number) => ({ key: 'j' + i, name: clean(String(j.name)), at: j.next_unix })),
  ].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).slice(0, 5);
  const at = (unix?: number) => when(unix && unix * 1000);
  const entries: [Screen, IconName, string][] = [['chat', 'chat', 'Chat'], ['approvals', 'approvals', n ? `Approvals (${n})` : 'Approvals'], ['activity', 'activity', 'Activity']];
  const host = clean(v.host);
  // The footer's title: a name's first label (`zephyr` of `zephyr.tail1234.ts.net`), an address whole.
  const ip = /^[\d.:[\]]+$/.test(host) || host.includes('[');
  const label = ip ? host : host.split(/[.:]/)[0];
  const letter = /^\p{L}/u.test(host) ? host[0].toUpperCase() : '';
  const half = { width: 44, height: 44, justifyContent: 'center', alignItems: 'center' } as const;

  return (
    <View style={{ flex: 1 }}>
      {/* Fade under the bar; it draws first so the bar's buttons sit above it, and never takes touches. */}
      <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ position: 'absolute', top: BAR, left: 0, right: 0, height: FADE, zIndex: 1 }}>
        <Svg width="100%" height={FADE}>
          <Defs>
            <LinearGradient id="barfade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={c.bg} stopOpacity="1" />
              <Stop offset="0.35" stopColor={c.bg} stopOpacity="0.75" />
              <Stop offset="1" stopColor={c.bg} stopOpacity="0" />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height={FADE} fill="url(#barfade)" />
        </Svg>
      </View>
      <View
        importantForAccessibility={shown ? 'no-hide-descendants' : 'auto'}
        onLayout={(e) => setBarW(e.nativeEvent.layout.width)}
        style={{ flexDirection: 'row', alignItems: 'center', minHeight: BAR, paddingHorizontal: tight ? 12 : space.bar, gap: 8 }}
      >
        <View style={{ flexShrink: 0 }}>
          <IconButton variant="filled" name="menu" label={ultra && n ? `Open menu, ${n} ${n === 1 ? 'approval' : 'approvals'} waiting` : 'Open menu'} onPress={() => { Keyboard.dismiss(); setOpen(true); }} />
          {ultra && n > 0 && <View pointerEvents="none" style={{ position: 'absolute', top: -2, right: -4 }}><Badge n={n} /></View>}
        </View>
        <View onLayout={(e) => setTitleW(e.nativeEvent.layout.width)} style={{ flex: 1, minWidth: 0, paddingLeft: pad, justifyContent: 'center' }}>
          {screen === 'chat' ? (
            <>
              {/* The screen's heading for readers (the bar shows the model instead); it takes focus on arrival, without a ring. */}
              <Text ref={head} accessibilityRole="header" style={unseen}>Chat</Text>
              {/* The whole title's width, unclipped, to decide whether `zephyr` fits beside the model. */}
              <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}>
                <View style={{ width: 9999, flexDirection: 'row' }}>
                  <Text onLayout={(e) => setFullW(e.nativeEvent.layout.width)} style={type.title}>
                    zephyr{model ? <Text style={font('400')}>{' ' + model}</Text> : null}
                  </Text>
                </View>
                <View style={{ width: 9999, flexDirection: 'row' }}>
                  <Text onLayout={(e) => setModelW(e.nativeEvent.layout.width)} style={[type.title, font('400')]}>{model}</Text>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={shownTitle + ', choose model'}
                onPress={() => setSheet(true)}
                // 44 tall to the touch (hitSlop does nothing on the web), laid out as the 24 of its line.
                style={(p) => [{ flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: 'flex-start', maxWidth: '100%', minWidth: 44, minHeight: 44, marginVertical: -10, borderRadius: 8 }, dim(p), ring(p)]}
              >
                <View style={{ flexShrink: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} ellipsizeMode={clipped ? 'clip' : 'tail'} style={[type.title, { color: c.strong }, clipped && ({ textOverflow: 'clip' } as object)]}>
                    {brand ? 'zephyr' : model}
                    {brand && model ? <Text style={[font('400'), { color: c.muted }]}>{' ' + model}</Text> : null}
                  </Text>
                  {clipped && (
                    <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, right: 0, width: 24 }}>
                      <Svg width="100%" height="100%">
                        <Defs>
                          <LinearGradient id="titlefade" x1="0" y1="0" x2="1" y2="0">
                            <Stop offset="0" stopColor={c.bg} stopOpacity="0" />
                            <Stop offset="1" stopColor={c.bg} stopOpacity="1" />
                          </LinearGradient>
                        </Defs>
                        <Rect x="0" y="0" width="100%" height="100%" fill="url(#titlefade)" />
                      </Svg>
                    </View>
                  )}
                </View>
                <View style={{ flexShrink: 0 }}>
                  <Icon name="chevronDown" size={16} color={c.muted} />
                </View>
              </Pressable>
              {/* The run state, when there is one to tell; idle stays in the tree (`status: …`) but is not drawn. */}
              {/* Drawn for the eye only; readers get the whole sentence below and the changes in the live region. */}
              <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={[{ minHeight: 18, flexDirection: 'row', alignItems: 'center', gap: 6 }, (quiet || cramped) && { position: 'absolute', left: pad, right: 0, bottom: 0, opacity: 0 }]}>
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: busy ? c.accent : linked ? c.faint : c.warn, flexShrink: 0 }} />
                <Text numberOfLines={1} style={[type.caption, { color: c.muted, flexShrink: 1 }]}>{status}</Text>
              </View>
              {/* The sentence as text (read in order) and as its name (native, and the UI test's `status: …`). */}
              <Text accessibilityLabel={spoken} style={unseen}>{spoken}</Text>
              <Text accessibilityLiveRegion="polite" style={unseen}>{news}</Text>
            </>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text ref={head} accessibilityRole="header" numberOfLines={1} style={[type.title, { color: c.strong, flexShrink: 1 }]}>{NAMES[screen]}</Text>
              {busy && <Pulse />}
            </View>
          )}
        </View>
        {n > 0 && screen !== 'approvals' && !ultra && (
          // A compact count, so it never takes the title's room: a 44 square target laid out as its 28 pill (it reaches into the gaps).
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Approvals, ${n} waiting`}
            onPress={() => setScreen('approvals')}
            style={(p) => [{ height: 44, minWidth: 44, paddingHorizontal: 8, marginHorizontal: -8, justifyContent: 'center', alignItems: 'center', borderRadius: 22, flexShrink: 0 }, dim(p), ring(p)]}
          >
            <View style={{ minWidth: 28, height: 28, borderRadius: 14, paddingLeft: tight ? 8 : 6, paddingRight: 8, gap: 2, flexDirection: 'row', backgroundColor: c.warnSoft, justifyContent: 'center', alignItems: 'center' }}>
              {/* The shield says what the number counts; a tight bar keeps its room for the title. */}
              {!tight && <Icon name="shield" size={12} color={c.warn} />}
              <Text style={[type.label, font('600'), { color: c.warn, fontVariant: ['tabular-nums'] }]}>{n > 99 ? '99+' : n}</Text>
            </View>
          </Pressable>
        )}
        {screen === 'chat' && !lean && (
          <Pill style={{ flexShrink: 0 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="New chat" onPress={() => void session.newChat()} style={(p) => [half, { paddingLeft: 2, borderTopLeftRadius: 22, borderBottomLeftRadius: 22 }, p.pressed && { backgroundColor: c.raised }, ring(p, true)]}>
              <Icon name="edit" size={icon.bar} />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="More options" onPress={() => setMenu(true)} style={(p) => [half, { paddingRight: 2, borderTopRightRadius: 22, borderBottomRightRadius: 22 }, p.pressed && { backgroundColor: c.raised }, ring(p, true)]}>
              <Icon name="more" size={icon.bar} />
            </Pressable>
          </Pill>
        )}
        {screen === 'chat' && lean && <IconButton variant="filled" name="more" label="More options" onPress={() => setMenu(true)} style={{ flexShrink: 0 }} />}
      </View>
      {/* Android has no accessibilityViewIsModal: hide the screen behind an open drawer from TalkBack. */}
      <View style={{ flex: 1 }} importantForAccessibility={shown ? 'no-hide-descendants' : 'auto'}>
        {screen === 'chat' && <Chat v={v} />}
        {screen === 'approvals' && <Approvals v={v} />}
        {screen === 'activity' && <Activity v={v} />}
        {screen === 'settings' && <Settings v={v} onModel={() => setSheet(true)} />}
      </View>
      <ModelSheet open={sheet} busy={busy} current={v.snapshot?.model} onClose={() => setSheet(false)} />
      <Menu open={menu} paused={paused} onClose={() => setMenu(false)} fresh={lean ? () => void session.newChat() : undefined} />
      {shown && (
        <Animated.View
          ref={drawer}
          role="dialog"
          aria-modal
          aria-label="Menu"
          accessibilityViewIsModal
          onAccessibilityEscape={() => setOpen(false)}
          // Reduced motion: a short fade in place of the slide.
          style={[{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 2, backgroundColor: c.drawer }, still ? { opacity: slide } : { transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [-width, 0] }) }] }]}
        >
          <View style={{ height: BAR, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 24, paddingRight: space.bar }}>
            <Text accessibilityRole="header" numberOfLines={1} style={[type.title, { color: c.strong }]}>zephyr</Text>
            <IconButton variant="filled" name="close" label="Close menu" onPress={() => setOpen(false)} />
          </View>
          {/* The one filled pill; the selected screen gets a softer wash of the same shape. */}
          <Pressable
            ref={first}
            accessibilityRole="button"
            accessibilityLabel="New chat"
            onPress={fresh}
            style={(st) => [entry, { marginTop: 4, marginBottom: 4, backgroundColor: st.pressed ? c.raised : c.panel }, ring(st)]}
          >
            <Icon name="edit" size={icon.row} color={c.text} />
            <Text style={[type.row, { color: c.text }]}>New chat</Text>
          </Pressable>
          <View accessibilityRole="tablist">
            {entries.map(([id, ic, label]) => {
              const on = screen === id;
              return (
                <Pressable
                  key={id}
                  accessibilityRole="tab"
                  accessibilityLabel={label}
                  accessibilityState={{ selected: on }}
                  aria-selected={on}
                  onPress={() => go(id)}
                  style={(st) => [entry, on && { backgroundColor: c.selected }, st.pressed && { backgroundColor: c.panel }, ring(st)]}
                >
                  <Icon name={ic} size={icon.row} color={on ? c.accent : c.text} />
                  <Text numberOfLines={1} style={[type.row, on && font('500'), { color: on ? c.strong : c.text, flex: 1 }]}>{NAMES[id]}</Text>
                  {id === 'approvals' && <Badge n={n} />}
                </Pressable>
              );
            })}
          </View>
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 8 }}>
            <Text accessibilityRole="header" aria-level={2} style={[type.section, { color: c.muted, marginTop: 24, marginBottom: 4, paddingHorizontal: 24 }]}>Upcoming</Text>
            {upcoming.length === 0 && <Text style={[type.small, { color: c.muted, paddingHorizontal: 24, paddingVertical: 12 }]}>Nothing scheduled</Text>}
            {upcoming.map((u) => (
              <Pressable
                key={u.key}
                accessibilityRole="button"
                accessibilityLabel={u.name + ', ' + at(u.at)}
                onPress={() => go('activity')}
                style={(st) => [{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 8, paddingHorizontal: 16, borderRadius: radius.pill }, st.pressed && { backgroundColor: c.panel }, ring(st)]}
              >
                <Text numberOfLines={1} style={[type.row, { flex: 1, color: c.text }]}>{u.name}</Text>
                <Text numberOfLines={1} style={[type.caption, { color: c.muted, fontVariant: ['tabular-nums'], flexShrink: 0 }]}>{at(u.at)}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <View style={{ height: 72, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 16, paddingRight: 12 }}>
            {/* The ring sits apart from the disc, as on an account avatar. */}
            <View importantForAccessibility="no-hide-descendants" style={{ width: 36, height: 36, borderRadius: 18, borderWidth: 2, borderColor: c.accent, padding: 2 }}>
              <View style={{ flex: 1, borderRadius: 14, backgroundColor: c.raised, justifyContent: 'center', alignItems: 'center' }}>
                {letter ? <Text style={[type.label, { color: c.strong }]}>{letter}</Text> : <Mark size={20} />}
              </View>
            </View>
            {/* A name: its first label, then the whole host under it. An address: itself, then the state. */}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={[type.row, { color: c.text }]}>{label}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: linked ? c.accent : c.warn, flexShrink: 0 }} />
                {/* The dot says connected to the eye; readers get the word. */}
                {!ip && linked && <Text style={unseen}>Connected, </Text>}
                {!ip && linked && <Text numberOfLines={1} style={[type.caption, { color: c.muted, flexShrink: 1 }]}>{host}</Text>}
                {(ip || !linked) && <Text numberOfLines={1} style={[type.caption, { color: c.muted, flexShrink: 1 }]}>{linked ? 'Connected' : 'Not connected'}</Text>}
              </View>
            </View>
            {/* A screen switch like the tabs above, so it says where you are; a button, as it sits outside their tablist. */}
            <IconButton name="settings" label="Settings" selected={screen === 'settings'} current={screen === 'settings'} onPress={() => go('settings')} />
          </View>
        </Animated.View>
      )}
    </View>
  );
}
