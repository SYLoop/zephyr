// Shared controls (DESIGN-UI.md "Components"). Every control here has its default, pressed,
// keyboard-focused and disabled look; screens compose these rather than restyling them.
import React, { useEffect, useId, useRef, useState } from 'react';
import { Animated, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, TextInputProps, TextStyle, useWindowDimensions, View, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { c, elevation, font, motion, radius, type } from '../theme';
import { Icon, IconName } from './icons';
import { Layer, useEscape } from './Menu';

// Keyboard focus only: the ring shows after Tab, not after a tap or click (web; native has its own).
let keys = false;
if (Platform.OS === 'web' && typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => { if (e.key === 'Tab') keys = true; }, true);
  window.addEventListener('pointerdown', () => { keys = false; }, true);
}
type St = { pressed: boolean; focused?: boolean; hovered?: boolean };
/** The focus ring for a Pressable's style callback (web keyboard focus). */
export const ring = (st: St): ViewStyle | null =>
  st.focused && keys ? ({ outlineStyle: 'solid', outlineWidth: 2, outlineColor: c.focus, outlineOffset: 2 } as ViewStyle) : null;

export type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const FILL: Record<Variant, [string, string]> = {
  primary: [c.accent, '#a6d7ff'],
  secondary: [c.panel, c.raised],
  ghost: ['transparent', 'rgba(255,255,255,0.08)'],
  danger: [c.dangerSoft, 'rgba(255,138,128,0.24)'],
};
const INK: Record<Variant, string> = { primary: c.onAccent, secondary: c.text, ghost: c.text, danger: c.danger };

/** A text button. `primary`/`danger` are the v2 shorthands for `variant`. */
export function Button({ title, onPress, variant, primary, danger, disabled, label, hint, style, hidden, icon, size = 'md' }: {
  title: string; onPress: () => void; variant?: Variant; primary?: boolean; danger?: boolean; disabled?: boolean; label?: string; hint?: string;
  style?: ViewStyle; hidden?: boolean; icon?: IconName; size?: 'md' | 'sm';
}) {
  if (hidden) return null;
  const v: Variant = variant ?? (primary ? 'primary' : danger ? 'danger' : 'secondary');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={(st) => [s.btn, size === 'sm' && s.btnSm, { backgroundColor: FILL[v][st.pressed ? 1 : 0] }, disabled && s.off, ring(st), style]}
    >
      {icon && <Icon name={icon} size={size === 'sm' ? 18 : 20} color={INK[v]} />}
      <Text numberOfLines={1} style={[type.label, size === 'sm' && { fontSize: 15 }, { color: INK[v] }, v === 'primary' && font('600')]}>{title}</Text>
    </Pressable>
  );
}

export type IconVariant = 'filled' | 'plain' | 'accent' | 'glass';
/** A round icon button. filled: the top bar's (panel with a lit rim); plain: bare icon; accent: the send button. */
export function IconButton({ name, label, onPress, variant = 'plain', size = 44, iconSize, color, disabled, selected, hint, style }: {
  name: IconName; label: string; onPress: () => void; variant?: IconVariant; size?: number; iconSize?: number; color?: string;
  disabled?: boolean; selected?: boolean; hint?: string; style?: ViewStyle;
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const accent = variant === 'accent' && !disabled;
  const ink = color ?? (accent ? c.onAccent : selected ? c.accent : disabled ? c.faint : c.text);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={(st) => [
        { width: size, height: size, borderRadius: size / 2, justifyContent: 'center', alignItems: 'center', overflow: 'hidden' },
        variant === 'filled' && [s.rimmed, { backgroundColor: st.pressed ? c.raised : c.panel }],
        variant === 'glass' && { backgroundColor: st.pressed ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.08)' },
        variant === 'plain' && st.pressed && { backgroundColor: 'rgba(255,255,255,0.08)' },
        variant === 'accent' && disabled && { backgroundColor: 'rgba(255,255,255,0.06)' },
        selected && { backgroundColor: c.accentSoft },
        accent && st.pressed && { opacity: 0.85 },
        ring(st),
        style,
      ]}
    >
      {accent && (
        <Svg style={StyleSheet.absoluteFill} width={size} height={size} pointerEvents="none">
          <Defs>
            <LinearGradient id={id} x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor={c.accent} />
              <Stop offset="1" stopColor={c.violet} />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width={size} height={size} fill={`url(#${id})`} />
        </Svg>
      )}
      <Icon name={name} size={iconSize ?? (size >= 44 ? 22 : 20)} color={ink} />
    </Pressable>
  );
}

