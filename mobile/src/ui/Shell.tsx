import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, BackHandler, findNodeHandle, Keyboard, Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { clean } from '../markdown';
import { session, View as V } from '../session';
import { c, radius, TARGET } from '../theme';
import { Activity } from './Activity';
import { Approvals, waiting } from './Approvals';
import { Chat, statusText } from './Chat';
import { Badge, MenuIcon, Mark, PlusIcon } from './icons';
import { Settings } from './Settings';

type Screen = 'chat' | 'approvals' | 'activity' | 'settings';
const NAMES: Record<Screen, string> = { chat: 'Chat', approvals: 'Approvals', activity: 'Activity', settings: 'Settings' };

const round = { width: TARGET, height: TARGET, borderRadius: TARGET / 2, justifyContent: 'center' as const, alignItems: 'center' as const };

export function Shell({ v }: { v: V }) {
  const [screen, setScreen] = useState<Screen>('chat');
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false); // mounted: stays true through the close animation
  const slide = useRef(new Animated.Value(0)).current;
  const first = useRef<View>(null);
  const [, tick] = useState(0);
  const { width } = useWindowDimensions();
  const dw = Math.min(width * 0.85, 320);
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
  const status = clean(statusText(v.snapshot));
  const entries: [Screen, string][] = [['chat', 'Chat'], ['approvals', n ? `Approvals (${n})` : 'Approvals'], ['activity', 'Activity'], ['settings', 'Settings']];

  return (
    <View style={{ flex: 1 }}>
      <View importantForAccessibility={shown ? 'no-hide-descendants' : 'auto'} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: 4, gap: 4 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Open menu" onPress={() => { Keyboard.dismiss(); setOpen(true); }} style={round}>
          <MenuIcon />
        </Pressable>
        <View style={{ flex: 1, paddingHorizontal: 4 }}>
          <Text numberOfLines={1} style={{ color: c.text, fontSize: 18, fontWeight: '600' }}>{screen === 'chat' ? 'zephyr' : NAMES[screen]}</Text>
          {screen === 'chat' && (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Text accessibilityLabel={'status: ' + status} numberOfLines={1} style={{ color: c.muted, fontSize: 13, flexShrink: 1 }}>{status}</Text>
              {/* Announces a change of state only: the timer in the line above changes every second. */}
              <Text accessibilityLiveRegion="polite" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}>{(v.snapshot?.run?.busy ? 'working' : 'idle') + (n ? `, ${n} waiting for approval` : '')}</Text>
              {v.snapshot?.paused ? <Text style={{ color: c.muted, fontSize: 13 }}>paused</Text> : null}
            </View>
          )}
        </View>
        {n > 0 && screen !== 'approvals' && (
          <Pressable accessibilityRole="button" accessibilityLabel={`Approvals, ${n} waiting`} onPress={() => setScreen('approvals')} style={round}>
            <Badge n={n} />
          </Pressable>
        )}
        {screen === 'chat' && (
          <Pressable accessibilityRole="button" accessibilityLabel="New chat" onPress={() => void session.newChat()} style={round}>
            <PlusIcon />
          </Pressable>
        )}
      </View>
      {/* Android has no accessibilityViewIsModal: hide the screen behind an open drawer from TalkBack. */}
      <View style={{ flex: 1 }} importantForAccessibility={shown ? 'no-hide-descendants' : 'auto'}>
        {screen === 'chat' && <Chat v={v} />}
        {screen === 'approvals' && <Approvals v={v} />}
        {screen === 'activity' && <Activity v={v} />}
        {screen === 'settings' && <Settings v={v} />}
      </View>
      {shown && (
        <View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, flexDirection: 'row' }}>
          <Animated.View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, opacity: slide }}>
            <Pressable accessibilityRole="button" accessibilityLabel="Close menu" onPress={() => setOpen(false)} style={{ flex: 1, backgroundColor: c.scrim }} />
          </Animated.View>
          <Animated.View
            accessibilityViewIsModal
            onAccessibilityEscape={() => setOpen(false)}
            style={{ width: dw, backgroundColor: c.drawer, borderRightWidth: 1, borderRightColor: c.line, padding: 12, transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [-dw, 0] }) }] }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingHorizontal: 4 }}>
              <Mark size={36} />
              <Text style={{ color: c.text, fontSize: 20, fontWeight: '600' }}>zephyr</Text>
            </View>
            <Pressable
              ref={first}
              accessibilityRole="button"
              accessibilityLabel="New chat"
              onPress={fresh}
              style={{ minHeight: TARGET, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, marginVertical: 8, borderRadius: radius.pill, backgroundColor: c.panel }}
            >
              <PlusIcon />
              <Text style={{ color: c.text, fontSize: 16 }}>New chat</Text>
            </Pressable>
            <View accessibilityRole="tablist" style={{ gap: 4 }}>
              {entries.map(([id, label]) => (
                <Pressable
                  key={id}
                  accessibilityRole="tab"
                  accessibilityLabel={label}
                  accessibilityState={{ selected: screen === id }}
                  onPress={() => go(id)}
                  style={{ minHeight: TARGET, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: screen === id ? c.raised : 'transparent' }}
                >
                  <Text style={{ color: screen === id ? c.text : c.muted, fontSize: 16, flex: 1 }}>{NAMES[id]}{id === 'approvals' && n ? ` (${n})` : ''}</Text>
                  {id === 'approvals' && <Badge n={n} />}
                </Pressable>
              ))}
            </View>
            <View style={{ flex: 1 }} />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: 8 }}>
              <View importantForAccessibility="no-hide-descendants" style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: v.linked ? c.accent : c.muted }} />
              <Text numberOfLines={1} style={{ color: c.muted, fontSize: 13, flexShrink: 1 }}>{v.host} · {v.linked ? 'connected' : 'not connected'}</Text>
            </View>
          </Animated.View>
        </View>
      )}
    </View>
  );
}
