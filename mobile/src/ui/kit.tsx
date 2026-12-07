import React from 'react';
import { Pressable, StyleSheet, Text, TextStyle, View, ViewStyle } from 'react-native';
import { c, TARGET } from '../theme';

export function Button({ title, onPress, primary, disabled, label, style, hidden }: {
  title: string; onPress: () => void; primary?: boolean; disabled?: boolean; label?: string; style?: ViewStyle; hidden?: boolean;
}) {
  if (hidden) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.btn, primary && s.primary, disabled && { opacity: 0.45 }, pressed && { opacity: 0.7 }, style]}
    >
      <Text style={[s.btnText, primary && { color: c.onAccent, fontWeight: '600' }]}>{title}</Text>
    </Pressable>
  );
}

export const Muted = ({ children, style }: { children: React.ReactNode; style?: TextStyle }) => (
  <Text style={[{ color: c.muted, fontSize: 13 }, style]}>{children}</Text>
);

export const Note = ({ children }: { children?: string }) =>
  children ? (
    <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: c.warn, marginVertical: 6 }}>{children}</Text>
  ) : null;

export const Row = ({ children, onPress, label }: { children: React.ReactNode; onPress?: () => void; label?: string }) => (
  <Pressable accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={label} onPress={onPress} style={s.row} disabled={!onPress}>
    {children}
  </Pressable>
);

export const s = StyleSheet.create({
  btn: { minHeight: TARGET, minWidth: TARGET, paddingHorizontal: 16, justifyContent: 'center', alignItems: 'center', backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 8 },
  primary: { backgroundColor: c.accent, borderColor: c.accent },
  btnText: { color: c.text, fontSize: 16 },
  row: { minHeight: TARGET, paddingVertical: 10, paddingHorizontal: 4, borderBottomWidth: 1, borderBottomColor: c.line },
  input: { minHeight: TARGET, backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, color: c.text, fontSize: 16 },
  h: { color: c.muted, fontSize: 13, letterSpacing: 0.5, textTransform: 'uppercase', marginTop: 16, marginBottom: 6 },
  text: { color: c.text, fontSize: 16, lineHeight: 23 },
});
