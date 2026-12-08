import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, BackHandler, findNodeHandle, Keyboard, Platform, Pressable, ScrollView, Text, useWindowDimensions, View, ViewStyle } from 'react-native';
import { clean } from '../markdown';
import { session, View as V } from '../session';
import { BAR, c, font, radius, space, type } from '../theme';
import { Activity } from './Activity';
import { Approvals, waiting } from './Approvals';
import { Chat, statusText } from './Chat';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Badge, Icon, IconName, Mark } from './icons';
import { IconButton, Pill, ring } from './kit';
import { Menu } from './Menu';
import { ModelSheet } from './ModelSheet';
import { Settings } from './Settings';

type Screen = 'chat' | 'approvals' | 'activity' | 'settings';
const NAMES: Record<Screen, string> = { chat: 'Chat', approvals: 'Approvals', activity: 'Activity', settings: 'Settings' };

const round: ViewStyle = { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center' };
// The top bar's filled round buttons: panel with a lit 1 dp rim (DESIGN-UI.md "Top bar").
const fill: ViewStyle = { borderWidth: 1, borderColor: c.rim, borderTopColor: c.rimTop };
const dim = ({ pressed }: { pressed: boolean }) => ({ opacity: pressed ? 0.6 : 1 });
// A drawer entry (New chat, the tabs): 48 tall, 8 from the edges, icon at x 24, text at x 60.
const entry: ViewStyle = { minHeight: 48, marginHorizontal: 8, paddingHorizontal: 16, gap: 14, flexDirection: 'row', alignItems: 'center', borderRadius: radius.pill };
/** Today's time alone, else the weekday too; `soon` when the daemon gave none. */
const when = (unix?: number) => {
  if (!unix) return 'soon';
  const d = new Date(unix * 1000);
  const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? t : d.toLocaleDateString([], { weekday: 'short' }) + ' ' + t;
};

/** Shown beside the title on screens other than Chat while the agent works. */
function Pulse() {
  const o = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const a = Animated.loop(Animated.sequence([
      Animated.timing(o, { toValue: 0.3, duration: 700, useNativeDriver: Platform.OS !== 'web' }),
      Animated.timing(o, { toValue: 1, duration: 700, useNativeDriver: Platform.OS !== 'web' }),
    ]));
    a.start();
    return () => a.stop();
  }, [o]);
  return <Animated.View accessible accessibilityLabel="zephyr is working" style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.accent, opacity: o, flexShrink: 0 }} />;
}

