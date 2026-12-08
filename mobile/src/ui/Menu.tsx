import React, { useEffect } from 'react';
import { Alert, Modal, Platform, Pressable, Text, View } from 'react-native';
import { session } from '../session';
import { c, TARGET } from '../theme';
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
        <View
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          style={{ position: 'absolute', top: 72, right: 16, minWidth: 248, paddingVertical: 8, borderRadius: 20, backgroundColor: c.raised, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 16, shadowOffset: { width: 0, height: 4 }, elevation: 8 }}
        >
          {rows.map(([icon, label, cmd]) => (
            <React.Fragment key={cmd}>
            {cmd === '/undo' && <View style={{ height: 1, backgroundColor: c.line, marginVertical: 4 }} />}
            <Pressable
              accessibilityRole="menuitem"
              accessibilityLabel={label}
              onPress={() => {
                onClose();
                if (cmd === '/undo') undo();
                else run(cmd);
              }}
              style={({ pressed }) => ({ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, opacity: pressed ? 0.6 : 1, minWidth: TARGET })}
            >
              <Icon name={icon} size={22} />
              <Text style={{ color: c.text, fontSize: 16 }}>{label}</Text>
            </Pressable>
            </React.Fragment>
          ))}
        </View>
      </Pressable>
    </Layer>
  );
}
