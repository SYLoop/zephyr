import React, { useEffect, useRef } from 'react';
import { Alert, Animated, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { session } from '../session';
import { BAR, c, elevation, motion, type } from '../theme';
import { ring } from './focus';
import { Icon, IconName } from './icons';
import { useReducedMotion } from './motion';

/** Escape closes it in the browser build, as back does on Android (Modal's onRequestClose). */
export function useEscape(on: boolean, close: () => void) {
  useEffect(() => {
    if (!on || Platform.OS !== 'web') return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [on, close]);
}

// Web modality (DESIGN-UI.md "Overlays"): what is behind an open layer is inert, focus starts inside,
// Tab cycles inside, and focus goes back to the opener on close. Native: Modal and accessibilityViewIsModal.
const FOCUSABLE = 'button, input, textarea, select, a[href], [tabindex]:not([tabindex="-1"])';
const focusables = (el: HTMLElement) =>
  Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((e) => !e.closest('[inert]') && e.getClientRects().length > 0);

/** Makes every sibling of `el` and of its ancestors inert; returns the undo. */
function isolate(el: HTMLElement): () => void {
  const done: [HTMLElement, boolean][] = [];
  for (let n: HTMLElement = el; n.parentElement && n !== document.body; n = n.parentElement) {
    for (const s of Array.from(n.parentElement.children)) {
      if (s === n || !(s instanceof HTMLElement) || s.inert || s.tagName === 'SCRIPT' || s.tagName === 'STYLE') continue;
      const hid = s.getAttribute('aria-hidden') === 'true';
      s.inert = true;
      if (!hid) s.setAttribute('aria-hidden', 'true');
      done.push([s, hid]);
    }
  }
  return () => done.forEach(([s, hid]) => { s.inert = false; if (!hid) s.removeAttribute('aria-hidden'); });
}

/**
 * Modal behaviour for a web overlay whose node is `box` while `on`. Focus goes to `initial`, else the
 * checked radio or first menu item (waiting up to 1 s for rows that load), else the first control.
 */
export function useModal(box: React.RefObject<View | null>, on: boolean, initial?: React.RefObject<View | null>) {
  useEffect(() => {
    if (!on || Platform.OS !== 'web') return;
    const el = box.current as unknown as HTMLElement | null;
    if (!el) return;
    const opener = document.activeElement as HTMLElement | null;
    const release = isolate(el);
    const want = () => (initial?.current as unknown as HTMLElement | null)
      || ['[aria-checked="true"]', '[role="menuitem"]', '[role="radio"]'].map((q) => el.querySelector<HTMLElement>(q)).find(Boolean);
    let fallback: HTMLElement | undefined;
    let tries = 0;
    const place = () => {
      const w = want();
      const here = document.activeElement;
      if (w) return void ((here === fallback || !el.contains(here)) && w.focus());
      if (!fallback && (fallback = focusables(el)[0])) fallback.focus();
      if (++tries < 20) t = setTimeout(place, 50);
    };
    let t = setTimeout(place, 0);
    const trap = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const all = focusables(el);
      if (!all.length) return;
      const i = all.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? all.length - 1 : i - 1) : i === all.length - 1 || i < 0 ? 0 : i + 1;
      e.preventDefault();
      all[next].focus();
    };
    document.addEventListener('keydown', trap, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener('keydown', trap, true);
      release();
      const here = document.activeElement;
      if (opener?.isConnected && (!here || here === document.body || el.contains(here) || !here.isConnected)) opener.focus();
    };
  }, [on, box, initial]);
}

/**
 * The menu and radio group keys (web): Up/Down (and Left/Right for radios) move between the `role`
 * items inside `box`, wrapping; Home and End jump. Moves focus only: a radio is checked by Enter or Space.
 * Radios rove: the one last focused (at first the checked one useModal focuses) is the group's one Tab stop.
 */
export function useArrows(on: boolean, box: React.RefObject<View | null>, role: 'menuitem' | 'radio') {
  useEffect(() => {
    if (!on || Platform.OS !== 'web') return;
    const keys = (e: KeyboardEvent) => {
      const el = box.current as unknown as HTMLElement | null;
      const radio = role === 'radio';
      const fwd = e.key === 'ArrowDown' || (radio && e.key === 'ArrowRight');
      const back = e.key === 'ArrowUp' || (radio && e.key === 'ArrowLeft');
      if (!el || !(fwd || back || e.key === 'Home' || e.key === 'End')) return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(`[role="${role}"]`));
      const i = items.indexOf(document.activeElement as HTMLElement);
      const n = items.length;
      if (!n || (radio && i < 0)) return; // a radio group only steers focus already inside it
      const to = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : fwd ? (i + 1) % n : (i - 1 + n) % n;
      e.preventDefault();
      items[to]?.focus();
    };
    const rove = (e: FocusEvent) => {
      const el = box.current as unknown as HTMLElement | null;
      const at = e.target as HTMLElement;
      if (role !== 'radio' || !el?.contains(at) || at.getAttribute('role') !== 'radio') return;
      el.querySelectorAll<HTMLElement>('[role="radio"]').forEach((r) => { r.tabIndex = r === at ? 0 : -1; });
    };
    document.addEventListener('keydown', keys);
    document.addEventListener('focusin', rove);
    return () => {
      document.removeEventListener('keydown', keys);
      document.removeEventListener('focusin', rove);
    };
  }, [on, box, role]);
}

