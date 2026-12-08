// The app's icons: outline SVG on a 24 grid (react-native-svg), plus the mark, the glow and the badge.
// Each icon is decorative: the Pressable around it carries the accessibility label.
import React, { useId } from 'react';
import { Text, View } from 'react-native';
import { Svg, Path, Defs, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';
import { c, type } from '../theme';

export type IconName =
  | 'menu' | 'close' | 'plus' | 'edit' | 'more' | 'chevronDown' | 'chevronRight'
  | 'send' | 'stop'
  | 'chat' | 'approvals' | 'activity' | 'settings' | 'clock'
  | 'copy' | 'share' | 'retry' | 'check' | 'undo' | 'compact' | 'pause' | 'play'
  | 'summary' | 'calendar' | 'bell' | 'key' | 'phone' | 'logout' | 'trash' | 'link' | 'warn'
  | 'terminal' | 'payment' | 'shield';

// ICONS-BEGIN
const dot = (x: number, y: number, r = 1.5) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
// A cog: 8 squared teeth on a ring (outer 9.6, root 7.4), the hole r 2.8.
const gear = () => {
  const p = (r: number, deg: number) => { const a = (deg * Math.PI) / 180; return `${(12 + r * Math.cos(a)).toFixed(2)} ${(12 + r * Math.sin(a)).toFixed(2)}`; };
  let d = '';
  for (let i = 0; i < 8; i++) {
    const a = i * 45 - 90;
    d += `${i ? 'L' : 'M'}${p(7.4, a - 13)}L${p(9.6, a - 8.5)}L${p(9.6, a + 8.5)}L${p(7.4, a + 13)}A7.4 7.4 0 0 1 ${p(7.4, a + 32)}`;
  }
  return [d + 'z', 'M9.2 12a2.8 2.8 0 1 0 5.6 0a2.8 2.8 0 1 0-5.6 0'];
};
// s: stroked paths, f: filled paths
const SHAPES = {
  menu: { s: ['M5 9h14', 'M5 15h14'] },
  close: { s: ['M6 6l12 12', 'M18 6L6 18'] },
  plus: { s: ['M12 5v14', 'M5 12h14'] },
  edit: { s: ['M11 4H7a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-4', 'M18.4 3.6a1.8 1.8 0 0 1 2.5 2.5L12 15l-3.5 1 1-3.5z'] },
  more: { s: [], f: [dot(5, 12), dot(12, 12), dot(19, 12)] },
  chevronDown: { s: ['M6 9l6 6 6-6'] },
  chevronRight: { s: ['M9 6l6 6-6 6'] },
  send: { s: ['M12 19V5', 'M5.5 11.5L12 5l6.5 6.5'], w: 2.25 },
  stop: { s: [], f: ['M8 5h8a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z'] },
  chat: { s: ['M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6l-4.5 3.5V17H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z'] },
  approvals: { s: ['M12 3l7.5 2.8v5.7c0 4.6-3.2 8-7.5 9.5-4.3-1.5-7.5-4.9-7.5-9.5V5.8z', 'M8.8 12l2.4 2.4 4.2-4.6'] },
  activity: { s: ['M3 12h4l3-7 4 14 3-7h4'] },
  settings: { s: gear() },
  clock: { s: ['M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0', 'M12 7v5l3 2'] },
  copy: { s: ['M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z', 'M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2'] },
  share: { s: ['M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5', 'M12 15V4', 'M8 8l4-4 4 4'] },
  retry: { s: ['M19.5 12a7.5 7.5 0 1 1-2.2-5.3', 'M18.5 3.5v4h-4'] },
  check: { s: ['M5 12.5l4.5 4.5L19 7.5'] },
  undo: { s: ['M9 14L4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3'] },
  compact: { s: ['M4 4l6 6', 'M10 5v5H5', 'M20 20l-6-6', 'M14 19v-5h5'] },
  pause: { s: ['M9 5v14', 'M15 5v14'], w: 2.25 },
  play: { s: ['M8 5.5v13l11-6.5z'] },
  summary: { s: ['M4 6h16', 'M4 12h16', 'M4 18h10'] },
  calendar: { s: ['M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z', 'M3 10h18', 'M8 3v4', 'M16 3v4'] },
  bell: { s: ['M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z', 'M10 21h4'] },
  key: { s: ['M4 15a4 4 0 1 0 8 0a4 4 0 1 0-8 0', 'M11 12l9-9', 'M17 6l3 3', 'M14 9l2 2'] },
  phone: { s: ['M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2z'] },
  logout: { s: ['M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4', 'M9 12h11', 'M16 8l4 4-4 4'] },
  trash: { s: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13', 'M10 11v5', 'M14 11v5'] },
  link: { s: ['M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1', 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'] },
  warn: { s: ['M12 4l9 16H3z', 'M12 10v4'], f: [dot(12, 17.2, 1)] },
  terminal: { s: ['M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z', 'M7.5 9l3 3-3 3', 'M12.5 15h4'] },
  payment: { s: ['M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z', 'M3 10h18', 'M7 15h4'] },
  shield: { s: ['M12 3l7.5 2.8v5.7c0 4.6-3.2 8-7.5 9.5-4.3-1.5-7.5-4.9-7.5-9.5V5.8z'] },
};
const MARK = ['M5 17h23a6 6 0 1 0-6-6', 'M5 26h33a6 6 0 1 1-6 6', 'M5 35h14a4.5 4.5 0 1 1-4.5 4.5'];
// ICONS-END

/** An outline icon on a 24 grid, stroke 1.75 (filled for stop). */
export const Icon = ({ name, size = 24, color = c.text }: { name: IconName; size?: number; color?: string }) => {
  const sh = (SHAPES as Record<string, { s: string[]; f?: string[]; w?: number }>)[name];
  return (
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden aria-hidden style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={sh.w ?? 1.75} strokeLinecap="round" strokeLinejoin="round">
        {sh.s.map((d) => <Path key={d} d={d} />)}
        {sh.f?.map((d) => <Path key={d} d={d} fill={color} stroke={name === 'stop' ? color : 'none'} strokeWidth={name === 'stop' ? 1.5 : 0} />)}
      </Svg>
    </View>
  );
};

/** zephyr's mark: three flowing strokes of moving air, accent → violet. */
export const Mark = ({ size = 40 }: { size?: number }) => {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden aria-hidden style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox="0 0 48 48" fill="none">
        <Defs>
          <LinearGradient id={id} gradientUnits="userSpaceOnUse" x1="4" y1="0" x2="44" y2="0">
            <Stop offset="0" stopColor={c.accent} />
            <Stop offset="1" stopColor={c.violet} />
          </LinearGradient>
        </Defs>
        {MARK.map((d) => <Path key={d} d={d} stroke={`url(#${id})`} strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round" />)}
      </Svg>
    </View>
  );
};

/**
 * The empty state's floor glow: the lower 55% of its parent stays black to 62%, then ramps to deep
 * indigo (c.glow, measured from the reference), with a faint accent bloom bottom-left so it reads blue
 * to violet, and a violet bloom where the composer sits so its glass lifts off the floor.
 */
export const Glow = () => {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const stops = [0, 0.4, 0.62, 0.75, 0.88, 1]; // eased: black for the first 40%, as the reference
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden aria-hidden style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: '55%' }}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={`${id}v`} x1="0" y1="0" x2="0" y2="1">
            {stops.map((o, i) => <Stop key={o} offset={o} stopColor={c.glow[i]} />)}
          </LinearGradient>
          <RadialGradient id={`${id}a`} cx="15%" cy="100%" rx="70%" ry="40%" fx="15%" fy="100%">
            <Stop offset="0" stopColor={c.accent} stopOpacity={0.06} />
            <Stop offset="1" stopColor={c.accent} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id={`${id}b`} cx="50%" cy="86%" rx="62%" ry="18%" fx="50%" fy="86%">
            <Stop offset="0" stopColor={c.violet} stopOpacity={0.22} />
            <Stop offset="1" stopColor={c.violet} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id}v)`} />
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id}a)`} />
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id}b)`} />
      </Svg>
    </View>
  );
};

/** A count on a small pill, as on the approvals button. */
export const Badge = ({ n }: { n: number }) =>
  n > 0 ? (
    <View importantForAccessibility="no-hide-descendants" style={{ minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, backgroundColor: c.warn, justifyContent: 'center', alignItems: 'center' }}>
      <Text style={[type.micro, { color: c.onAccent }]}>{n > 99 ? '99+' : String(n)}</Text>
    </View>
  ) : null;

// The first pass's names, kept so screens not yet moved to <Icon> still build.
export const MenuIcon = ({ color = c.text }: { color?: string }) => <Icon name="menu" color={color} />;
export const PlusIcon = ({ color = c.text, size = 18 }: { color?: string; size?: number }) => <Icon name="plus" color={color} size={size} />;
export const CloseIcon = ({ color = c.text, size = 18 }: { color?: string; size?: number }) => <Icon name="close" color={color} size={size} />;
export const StopIcon = ({ color = c.onAccent }: { color?: string }) => <Icon name="stop" color={color} size={16} />;
export const SendIcon = ({ color = c.onAccent }: { color?: string }) => <Icon name="send" color={color} size={22} />;
