// Icons drawn with Views, so the app needs no icon font. Each is decorative: the Pressable
// around it carries the accessibility label.
import React from 'react';
import { Text, View } from 'react-native';
import { c } from '../theme';

const bar = (w: number, color: string, extra?: object) => ({ width: w, height: 2, borderRadius: 1, backgroundColor: color, ...extra });

export const MenuIcon = ({ color = c.text }: { color?: string }) => (
  <View importantForAccessibility="no-hide-descendants" style={{ gap: 5 }}>
    <View style={bar(20, color)} />
    <View style={bar(20, color)} />
  </View>
);

export const PlusIcon = ({ color = c.text, size = 18 }: { color?: string; size?: number }) => (
  <View importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, justifyContent: 'center', alignItems: 'center' }}>
    <View style={bar(size, color, { position: 'absolute' })} />
    <View style={bar(size, color, { position: 'absolute', transform: [{ rotate: '90deg' }] })} />
  </View>
);

export const CloseIcon = ({ color = c.text, size = 18 }: { color?: string; size?: number }) => (
  <View importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, justifyContent: 'center', alignItems: 'center', transform: [{ rotate: '45deg' }] }}>
    <View style={bar(size, color, { position: 'absolute' })} />
    <View style={bar(size, color, { position: 'absolute', transform: [{ rotate: '90deg' }] })} />
  </View>
);

export const StopIcon = ({ color = c.onAccent }: { color?: string }) => (
  <View importantForAccessibility="no-hide-descendants" style={{ width: 12, height: 12, borderRadius: 2, backgroundColor: color }} />
);

export const SendIcon = ({ color = c.onAccent }: { color?: string }) => (
  <Text importantForAccessibility="no-hide-descendants" style={{ color, fontSize: 20, fontWeight: '700', lineHeight: 22 }}>↑</Text>
);

/** zephyr's mark: a rounded square with a z, for the greeting and the drawer. */
export const Mark = ({ size = 40 }: { size?: number }) => (
  <View
    importantForAccessibility="no-hide-descendants"
    style={{ width: size, height: size, borderRadius: size * 0.3, backgroundColor: c.accent, justifyContent: 'center', alignItems: 'center' }}
  >
    <Text style={{ color: c.onAccent, fontWeight: '800', fontSize: size * 0.55, lineHeight: size * 0.7 }}>z</Text>
  </View>
);

/** A count on a small pill, as on the approvals button. */
export const Badge = ({ n }: { n: number }) =>
  n > 0 ? (
    <View importantForAccessibility="no-hide-descendants" style={{ minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, backgroundColor: c.warn, justifyContent: 'center', alignItems: 'center' }}>
      <Text style={{ color: c.onAccent, fontSize: 12, fontWeight: '700' }}>{n > 99 ? '99+' : String(n)}</Text>
    </View>
  ) : null;
