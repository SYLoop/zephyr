import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, BackHandler, findNodeHandle, Keyboard, Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { clean } from '../markdown';
import { session, View as V } from '../session';
import { BAR, c, font, radius, type } from '../theme';
import { Activity } from './Activity';
import { Approvals, waiting } from './Approvals';
import { Chat, statusText } from './Chat';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Badge, Icon, IconName, Mark } from './icons';
import { IconButton, Pill } from './kit';
import { Menu } from './Menu';
import { ModelSheet } from './ModelSheet';
import { Settings } from './Settings';

type Screen = 'chat' | 'approvals' | 'activity' | 'settings';
const NAMES: Record<Screen, string> = { chat: 'Chat', approvals: 'Approvals', activity: 'Activity', settings: 'Settings' };

const round = { width: 44, height: 44, borderRadius: 22, justifyContent: 'center' as const, alignItems: 'center' as const };
// The top bar's filled round buttons: panel with a lit 1 dp rim (DESIGN-UI.md "Top bar").
const fill = { backgroundColor: c.panel, borderWidth: 1, borderColor: c.rim, borderTopColor: c.rimTop };
const dim = ({ pressed }: { pressed: boolean }) => ({ opacity: pressed ? 0.6 : 1 });
const when = (unix: number) => new Date(unix * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });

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
  ].slice(0, 5);
  const entries: [Screen, IconName, string][] = [['chat', 'chat', 'Chat'], ['approvals', 'approvals', n ? `Approvals (${n})` : 'Approvals'], ['activity', 'activity', 'Activity']];
  const host = clean(v.host);
  const letter = /^\p{L}/u.test(host) ? host[0].toUpperCase() : '';
  const tint = 'rgba(124,196,255,0.12)';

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
        <View style={{ flex: 1, minWidth: 0, paddingLeft: 8 }}>
          {screen === 'chat' ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Choose model" onPress={() => setSheet(true)} style={(p) => [{ flexDirection: 'row', alignItems: 'center', gap: 4 }, dim(p)]}>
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
              <>
                <Text accessibilityLabel={'status: ' + full + (paused ? ', paused' : '')} numberOfLines={1} style={[type.caption, { color: c.muted, flexShrink: 1 }]}>{status}</Text>
                {/* Announces a change of state only: the timer in the line above changes every second. */}
                <Text accessibilityLiveRegion="polite" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}>{(v.snapshot?.run?.busy ? 'working' : 'idle') + (n ? `, ${n} waiting for approval` : '')}</Text>
                {paused ? <Text style={[type.micro, { color: c.warn, backgroundColor: c.warnSoft, borderRadius: 9, paddingVertical: 2, paddingHorizontal: 8, overflow: 'hidden' }]}>paused</Text> : null}
              </>
          </View>
          )}
        </View>
        {n > 0 && screen !== 'approvals' && (
          <Pressable accessibilityRole="button" accessibilityLabel={`Approvals, ${n} waiting`} onPress={() => setScreen('approvals')} style={(p) => [round, fill, dim(p), { flexShrink: 0 }]}>
            <Badge n={n} />
          </Pressable>
        )}
        {screen === 'chat' && (
          <Pill style={{ flexShrink: 0 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="New chat" onPress={() => void session.newChat()} style={({ pressed }) => [{ width: 50, height: 42, justifyContent: 'center', alignItems: 'center', paddingLeft: 4 }, pressed && { backgroundColor: c.raised }]}>
              <Icon name="edit" size={22} />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="More options" onPress={() => setMenu(true)} style={({ pressed }) => [{ width: 50, height: 42, justifyContent: 'center', alignItems: 'center', paddingRight: 4 }, pressed && { backgroundColor: c.raised }]}>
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
          style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: c.drawer, paddingHorizontal: 8, transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [-width, 0] }) }] }}
        >
          <View style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 16 }}>
            <Text style={[type.title, { color: c.text }]}>zephyr</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close menu" onPress={() => setOpen(false)} style={(p) => [round, fill, dim(p)]}>
              <Icon name="close" />
            </Pressable>
          </View>
          <Pressable
            ref={first}
            accessibilityRole="button"
            accessibilityLabel="New chat"
            onPress={fresh}
            style={(p) => [{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: c.panel }, dim(p)]}
          >
            <Icon name="edit" size={22} />
            <Text style={[type.row, { color: c.text }]}>New chat</Text>
          </Pressable>
          <View accessibilityRole="tablist" style={{ marginTop: 8 }}>
            {entries.map(([id, icon, label]) => (
              <Pressable
                key={id}
                accessibilityRole="tab"
                accessibilityLabel={label}
                accessibilityState={{ selected: screen === id }}
                onPress={() => go(id)}
                style={(p) => [{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: screen === id ? tint : 'transparent' }, dim(p)]}
              >
                <Icon name={icon} size={22} color={screen === id ? c.accent : c.text} />
                <Text style={[type.row, screen === id && font('500'), { color: screen === id ? c.accent : c.text, flex: 1 }]}>{id === 'approvals' && n ? `Approvals (${n})` : NAMES[id]}</Text>
                {id === 'approvals' && <Badge n={n} />}
              </Pressable>
            ))}
          </View>
          <Text style={[type.small, { color: c.muted, marginTop: 24, marginBottom: 8, paddingHorizontal: 24 }]}>Upcoming</Text>
          <View style={{ flex: 1 }}>
            {upcoming.length === 0 && <Text style={[type.small, { color: c.muted, paddingHorizontal: 24 }]}>Nothing scheduled</Text>}
            {upcoming.map((u) => (
              <Pressable key={u.key} accessibilityRole="button" accessibilityLabel={u.name + (u.at ? ', ' + when(u.at) : '')} onPress={() => go('activity')} style={(p) => [{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, marginHorizontal: 8 }, dim(p)]}>
                <Icon name="clock" size={22} color={c.muted} />
                <Text numberOfLines={1} style={[type.row, { flex: 1, color: c.text }]}>{u.name}</Text>
                {!!u.at && <Text style={[type.caption, { color: c.muted }]}>{when(u.at)}</Text>}
              </Pressable>
            ))}
          </View>
          <View style={{ minHeight: 72, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16 }}>
            <View importantForAccessibility="no-hide-descendants" style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.raised, borderWidth: 2, borderColor: c.accent, justifyContent: 'center', alignItems: 'center' }}>
              {letter ? <Text style={[type.label, { color: c.text }]}>{letter}</Text> : <Mark size={22} />}
            </View>
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={[type.row, { color: c.text }]}>{host}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: v.linked ? c.accent : c.muted }} />
                <Text style={[type.caption, { color: c.muted }]}>{v.linked ? 'connected' : 'not connected'}</Text>
              </View>
            </View>
            <Pressable accessibilityRole="tab" accessibilityLabel="Settings" accessibilityState={{ selected: screen === 'settings' }} onPress={() => go('settings')} style={(p) => [round, dim(p), screen === 'settings' && { backgroundColor: tint }]}>
              <Icon name="settings" color={screen === 'settings' ? c.accent : c.text} />
            </Pressable>
          </View>
        </Animated.View>
      )}
    </View>
  );
}
