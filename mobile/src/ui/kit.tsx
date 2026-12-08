import React from 'react';
import { Pressable, StyleSheet, Text, TextStyle, View, ViewStyle } from 'react-native';
import { c, radius, type } from '../theme';
import { Icon, IconName } from './icons';

export function Button({ title, onPress, primary, disabled, label, hint, style, hidden, danger, icon }: {
  title: string; onPress: () => void; primary?: boolean; disabled?: boolean; label?: string; hint?: string; style?: ViewStyle; hidden?: boolean;
  danger?: boolean; icon?: IconName;
}) {
  if (hidden) return null;
  const color = primary ? c.onAccent : danger ? c.danger : c.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.btn, primary && s.primary, disabled && { opacity: 0.45 }, pressed && { opacity: 0.6 }, style]}
    >
      {icon && <Icon name={icon} size={20} color={color} />}
      <Text style={[s.btnText, { color }, primary && { fontWeight: '600' }]}>{title}</Text>
    </Pressable>
  );
}

export const Muted = ({ children, style }: { children: React.ReactNode; style?: TextStyle }) => (
  <Text style={[{ color: c.muted, fontSize: 13 }, style]}>{children}</Text>
);

export const Note = ({ children, style }: { children?: string; style?: TextStyle }) =>
  children ? (
    <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[type.small, { color: c.warn, marginVertical: 6 }, style]}>{children}</Text>
  ) : null;

/** A list row: leading icon, title, muted subtitle, trailing node or chevron. Put rows in a <Group>. */
export const Row = ({ children, onPress, label, icon, iconColor, titleColor, title, subtitle, subtitleColor, trailing, chevron }: {
  children?: React.ReactNode; onPress?: () => void; label?: string; icon?: IconName; iconColor?: string; titleColor?: string;
  title?: string; subtitle?: string; subtitleColor?: string; trailing?: React.ReactNode; chevron?: boolean;
}) => (
  <Pressable accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={label} onPress={onPress} disabled={!onPress}
    style={({ pressed }) => [s.row, pressed && { backgroundColor: c.raised }]}>
    {icon && <View style={{ width: 28, alignItems: 'center' }}><Icon name={icon} size={22} color={iconColor ?? c.text} /></View>}
    <View style={{ flex: 1, gap: 2 }}>
      {title !== undefined && <Text style={[type.body, { color: titleColor ?? c.text }]}>{title}</Text>}
      {subtitle !== undefined && <Text style={[type.caption, { color: subtitleColor ?? c.muted }]}>{subtitle}</Text>}
      {children}
    </View>
    {trailing}
    {chevron && <Icon name="chevronRight" size={20} color={c.muted} />}
  </Pressable>
);

/** One c.panel card holding rows, with 1 dp dividers inset 16 between them. */
export const Group = ({ children }: { children: React.ReactNode }) => {
  const kids = React.Children.toArray(children).filter(Boolean);
  return (
    <View style={s.group}>
      {kids.map((k, i) => (
        <View key={i}>
          {i > 0 && <View style={{ height: 1, backgroundColor: c.line, marginHorizontal: 16 }} />}
          {k}
        </View>
      ))}
    </View>
  );
};

/** A section heading, muted and medium weight. */
export const Heading = ({ children }: { children: string }) => <Text accessibilityRole="header" style={s.h}>{children}</Text>;

export const s = StyleSheet.create({
  btn: { minHeight: 48, minWidth: 48, paddingHorizontal: 20, flexDirection: 'row', gap: 8, justifyContent: 'center', alignItems: 'center', backgroundColor: c.panel, borderRadius: radius.pill },
  primary: { backgroundColor: c.accent },
  btnText: { color: c.text, fontSize: 16, fontWeight: '500' },
  row: { minHeight: 56, paddingVertical: 12, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14 },
  group: { backgroundColor: c.panel, borderRadius: radius.card, overflow: 'hidden' },
  input: { minHeight: 52, backgroundColor: c.panel, borderRadius: 14, paddingHorizontal: 16, color: c.text, fontSize: 16 },
  h: { color: c.muted, fontSize: 13, lineHeight: 18, fontWeight: '500', marginTop: 28, marginBottom: 8, marginLeft: 16 },
  text: { color: c.text, fontSize: 16, lineHeight: 23 },
});