export function Shell({ v }: { v: V }) {
  const [screen, setScreen] = useState<Screen>('chat');
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [menu, setMenu] = useState(false);
  const [shown, setShown] = useState(false); // mounted: stays true through the close animation
  const slide = useRef(new Animated.Value(0)).current;
  const first = useRef<View>(null);
  const [, tick] = useState(0);
  const { width } = useWindowDimensions();
  const n = waiting(v.proposals).length;
  const busy = !!v.snapshot?.run?.busy;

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
    Animated.timing(slide, { toValue: open ? 1 : 0, duration: 200, useNativeDriver: Platform.OS !== 'web' }).start(({ finished }) => {
      if (finished && !open) setShown(false);
    });
    if (open) {
      const h = setTimeout(() => {
        if (Platform.OS === 'web') return (first.current as unknown as HTMLElement | null)?.focus?.();
        const node = first.current && findNodeHandle(first.current);
        if (node) AccessibilityInfo.setAccessibilityFocus(node);
      }, 250);
      return () => clearTimeout(h);
    }
  }, [open, slide]);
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

  const go = (s: Screen) => {
    setScreen(s);
    setOpen(false);
  };
  const fresh = () => {
    void session.newChat();
    go('chat');
  };
  const full = clean(statusText(v.snapshot));
  const model = clean(String(v.snapshot?.model || ''));
  // The model is in the title; the visible line is the run state alone.
  const status = model && full.endsWith(' · ' + model) ? full.slice(0, -(model.length + 3)) : full;
  const paused = !!v.snapshot?.paused;
  const sched = v.proposals.filter((p) => p.status === 'scheduled');
  const upcoming: { key: string; name: string; at?: number }[] = [
    ...sched.map((p) => ({ key: 'p' + p.id, name: clean(p.summary || `#${p.id}`), at: p.due_at })),
    ...(v.snapshot?.jobs || []).map((j: any, i: number) => ({ key: 'j' + i, name: clean(String(j.name)), at: j.next_unix })),
  ].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).slice(0, 5);
  const entries: [Screen, IconName, string][] = [['chat', 'chat', 'Chat'], ['approvals', 'approvals', n ? `Approvals (${n})` : 'Approvals'], ['activity', 'activity', 'Activity']];
  const host = clean(v.host);
  const letter = /^\p{L}/u.test(host) ? host[0].toUpperCase() : '';

  return (
    <View style={{ flex: 1 }}>
      {/* Fade under the bar; it draws first so the bar's buttons sit above it, and never takes touches. */}
      <Svg pointerEvents="none" width="100%" height={20} style={{ position: 'absolute', top: BAR, left: 0, right: 0, zIndex: 1 }}>
        <Defs>
          <LinearGradient id="barfade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={c.bg} stopOpacity="1" />
            <Stop offset="1" stopColor={c.bg} stopOpacity="0" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="20" fill="url(#barfade)" />
      </Svg>
      <View importantForAccessibility={shown ? 'no-hide-descendants' : 'auto'} style={{ flexDirection: 'row', alignItems: 'center', minHeight: BAR, paddingHorizontal: 16, gap: 8 }}>
        <IconButton variant="filled" name="menu" label="Open menu" onPress={() => { Keyboard.dismiss(); setOpen(true); }} />
        <View style={{ flex: 1, minWidth: 0, paddingLeft: 8, justifyContent: 'center' }}>
          {screen === 'chat' ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Choose model" onPress={() => setSheet(true)} style={(p) => [{ flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', maxWidth: '100%' }, dim(p), ring(p)]}>
              <Text numberOfLines={1} style={[type.title, { color: c.strong, flexShrink: 1, minWidth: 0 }]}>
                zephyr{model ? <Text style={[font('400'), { color: c.muted }]}>{' ' + model}</Text> : null}
              </Text>
              <View style={{ flexShrink: 0 }}>
                <Icon name="chevronDown" size={16} color={c.muted} />
              </View>
            </Pressable>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text numberOfLines={1} style={[type.title, { color: c.strong, flexShrink: 1 }]}>{NAMES[screen]}</Text>
              {busy && <Pulse />}
            </View>
          )}
          {/* Minimum height, so a longer status never moves the bar; other screens have no line, so the title centres on the button. */}
          {screen === 'chat' && (
            <View style={{ minHeight: 18, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: busy ? c.accent : v.linked ? c.faint : c.warn }} />
              <Text accessibilityLabel={'status: ' + full + (paused ? ', paused' : '')} numberOfLines={1} style={[type.caption, { color: c.muted, flexShrink: 1 }]}>{status}</Text>
              {/* Announces a change of state only: the timer in the line above changes every second. */}
              <Text accessibilityLiveRegion="polite" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}>{(busy ? 'working' : 'idle') + (n ? `, ${n} waiting for approval` : '')}</Text>
              {paused ? <Text style={[type.micro, { color: c.warn, backgroundColor: c.warnSoft, borderRadius: 9, paddingVertical: 2, paddingHorizontal: 8, overflow: 'hidden' }]}>paused</Text> : null}
            </View>
          )}
        </View>
        {n > 0 && screen !== 'approvals' && (
          <Pressable accessibilityRole="button" accessibilityLabel={`Approvals, ${n} waiting`} onPress={() => setScreen('approvals')} style={(p) => [round, fill, { backgroundColor: p.pressed ? c.raised : c.panel, flexShrink: 0 }, ring(p)]}>
            <Badge n={n} />
          </Pressable>
        )}
        {screen === 'chat' && (
          <Pill style={{ flexShrink: 0 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="New chat" onPress={() => void session.newChat()} style={(p) => [{ width: 50, height: 42, justifyContent: 'center', alignItems: 'center', paddingLeft: 4 }, p.pressed && { backgroundColor: c.raised }, ring(p)]}>
              <Icon name="edit" size={22} />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="More options" onPress={() => setMenu(true)} style={(p) => [{ width: 50, height: 42, justifyContent: 'center', alignItems: 'center', paddingRight: 4 }, p.pressed && { backgroundColor: c.raised }, ring(p)]}>
              <Icon name="more" size={22} />
            </Pressable>
          </Pill>
        )}
      </View>
      {/* Android has no accessibilityViewIsModal: hide the screen behind an open drawer from TalkBack. */}
      <View style={{ flex: 1 }} importantForAccessibility={shown ? 'no-hide-descendants' : 'auto'}>
        {screen === 'chat' && <Chat v={v} />}
        {screen === 'approvals' && <Approvals v={v} />}
        {screen === 'activity' && <Activity v={v} />}
        {screen === 'settings' && <Settings v={v} />}
      </View>
      <ModelSheet open={sheet} busy={busy} current={v.snapshot?.model} onClose={() => setSheet(false)} />
      <Menu open={menu} paused={paused} onClose={() => setMenu(false)} />
      {shown && (
        <Animated.View
          accessibilityViewIsModal
          onAccessibilityEscape={() => setOpen(false)}
          style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 2, backgroundColor: c.drawer, transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [-width, 0] }) }] }}
        >
          <View style={{ height: BAR, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 24, paddingRight: space.bar }}>
            <Text accessibilityRole="header" numberOfLines={1} style={[type.title, { color: c.strong }]}>zephyr</Text>
            <IconButton variant="filled" name="close" label="Close menu" onPress={() => setOpen(false)} />
          </View>
          <Pressable
            ref={first}
            accessibilityRole="button"
            accessibilityLabel="New chat"
            onPress={fresh}
            style={(st) => [entry, { marginTop: 4, backgroundColor: st.pressed ? c.panel : c.sunken }, ring(st)]}
          >
            <Icon name="edit" size={22} color={c.text} />
            <Text style={[type.row, { color: c.text }]}>New chat</Text>
          </Pressable>
          <View accessibilityRole="tablist" style={{ marginTop: 4 }}>
            {entries.map(([id, icon, label]) => {
              const on = screen === id;
              return (
                <Pressable
                  key={id}
                  accessibilityRole="tab"
                  accessibilityLabel={label}
                  accessibilityState={{ selected: on }}
                  onPress={() => go(id)}
                  style={(st) => [entry, { backgroundColor: on ? c.accentSoft : st.pressed ? c.panel : 'transparent' }, ring(st)]}
                >
                  <Icon name={icon} size={22} color={on ? c.accent : c.text} />
                  <Text numberOfLines={1} style={[type.row, on && font('500'), { color: on ? c.accent : c.text, flex: 1 }]}>{NAMES[id]}</Text>
                  {id === 'approvals' && <Badge n={n} />}
                </Pressable>
              );
            })}
          </View>
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 8 }}>
            <Text accessibilityRole="header" style={[type.section, { color: c.muted, marginTop: 24, marginBottom: 4, paddingHorizontal: 24 }]}>Upcoming</Text>
            {upcoming.length === 0 && <Text style={[type.small, { color: c.muted, paddingHorizontal: 24, paddingVertical: 12 }]}>Nothing scheduled</Text>}
            {upcoming.map((u) => (
              <Pressable
                key={u.key}
                accessibilityRole="button"
                accessibilityLabel={u.name + ', ' + when(u.at)}
                onPress={() => go('activity')}
                style={(st) => [{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 8, paddingHorizontal: 16, borderRadius: radius.pill }, st.pressed && { backgroundColor: c.panel }, ring(st)]}
              >
                <Text numberOfLines={1} style={[type.row, { flex: 1, color: c.text }]}>{u.name}</Text>
                <Text numberOfLines={1} style={[type.caption, { color: c.muted, fontVariant: ['tabular-nums'], flexShrink: 0 }]}>{when(u.at)}</Text>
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
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={[type.row, { color: c.text }]}>{host}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: v.linked ? c.accent : c.faint }} />
                <Text style={[type.caption, { color: c.muted }]}>{v.linked ? 'connected' : 'not connected'}</Text>
              </View>
            </View>
            {/* IconButton plain, but a tab (kit's IconButton is always a button). */}
            <Pressable
              accessibilityRole="tab"
              accessibilityLabel="Settings"
              accessibilityState={{ selected: screen === 'settings' }}
              onPress={() => go('settings')}
              style={(st) => [round, (st.pressed || screen === 'settings') && { backgroundColor: screen === 'settings' ? c.accentSoft : 'rgba(255,255,255,0.08)' }, ring(st)]}
            >
              <Icon name="settings" size={22} color={screen === 'settings' ? c.accent : c.text} />
            </Pressable>
          </View>
        </Animated.View>
      )}
    </View>
  );
}
