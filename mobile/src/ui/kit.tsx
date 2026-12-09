// Shared controls (DESIGN-UI.md "Components"). Every control here has its default, pressed,
// keyboard-focused and disabled look; screens compose these rather than restyling them.
import React, { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { Animated, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, TextInputProps, TextStyle, useWindowDimensions, View, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { c, elevation, font, hangul, icon as ICON, motion, radius, type, wraps } from '../theme';
import { Icon, IconName } from './icons';
import { ring } from './focus';
import { Layer, useEscape } from './Menu';
import { useReducedMotion } from './motion';

export { ring };

/** onPanel: secondary for a button inside a Group (on `c.panel`), one surface step up. */
export type Variant = 'primary' | 'secondary' | 'onPanel' | 'ghost' | 'danger';
const FILL: Record<Variant, [string, string]> = {
  primary: [c.accent, c.accent], // under the accent gradient (Grad); pressed dims it
  secondary: [c.panel, c.raised],
  onPanel: [c.raised, c.pressed],
  ghost: ['transparent', c.hover],
  danger: [c.dangerSoft, 'rgba(255,138,128,0.24)'],
};
const INK: Record<Variant, string> = { primary: c.onAccent, secondary: c.text, onPanel: c.text, ghost: c.text, danger: c.danger };

/**
 * The accent gradient, blue to violet, top-left to bottom-right, filling its (clipping) parent.
 * The Svg sits in an absolute View: on Android a percentage width on the Svg itself resolves against
 * the parent's padded content box, which left the right 44 dp of a padded button a flat accent.
 */
function Grad() {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={c.accent} />
            <Stop offset="1" stopColor={c.violet} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/** A text button. `primary`/`danger` are the v2 shorthands for `variant`. primary: the accent gradient, ink 5.6:1 on its violet end. */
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
      style={(st) => [s.btn, size === 'sm' && s.btnSm, { backgroundColor: FILL[v][st.pressed ? 1 : 0] }, v === 'primary' && { overflow: 'hidden', opacity: st.pressed ? 0.85 : 1 }, disabled && s.off, ring(st), style]}
    >
      {v === 'primary' && <Grad />}
      {icon && <Icon name={icon} size={size === 'sm' ? 18 : 20} color={INK[v]} />}
      <Text numberOfLines={1} style={[type.label, size === 'sm' && { fontSize: 15 }, { color: INK[v] }, v === 'primary' && font('600')]}>{title}</Text>
    </Pressable>
  );
}

export type IconVariant = 'filled' | 'plain' | 'accent' | 'glass';
/**
 * A round icon button. filled: the top bar's (panel with a lit rim); plain: bare icon; accent: the send button.
 * Glyph by default: filled 44+ `icon.bar` (26), other 44+ `icon.row` (22), smaller 20.
 * `selected` and `current` for a screen switch (the drawer's gear: aria-current="page"); `ref` to move focus to it.
 */
export function IconButton({ name, label, onPress, variant = 'plain', size = 44, iconSize, color, disabled, selected, current, hint, style, ref }: {
  name: IconName; label: string; onPress: () => void; variant?: IconVariant; size?: number; iconSize?: number; color?: string;
  disabled?: boolean; selected?: boolean; current?: boolean; hint?: string; style?: ViewStyle; ref?: React.Ref<View>;
}) {
  const accent = variant === 'accent' && !disabled;
  const ink = color ?? (accent ? c.onAccent : selected ? c.accent : disabled ? c.faint : c.text);
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!disabled, selected }}
      // react-native-web drops accessibilityState: say the current screen itself.
      aria-current={current ? 'page' : undefined}
      disabled={disabled}
      onPress={onPress}
      style={(st) => [
        { width: size, height: size, borderRadius: size / 2, justifyContent: 'center', alignItems: 'center', overflow: 'hidden' },
        variant === 'filled' && [s.rimmed, { backgroundColor: st.pressed ? c.raised : c.panel }],
        variant === 'glass' && { backgroundColor: st.pressed ? 'rgba(255,255,255,0.14)' : c.hover },
        variant === 'plain' && st.pressed && { backgroundColor: c.hover },
        variant === 'accent' && disabled && { backgroundColor: 'rgba(255,255,255,0.06)' },
        selected && { backgroundColor: c.accentSoft },
        accent && st.pressed && { opacity: 0.85 },
        ring(st),
        style,
      ]}
    >
      {accent && <Grad />}
      <Icon name={name} size={iconSize ?? (size < 44 ? 20 : variant === 'filled' ? ICON.bar : ICON.row)} color={ink} />
    </Pressable>
  );
}

/**
 * The glass composer while its input has keyboard focus: a 2 dp focus rim (web: an outline that follows
 * the radius, so nothing moves; native: the border itself, its 1 dp rim grown by one).
 */
