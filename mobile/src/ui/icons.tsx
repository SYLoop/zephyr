// The app's icons. INTERFACE ONLY so far: the drawings are placeholders that the icon pass
// replaces with outline SVG icons (react-native-svg), keeping every export and prop below.
// Each icon is decorative: the Pressable around it carries the accessibility label.
import React from 'react';
import { Text, View } from 'react-native';
import { c } from '../theme';

export type IconName =
  | 'menu' | 'close' | 'plus' | 'edit' | 'more' | 'chevronDown' | 'chevronRight'
  | 'send' | 'stop'
  | 'chat' | 'approvals' | 'activity' | 'settings' | 'clock'
  | 'copy' | 'share' | 'retry' | 'check' | 'undo' | 'compact' | 'pause' | 'play'
  | 'summary' | 'calendar' | 'bell' | 'key' | 'phone' | 'logout' | 'trash' | 'link' | 'warn';

/** An outline icon on a 24 grid, stroke ~1.75 scaled with size. */
export const Icon = ({ name, size = 24, color = c.text }: { name: IconName; size?: number; color?: string }) => (
  <View importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, borderRadius: size / 2, borderWidth: 1.5, borderColor: color }} />
);

/** zephyr's mark: a gradient (accent → violet) emblem of moving air, for the greeting, drawer and setup. */
export const Mark = ({ size = 40 }: { size?: number }) => (
  <View importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, borderRadius: size * 0.3, backgroundColor: c.accent, justifyContent: 'center', alignItems: 'center' }}>
    <Text style={{ color: c.onAccent, fontWeight: '800', fontSize: size * 0.55 }}>z</Text>
  </View>
);

/** A soft accent→violet glow rising from the bottom edge, behind the empty chat (absolute-fill it). */
export const Glow = ({ height = 360 }: { height?: number }) => (
  <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height }} />
);

/** A count on a small pill, as on the approvals button. */
export const Badge = ({ n }: { n: number }) =>
  n > 0 ? (
    <View importantForAccessibility="no-hide-descendants" style={{ minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, backgroundColor: c.warn, justifyContent: 'center', alignItems: 'center' }}>
      <Text style={{ color: c.onAccent, fontSize: 12, fontWeight: '700' }}>{n > 99 ? '99+' : String(n)}</Text>
    </View>
  ) : null;

// The first pass's names, kept so screens not yet moved to <Icon> still build.
export const MenuIcon = ({ color = c.text }: { color?: string }) => <Icon name="menu" color={color} />;
export const PlusIcon = ({ color = c.text, size = 18 }: { color?: string; size?: number }) => <Icon name="plus" color={color} size={size} />;
export const CloseIcon = ({ color = c.text, size = 18 }: { color?: string; size?: number }) => <Icon name="close" color={color} size={size} />;
export const StopIcon = ({ color = c.onAccent }: { color?: string }) => <Icon name="stop" color={color} size={16} />;
export const SendIcon = ({ color = c.onAccent }: { color?: string }) => <Icon name="send" color={color} size={22} />;