/**
 * A Modal on native; on the web a fixed layer instead, made modal by useModal. react-native-web's
 * Modal traps focus, and two of them overlapping (the model sheet fading out as this menu opens) left
 * a trap behind that kept every key away from the composer. Escape (useEscape) closes the web layer.
 * Named by `label`, else by the first heading inside it (a Sheet's title).
 */
export function Layer({ open, onClose, label, children }: { open: boolean; onClose: () => void; label?: string; children: React.ReactNode }) {
  const box = useRef<View>(null);
  useModal(box, open);
  useEffect(() => {
    const el = box.current as unknown as HTMLElement | null;
    if (!open || label || Platform.OS !== 'web' || !el) return;
    const h = el.querySelector<HTMLElement>('[role="heading"]');
    if (!h) return;
    h.id ||= 'layer-title-' + Math.random().toString(36).slice(2);
    el.setAttribute('aria-labelledby', h.id);
  }, [open, label]);
  if (Platform.OS !== 'web') return <Modal transparent visible={open} animationType="fade" onRequestClose={onClose}>{children}</Modal>;
  if (!open) return null;
  return (
    <View ref={box} role="dialog" aria-modal aria-label={label} style={{ position: 'fixed' as 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000 }}>
      {children}
    </View>
  );
}

/** The `More options` popover, anchored under the top bar's right edge; `fresh` adds New chat when the bar has no room for it. */
export function Menu({ open, paused, onClose, fresh }: { open: boolean; paused: boolean; onClose: () => void; fresh?: () => void }) {
  useEscape(open, onClose);
  // shortcut: Android's non-translucent Modal already starts under the status bar; recheck if the app goes edge-to-edge.
  const inset = useSafeAreaInsets().top;
  const top = Platform.OS === 'android' ? 0 : inset;
  const show = useRef(new Animated.Value(0)).current;
  const list = useRef<View>(null);
  const still = useReducedMotion();
  useEffect(() => {
    if (!open) return;
    show.setValue(0);
    Animated.timing(show, { toValue: 1, duration: motion.fast, useNativeDriver: Platform.OS !== 'web' }).start();
  }, [open, show]);
  useArrows(open, list, 'menuitem');
  const rows: [IconName, string, string][] = [
    ...(fresh ? [['edit', 'New chat', '/new'] as [IconName, string, string]] : []),
    ['compact', 'Compact conversation', '/compact'],
    paused ? ['play', 'Resume zephyr', '/resume'] : ['pause', 'Pause zephyr', '/pause'],
    ['undo', 'Undo last exchange', '/undo'],
  ];
  const run = (cmd: string) => void session.send(cmd);
  const undo = () => {
    const msg = 'zephyr forgets your last message and its reply.';
    if (Platform.OS === 'web') {
      if (window.confirm('Undo the last exchange? ' + msg)) run('/undo');
    } else {
      Alert.alert('Undo the last exchange?', msg, [{ text: 'Cancel', style: 'cancel' }, { text: 'Undo', style: 'destructive', onPress: () => run('/undo') }]);
    }
  };
  return (
    <Layer open={open} onClose={onClose} label="More options">
      {/* The backdrop is for touch; keyboards close with Escape, so it is not a Tab stop (react-native-web reads tabIndex, not focusable). */}
      <Pressable accessibilityLabel="Close options" tabIndex={-1} onPress={onClose} style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }} />
      <Animated.View
        ref={list}
        accessibilityRole="menu"
        accessibilityLabel="More options"
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
        style={{
          position: 'absolute', top: top + BAR + 4, right: 16, minWidth: 240, paddingVertical: 6, borderRadius: 20,
          backgroundColor: c.raised, borderWidth: 1, borderColor: c.rim, borderTopColor: c.rimTop, ...elevation.menu,
          // grows out of the More options button: fade and scale from the top-right corner (reduced motion: the fade alone)
          opacity: show, transformOrigin: 'top right', transform: still ? [] : [{ scale: show.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }],
        }}
      >
        {rows.map(([icon, label, cmd]) => (
          <React.Fragment key={cmd}>
            {cmd === '/undo' && <View importantForAccessibility="no" style={{ height: StyleSheet.hairlineWidth, marginVertical: 6, backgroundColor: c.rimTop }} />}
            <Pressable
              accessibilityRole="menuitem"
              accessibilityLabel={label}
              onPress={() => {
                onClose();
                if (cmd === '/undo') undo();
                else if (cmd === '/new') fresh?.();
                else run(cmd);
              }}
              style={(st) => [{ height: 48, marginHorizontal: 6, borderRadius: 14, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 12, backgroundColor: st.pressed ? c.pressed : 'transparent' }, ring(st, true)]}
            >
              <Icon name={icon} size={22} />
              <Text numberOfLines={1} style={[type.row, { color: c.text, flexShrink: 1 }]}>{label}</Text>
            </Pressable>
          </React.Fragment>
        ))}
      </Animated.View>
    </Layer>
  );
}
