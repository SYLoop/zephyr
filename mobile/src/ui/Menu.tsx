import React, { useEffect } from 'react';
import { Modal, Platform, Pressable, Text, View } from 'react-native';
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

/** The `More options` popover, anchored under the top bar's right edge. */
export function Menu({ open, paused, onClose }: { open: boolean; paused: boolean; onClose: () => void }) {
  useEscape(open, onClose);
  const rows: [IconName, string, string][] = [
    ['undo', 'Undo last exchange', '/undo'],
    ['compact', 'Compact conversation', '/compact'],
    paused ? ['play', 'Resume zephyr', '/resume'] : ['pause', 'Pause zephyr', '/pause'],
  ];
  return (
    <Modal transparent visible={open} animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close menu" onPress={onClose} style={{ flex: 1 }}>
        <View
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          style={{ position: 'absolute', top: 72, right: 16, minWidth: 248, paddingVertical: 8, borderRadius: 20, backgroundColor: c.raised, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 16, shadowOffset: { width: 0, height: 4 }, elevation: 8 }}
        >
          {rows.map(([icon, label, cmd]) => (
            <Pressable
              key={cmd}
              accessibilityRole="menuitem"
              accessibilityLabel={label}
              onPress={() => {
                onClose();
                void session.send(cmd);
              }}
              style={({ pressed }) => ({ height: 48, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, opacity: pressed ? 0.6 : 1, minWidth: TARGET })}
            >
              <Icon name={icon} size={22} />
              <Text style={{ color: c.text, fontSize: 16 }}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </Pressable>
    </Modal>
  );
}