/** The rounded group that holds the top bar's paired buttons (New chat | More options). */
export const Pill = ({ children, style }: { children: React.ReactNode; style?: ViewStyle }) => (
  <View style={[s.rimmed, { flexDirection: 'row', height: 44, borderRadius: radius.pill, backgroundColor: c.panel, overflow: 'hidden' }, style]}>{children}</View>
);

export const Muted = ({ children, style }: { children: React.ReactNode; style?: TextStyle }) => (
  <Text style={[type.small, { color: c.muted }, style]}>{children}</Text>
);

/** A warning line, announced politely. Renders nothing when empty. */
export const Note = ({ children, style }: { children?: string; style?: TextStyle }) =>
  children ? (
    <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[type.small, { color: c.warn, marginVertical: 6 }, style]}>{children}</Text>
  ) : null;

/** A list row: leading icon, title, muted subtitle, trailing node or chevron. Put rows in a <Group>. */
export const Row = ({ children, onPress, label, icon, iconColor, titleColor, title, subtitle, subtitleColor, trailing, chevron, disabled, selected, hint }: {
  children?: React.ReactNode; onPress?: () => void; label?: string; icon?: IconName; iconColor?: string; titleColor?: string;
  title?: string; subtitle?: string; subtitleColor?: string; trailing?: React.ReactNode; chevron?: boolean; disabled?: boolean; selected?: boolean; hint?: string;
}) => (
  <Pressable accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={label} accessibilityHint={hint} accessibilityState={onPress ? { disabled: !!disabled, selected } : undefined}
    onPress={onPress} disabled={!onPress || disabled}
    style={(st) => [s.row, subtitle !== undefined && { minHeight: 64 }, (st.pressed || selected) && { backgroundColor: c.raised }, disabled && s.off, ring(st)]}>
    {icon && <View style={s.lead}><Icon name={icon} size={20} color={iconColor ?? c.text} /></View>}
    <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
      {title !== undefined && <Text style={[type.row, { color: titleColor ?? c.text }]}>{title}</Text>}
      {subtitle !== undefined && <Text style={[type.small, { color: subtitleColor ?? c.muted }]}>{subtitle}</Text>}
      {children}
    </View>
    {trailing}
    {chevron && <Icon name="chevronRight" size={18} color={c.muted} />}
  </Pressable>
);

/** One panel card holding rows, with 1 dp dividers inset 16 between them. */
export const Group = ({ children, style }: { children: React.ReactNode; style?: ViewStyle }) => {
  const kids = React.Children.toArray(children).filter(Boolean);
  return (
    <View style={[s.group, style]}>
      {kids.map((k, i) => (
        <View key={i}>
          {i > 0 && <View style={s.divider} />}
          {k}
        </View>
      ))}
    </View>
  );
};
export const ListGroup = Group;

/** A section heading over a group: muted, medium, aligned with the rows' text inset. */
export const Heading = ({ children, style }: { children: string; style?: TextStyle }) => <Text accessibilityRole="header" style={[s.h, style]}>{children}</Text>;
export const SectionHeading = Heading;

export type Tone = 'neutral' | 'accent' | 'warn' | 'danger';
const TONE: Record<Tone, [string, string]> = {
  neutral: [c.panel, c.muted], accent: [c.accentSoft, c.accent], warn: [c.warnSoft, c.warn], danger: [c.dangerSoft, c.danger],
};
/** A small pill of text. Static: 24 tall. With onPress: 32 tall inside a 44 target. */
export function Chip({ label, icon, tone = 'neutral', onPress, selected, a11yLabel, style }: {
  label: string; icon?: IconName; tone?: Tone; onPress?: () => void; selected?: boolean; a11yLabel?: string; style?: ViewStyle;
}) {
  const [bg, ink] = selected ? TONE.accent : TONE[tone];
  const body = (pressed: boolean) => (
    <View style={[s.chip, onPress && { height: 32, paddingHorizontal: 14 }, { backgroundColor: bg }, pressed && { opacity: 0.7 }, style]}>
      {icon && <Icon name={icon} size={14} color={ink} />}
      <Text numberOfLines={1} style={[type.caption, font('500'), { color: ink }]}>{label}</Text>
    </View>
  );
  if (!onPress) return body(false);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={a11yLabel ?? label} accessibilityState={{ selected }} onPress={onPress}
      style={(st) => [{ minHeight: 44, justifyContent: 'center' }, ring(st)]}>
      {({ pressed }) => body(pressed)}
    </Pressable>
  );
}