export const glassFocus: ViewStyle = Platform.OS === 'web'
  ? ({ outlineStyle: 'solid', outlineWidth: 2, outlineColor: c.focus, outlineOffset: 0 } as ViewStyle)
  : { borderColor: c.focus, borderTopColor: c.focus, borderWidth: 2, margin: -1 };

/**
 * The rounded group that holds the top bar's paired buttons (New chat | More options). Its rim is drawn
 * over the halves, not around them, so each half keeps the whole 44 height as its target.
 */
export const Pill = ({ children, style }: { children: React.ReactNode; style?: ViewStyle }) => (
  <View style={[{ flexDirection: 'row', height: 44, borderRadius: radius.pill, backgroundColor: c.panel, overflow: 'hidden' }, style]}>
    {children}
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, s.rimmed, { borderRadius: radius.pill }]} />
  </View>
);

export const Muted = ({ children, style }: { children: React.ReactNode; style?: TextStyle }) => (
  <Text style={[type.small, { color: c.muted }, style]}>{children}</Text>
);

/** A warning line, announced politely. Renders nothing when empty. */
export const Note = ({ children, style }: { children?: string; style?: TextStyle }) =>
  children ? (
    <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[type.small, { color: c.warn, marginVertical: 6 }, style]}>{children}</Text>
  ) : null;

// A Group tells each row whether it is first or last, so the row rounds those corners itself: its pressed
// fill and its inset focus ring then follow the group's curve instead of being clipped by it.
const InGroup = createContext<{ first: boolean; last: boolean } | null>(null);
const corners = (g: { first: boolean; last: boolean } | null): ViewStyle | null => g && {
  borderTopLeftRadius: g.first ? radius.card : 0, borderTopRightRadius: g.first ? radius.card : 0,
  borderBottomLeftRadius: g.last ? radius.card : 0, borderBottomRightRadius: g.last ? radius.card : 0,
};
/** Where a Row's text starts: 16 padding, the 24 icon box and the 14 gap (dividers inset to it). */
export const TEXT_INSET = 54;

/** A list row: leading icon, title, muted subtitle, trailing node or chevron. Put rows in a <Group>. */
export const Row = ({ children, onPress, label, icon, iconColor, titleColor, title, subtitle, subtitleColor, trailing, chevron, disabled, selected, hint }: {
  children?: React.ReactNode; onPress?: () => void; label?: string; icon?: IconName; iconColor?: string; titleColor?: string;
  title?: React.ReactNode; subtitle?: string; subtitleColor?: string; trailing?: React.ReactNode; chevron?: boolean; disabled?: boolean; selected?: boolean; hint?: string;
}) => {
  const g = useContext(InGroup);
  return (
  <Pressable accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={label} accessibilityHint={hint} accessibilityState={onPress ? { disabled: !!disabled, selected } : undefined}
    onPress={onPress} disabled={!onPress || disabled}
    style={(st) => [s.row, subtitle !== undefined && { minHeight: 64 }, corners(g), (st.pressed || selected) && { backgroundColor: c.raised }, disabled && s.off, ring(st, true)]}>
    {icon && <View style={s.lead}><Icon name={icon} size={ICON.row} color={iconColor ?? c.text} /></View>}
    <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
      {title !== undefined && <Text {...hangul} style={[type.row, { color: titleColor ?? c.text }, wraps]}>{title}</Text>}
      {subtitle !== undefined && <Text {...hangul} style={[type.small, { color: subtitleColor ?? c.muted }, wraps]}>{subtitle}</Text>}
      {children}
    </View>
    {trailing}
    {chevron && <Icon name="chevronRight" size={18} color={c.muted} />}
  </Pressable>
  );
};

/**
 * One panel card holding rows, with dividers between them inset to the text column (TEXT_INSET under a
 * row with an icon, else 16) and running to the right edge. `dim`: a done or stale card, its fill dimmed
 * (`c.dim`) and its text left at full contrast; never dim a card with opacity.
 */
export const Group = ({ children, style, dim }: { children: React.ReactNode; style?: ViewStyle; dim?: boolean }) => {
  const kids = React.Children.toArray(children).filter(Boolean);
  return (
    <View style={[s.group, dim && s.dim, style]}>
      {kids.map((k, i) => (
        <InGroup.Provider key={i} value={{ first: i === 0, last: i === kids.length - 1 }}>
          {i > 0 && <Divider icon={React.isValidElement<{ icon?: unknown }>(k) && !!k.props.icon} />}
          {k}
        </InGroup.Provider>
      ))}
    </View>
  );
};

/** A section heading over a group: muted, medium, aligned with the rows' text inset. */
export const Heading = ({ children, style }: { children: string; style?: TextStyle }) => <Text accessibilityRole="header" aria-level={2} style={[s.h, style]}>{children}</Text>;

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

/**
 * A labelled text field: visible label above, 52 tall, accent rim while focused, warn rim and text on error; a helper under that.
 * The error and helper describe the field (aria-describedby on the web, the hint on native) and mark it invalid.
 */
