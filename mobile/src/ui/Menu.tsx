import React, { useEffect, useRef } from 'react';
import { Alert, Animated, Modal, Platform, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { session } from '../session';
import { BAR, c, elevation, motion, type } from '../theme';
import { ring } from './focus';
import { Icon, IconName } from './icons';

/** Escape closes it in the browser build, as back does on Android (Modal's onRequestClose). */
export function useEscape(on: boolean, close: () => void) {
  useEffect(() => {
    if (!on || Platform.OS !== 'web') return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [on, close]);
}

/**
 * A Modal on native; on the web a fixed layer instead. react-native-web's Modal traps focus, and
 * two of them overlapping (the model sheet fading out as this menu opens) left a trap behind that
 * kept every key away from the composer. Escape (useEscape) closes the web layer.
 */
export function Layer({ open, onClose, children }: { open: boolean; onClose: () => void; children: React.ReactNode }) {
  if (Platform.OS !== 'web') return <Modal transparent visible={open} animationType="fade" onRequestClose={onClose}>{children}</Modal>;
  if (!open) return null;
  return <View style={{ position: 'fixed' as 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000 }}>{children}</View>;
}

/** The `More options` popover, anchored under the top bar's right edge. */
export function Menu({ open, paused, onClose }: { open: boolean; paused: boolean; onClose: () => void }) {
  useEscape(open, onClose);
  // shortcut: Android's non-translucent Modal already starts under the status bar; recheck if the app goes edge-to-edge.
  const inset = useSafeAreaInsets().top;
  const top = Platform.OS === 'android' ? 0 : inset;
  const show = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!open) return;
    show.setValue(0);
    Animated.timing(show, { toValue: 1, duration: motion.fast, useNativeDriver: Platform.OS !== 'web' }).start();
  }, [open, show]);
  const rows: [IconName, string, string][] = [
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
    <Layer open={open} onClose={onClose}>
      <Pressable accessibilityLabel="Close options" onPress={onClose} style={{ flex: 1 }}>
        <Animated.View
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          style={{
            position: 'absolute', top: top + BAR + 4, right: 16, minWidth: 240, paddingVertical: 6, borderRadius: 20,
            backgroundColor: c.raised, borderWidth: 1, borderColor: c.rim, borderTopColor: c.rimTop, ...elevation.menu,
            // grows out of the More options button: fade and scale from the top-right corner
            opacity: show, transformOrigin: 'top right', transform: [{ scale: show.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }],
          }}
        >
          {rows.map(([icon, label, cmd]) => (
            <React.Fragment key={cmd}>
            {cmd === '/undo' && <View style={{ height: 6, marginVertical: 6, backgroundColor: c.pressed }} />}
            <Pressable
              accessibilityRole="menuitem"
              accessibilityLabel={label}
              onPress={() => {
                onClose();
                if (cmd === '/undo') undo();
                else run(cmd);
              }}
              style={(st) => [{ height: 48, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 18, backgroundColor: st.pressed ? c.pressed : 'transparent' }, ring(st)]}
            >
              <Icon name={icon} size={20} />
              <Text style={[type.row, { color: c.text }]}>{label}</Text>
            </Pressable>
            </React.Fragment>
          ))}
        </Animated.View>
      </Pressable>
    </Layer>
  );
}