/** A labelled text field: visible label above, 52 tall, accent rim while focused, warn rim and text on error. */
export function TextField({ label, error, helper, style, ...rest }: TextInputProps & { label?: string; error?: string; helper?: string; style?: TextStyle }) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      {label ? <Text style={[type.caption, font('500'), { color: c.muted, marginLeft: 4 }]}>{label}</Text> : null}
      <TextInput
        placeholderTextColor={c.muted}
        {...rest}
        onFocus={(e) => { setFocused(true); rest.onFocus?.(e); }}
        onBlur={(e) => { setFocused(false); rest.onBlur?.(e); }}
        style={[s.input, focused && { borderColor: c.focus, backgroundColor: c.raised }, !!error && { borderColor: c.warn }, rest.editable === false && s.off, style]}
      />
      {error ? <Note style={{ marginVertical: 0, marginLeft: 4 }}>{error}</Note> : helper ? <Muted style={{ marginLeft: 4 }}>{helper}</Muted> : null}
    </View>
  );
}

/** A bottom sheet over a scrim, on <Layer> (never a react-native-web Modal). */
export function Sheet({ open, onClose, title, closeLabel, sub, children }: {
  open: boolean; onClose: () => void; title: string; closeLabel: string; sub?: string; children: React.ReactNode;
}) {
  const slide = useRef(new Animated.Value(0)).current;
  const { height } = useWindowDimensions();
  const bottom = useSafeAreaInsets().bottom;
  useEscape(open, onClose);
  useEffect(() => {
    if (!open) return;
    slide.setValue(0);
    Animated.timing(slide, { toValue: 1, duration: motion.sheet, useNativeDriver: Platform.OS !== 'web' }).start();
  }, [open, slide]);
  return (
    <Layer open={open} onClose={onClose}>
      <View style={{ flex: 1, backgroundColor: c.scrim, justifyContent: 'flex-end' }}>
        <Pressable accessibilityLabel={closeLabel} onPress={onClose} style={{ flex: 1 }} />
        <Animated.View
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          style={[s.sheet, { maxHeight: height * 0.75, paddingBottom: 16 + bottom, transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [height, 0] }) }] }]}
        >
          <View style={s.handle} />
          <Text accessibilityRole="header" style={[type.title, { color: c.strong, paddingHorizontal: 24, paddingTop: 14, paddingBottom: sub ? 2 : 8 }]}>{title}</Text>
          {sub ? <Text style={[type.caption, { color: c.muted, paddingHorizontal: 24, paddingBottom: 8 }]}>{sub}</Text> : null}
          <ScrollView>{children}</ScrollView>
        </Animated.View>
      </View>
    </Layer>
  );
}

/** A row of a sheet or menu list: 52 tall, 24 inset, check at the right when selected. */
export const SheetRow = ({ title, onPress, selected, role = 'button', label }: { title: string; onPress: () => void; selected?: boolean; role?: 'button' | 'radio'; label?: string }) => (
  <Pressable accessibilityRole={role} accessibilityLabel={label ?? title} accessibilityState={{ selected, checked: role === 'radio' ? !!selected : undefined }} onPress={onPress}
    style={(st) => [{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24 }, st.pressed && { backgroundColor: c.raised }, ring(st)]}>
    <Text numberOfLines={1} style={[type.row, { flex: 1, color: c.text }, selected && font('500')]}>{title}</Text>
    <View style={{ width: 22 }}>{selected && <Icon name="check" size={22} color={c.accent} />}</View>
  </Pressable>
);

export const Divider = ({ inset = 16 }: { inset?: number }) => <View style={[s.divider, { marginHorizontal: inset }]} />;

export const s = StyleSheet.create({
  btn: { minHeight: 48, minWidth: 48, paddingHorizontal: 22, flexDirection: 'row', gap: 8, justifyContent: 'center', alignItems: 'center', borderRadius: radius.pill },
  btnSm: { minHeight: 44, paddingHorizontal: 16 },
  primary: { backgroundColor: c.accent },
  btnText: { ...type.label, color: c.text },
  off: { opacity: 0.4 },
  rimmed: { borderWidth: 1, borderColor: c.rim, borderTopColor: c.rimTop },
  row: { minHeight: 56, paddingVertical: 12, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14 },
  lead: { width: 24, alignItems: 'center' },
  group: { backgroundColor: c.panel, borderRadius: radius.card, overflow: 'hidden' },
  divider: { height: StyleSheet.hairlineWidth * 2, backgroundColor: c.line, marginHorizontal: 16 },
  input: { ...type.row, minHeight: 52, backgroundColor: c.panel, borderRadius: radius.md, borderWidth: 1, borderColor: 'transparent', paddingHorizontal: 16, paddingVertical: 14, color: c.text, ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null) },
  h: { ...type.section, color: c.muted, marginTop: 28, marginBottom: 8, marginLeft: 16 },
  text: { ...type.row, color: c.text },
  chip: { height: 24, paddingHorizontal: 10, borderRadius: radius.pill, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  sheet: { backgroundColor: c.panel, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, ...elevation.sheet },
  handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.2)', marginTop: 10 },
});