export function TextField({ label, error, helper, style, ...rest }: TextInputProps & { label?: string; error?: string; helper?: string; style?: TextStyle; ref?: React.Ref<TextInput> }) {
  const [focused, setFocused] = useState(false);
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const said = [error && id + 'e', helper && id + 'h'].filter(Boolean).join(' ') || undefined;
  return (
    <View style={{ gap: 6 }}>
      {label ? <Text style={[type.caption, font('500'), { color: c.muted, marginLeft: 4 }]}>{label}</Text> : null}
      <TextInput
        placeholderTextColor={c.muted}
        accessibilityHint={[error, helper].filter(Boolean).join(' ') || undefined}
        aria-describedby={said}
        aria-invalid={!!error}
        {...rest}
        onFocus={(e) => { setFocused(true); rest.onFocus?.(e); }}
        onBlur={(e) => { setFocused(false); rest.onBlur?.(e); }}
        style={[s.input, focused && { borderColor: c.focus, backgroundColor: c.raised }, !!error && { borderColor: c.warn }, rest.editable === false && s.off, style]}
      />
      {error ? <Text nativeID={id + 'e'} accessibilityRole="alert" accessibilityLiveRegion="polite" style={[type.small, { color: c.warn, marginLeft: 4 }]}>{error}</Text> : null}
      {helper ? <Text nativeID={id + 'h'} style={[type.small, { color: c.muted, marginLeft: 4 }]}>{helper}</Text> : null}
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
  const still = useReducedMotion();
  useEscape(open, onClose);
  useEffect(() => {
    if (!open) return;
    slide.setValue(0);
    Animated.timing(slide, { toValue: 1, duration: still ? motion.fast : motion.sheet, useNativeDriver: Platform.OS !== 'web' }).start();
  }, [open, slide, still]);
  return (
    <Layer open={open} onClose={onClose}>
      <View style={{ flex: 1, backgroundColor: c.scrim, justifyContent: 'flex-end' }}>
        {/* For touch; keyboards close with Escape, so not a Tab stop. */}
        <Pressable accessibilityLabel={closeLabel} tabIndex={-1} onPress={onClose} style={{ flex: 1 }} />
        <Animated.View
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          // Reduced motion: a short fade in place of the slide.
          style={[s.sheet, { maxHeight: height * 0.75, paddingBottom: 16 + bottom }, still ? { opacity: slide } : { transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [height, 0] }) }] }]}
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

/** A row of a sheet or menu list: 52 tall, 24 inset, check at the right when selected; the ring drawn inside (the sheet clips). */
export const SheetRow = ({ title, sub, onPress, selected, role = 'button', label }: { title: string; sub?: string; onPress: () => void; selected?: boolean; role?: 'button' | 'radio'; label?: string }) => (
  <Pressable accessibilityRole={role} accessibilityLabel={label ?? title} accessibilityState={{ selected, checked: role === 'radio' ? !!selected : undefined }} aria-checked={role === 'radio' ? !!selected : undefined} onPress={onPress}
    style={(st) => [{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24, paddingVertical: 8 }, st.pressed && { backgroundColor: c.raised }, ring(st, true)]}>
    {/* Two lines of title, then `sub` (muted, whole): a long id's end is what tells it apart. */}
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text numberOfLines={2} style={[type.row, { color: c.text }, selected && font('500'), wraps]}>{title}</Text>
      {!!sub && <Text style={[type.caption, { color: c.muted }, wraps]}>{sub}</Text>}
    </View>
    <View style={{ width: 22 }}>{selected && <Icon name="check" size={22} color={c.accent} />}</View>
  </Pressable>
);

/** A 1 dp line, inset on the left to the text column: `icon` for rows with a leading icon (TEXT_INSET), else `inset`. */
const Divider = ({ inset = 16, icon }: { inset?: number; icon?: boolean }) => <View style={[s.divider, { marginLeft: icon ? TEXT_INSET : inset }]} />;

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
  dim: { backgroundColor: c.dim }, // a done panel: dim the fill, not the text (c.muted on it is 6.9:1)
  divider: { height: StyleSheet.hairlineWidth * 2, backgroundColor: c.line },
  input: { ...type.row, minHeight: 52, backgroundColor: c.panel, borderRadius: radius.md, borderWidth: 1, borderColor: 'transparent', paddingHorizontal: 16, paddingVertical: 14, color: c.text, ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null) },
  h: { ...type.section, color: c.muted, marginTop: 28, marginBottom: 8, marginLeft: 16 },
  text: { ...type.row, color: c.text },
  chip: { height: 24, paddingHorizontal: 10, borderRadius: radius.pill, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  sheet: { backgroundColor: c.panel, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, ...elevation.sheet },
  handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.2)', marginTop: 10 },
});
