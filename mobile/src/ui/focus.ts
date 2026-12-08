// The keyboard focus ring, apart from kit.tsx so Menu.tsx (which kit imports) can use it too.
import { Platform, ViewStyle } from 'react-native';
import { c } from '../theme';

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
