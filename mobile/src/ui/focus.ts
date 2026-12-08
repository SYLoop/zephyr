// The keyboard focus ring, apart from kit.tsx so Menu.tsx (which kit imports) can use it too.
import { Platform, ViewStyle } from 'react-native';
import { c } from '../theme';

// Keyboard focus only: the ring shows after Tab (or a menu's arrow keys), not after a tap or click (web; native has its own).
let keys = false;
const NAV = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);
if (Platform.OS === 'web' && typeof window !== 'undefined') {
  const mark = (on: boolean) => { keys = on; document.documentElement.toggleAttribute('data-keys', on); };
  window.addEventListener('keydown', (e) => { if (NAV.has(e.key)) mark(true); }, true);
  window.addEventListener('pointerdown', () => mark(false), true);
  // No browser outline anywhere: Chrome draws one on script focus (cold start, a sheet's first row, the
  // opener after Escape). Controls draw `ring` themselves; any that does not gets the same ring after a
  // navigation key. :where() keeps both rules under every style of react-native-web's.
  const css = document.createElement('style');
  css.textContent = `:where(:focus){outline:none}:where(html[data-keys]) :where(:focus-visible){outline:2px solid ${c.focus};outline-offset:2px}`;
  document.head.appendChild(css);
}
type St = { pressed: boolean; focused?: boolean; hovered?: boolean };
/**
 * The focus ring for a Pressable's style callback (web keyboard focus). `inset` draws it inside the
 * control's edge (and its rounded corners), for one inside a clipping parent: a Group's row, a Pill's half.
 */
export const ring = (st: St, inset = false): ViewStyle | null =>
  st.focused && keys ? ({ outlineStyle: 'solid', outlineWidth: 2, outlineColor: c.focus, outlineOffset: inset ? -2 : 2 } as ViewStyle) : null;
