// zephyr's design tokens (DESIGN-UI.md "Tokens" is the table; change both together).
// Black, chat-first, one UI face (Figtree, OFL) over the system's for Korean and other scripts.
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import * as Font from 'expo-font';
import { Asset } from 'expo-asset';
// Per-weight paths, so only these four faces are bundled (the package root pulls in all fourteen).
import { Figtree_400Regular } from '@expo-google-fonts/figtree/400Regular';
import { Figtree_500Medium } from '@expo-google-fonts/figtree/500Medium';
import { Figtree_600SemiBold } from '@expo-google-fonts/figtree/600SemiBold';
import { Figtree_700Bold } from '@expo-google-fonts/figtree/700Bold';

export const c = {
  // surfaces, darkest to lightest
  bg: '#000000',
  sunken: '#141414', // the drawer's New chat pill, inline code, quiet fills
  panel: '#1f1f1f', // composer, round bar buttons, bubbles, cards, sheets
  raised: '#2a2a2a', // menus, a selected or pressed row on panel
  pressed: '#333333', // pressed on raised
  drawer: '#000000',
  // text: three levels (AA on every surface above: 16:1, 6:1, decorative only)
  strong: '#ffffff', // titles, the action row's icons
  text: '#e3e3e3', // body
  muted: '#9e9e9e', // secondary text, section headings, placeholders (6.1:1 on panel)
  faint: '#6e6e6e', // disabled glyphs and hairline icons only, never text you must read
  // lines
  line: '#2e2e2e', // dividers inside a panel group
  rim: 'rgba(255,255,255,0.08)', // the 1 dp edge of a floating pill
  rimTop: 'rgba(255,255,255,0.16)', // its lit top edge
  hover: 'rgba(255,255,255,0.08)', // white 8%: a bare control's pressed disc, ghost pressed, glass fill
  // zephyr's accent: blue to violet
  accent: '#7cc4ff',
  violet: '#8b7cf6',
  onAccent: '#06121c', // ink on accent fills (10:1)
  accentSoft: 'rgba(124,196,255,0.14)', // a selected row, a focused field's wash
  selected: 'rgba(124,196,255,0.09)', // the drawer's current screen: a softer wash than New chat's filled pill
  focus: 'rgba(124,196,255,0.7)', // the keyboard focus ring
  // states
  warn: '#ffb86b',
  warnSoft: 'rgba(255,184,107,0.14)',
  danger: '#ff8a80',
  dangerSoft: 'rgba(255,138,128,0.14)',
  scrim: 'rgba(0,0,0,0.6)',
  // the empty state's floor glow, top to bottom (measured from the reference, nudged to zephyr's violet)
  glow: ['#000000', '#03030a', '#121032', '#201b55', '#262164', '#25205f'], // at 0 .4 .62 .75 .88 1 (Glow)
  glass: 'rgba(96,88,200,0.5)', // the composer over the glow: a step brighter than the glow behind it (#46419e over it)
  glassRim: 'rgba(150,140,255,0.45)',
  glassRimTop: 'rgba(190,182,255,0.6)', // its lit top edge
  glassInk: '#cdc8f6', // placeholder and secondary text on glass (5:1 on it)
  glassOff: 'rgba(255,255,255,0.12)', // a disabled button's fill on glass (the send button before there is text)
  dim: '#141414', // a done or stale panel's fill: dim the panel, never its text
};

/** One family, weights chosen by name; never set fontWeight on its own (see font()). */
export type Weight = '400' | '500' | '600' | '700';
const FACES: Record<Weight, number> = { '400': Figtree_400Regular, '500': Figtree_500Medium, '600': Figtree_600SemiBold, '700': Figtree_700Bold };
const NATIVE: Record<Weight, string> = { '400': 'Figtree_400Regular', '500': 'Figtree_500Medium', '600': 'Figtree_600SemiBold', '700': 'Figtree_700Bold' };
// The web build declares each weight under one family, so Korean (system fallback) gets the same weight.
const WEB_FAMILY = 'Figtree, system-ui, -apple-system, "Segoe UI", Roboto, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';

/** The face for a weight: on native a family per weight, on the web one family with fontWeight. */
export const font = (w: Weight = '400') =>
  Platform.OS === 'web' ? { fontFamily: WEB_FAMILY, fontWeight: w } : { fontFamily: NATIVE[w] };

async function loadWeb() {
  const css = (Object.keys(FACES) as Weight[])
    .map((w) => `@font-face{font-family:Figtree;font-weight:${w};font-style:normal;font-display:swap;src:url(${Asset.fromModule(FACES[w]).uri}) format('truetype')}`)
    .join('\n');
  const el = document.createElement('style');
  el.textContent = css;
  document.head.appendChild(el);
  await Promise.all((Object.keys(FACES) as Weight[]).map((w) => document.fonts.load(`${w} 16px Figtree`)));
}

/** True once the face is ready. The web build gives up after 1.5 s and shows the fallback stack. */
export function useAppFonts(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    if (Platform.OS === 'web') t = setTimeout(() => setReady(true), 1500);
    const p = Platform.OS === 'web'
      ? loadWeb()
      : Font.loadAsync(Object.fromEntries((Object.keys(FACES) as Weight[]).map((w) => [NATIVE[w], FACES[w]])));
    p.catch(() => null).finally(() => { clearTimeout(t); setReady(true); });
    return () => clearTimeout(t);
  }, []);
  return ready;
}

// Type scale. Sizes in dp; line heights fixed so mixed Latin and Hangul lines keep one rhythm.
export const type = {
  display: { ...font('400'), fontSize: 30, lineHeight: 36, letterSpacing: -0.6 }, // the empty state's greeting
  headline: { ...font('600'), fontSize: 22, lineHeight: 28, letterSpacing: -0.3 }, // a sheet's subject, Markdown h1
  title: { ...font('500'), fontSize: 18, lineHeight: 24, letterSpacing: -0.2 }, // top bar, drawer, sheet titles
  h2: { ...font('600'), fontSize: 19, lineHeight: 26, letterSpacing: -0.2 }, // Markdown h2
  h3: { ...font('600'), fontSize: 17, lineHeight: 25 }, // Markdown h3
  body: { ...font('400'), fontSize: 17, lineHeight: 26 }, // bubbles, the composer
  reply: { ...font('400'), fontSize: 17, lineHeight: 24 }, // agent replies: the reference's denser rhythm, Latin and Hangul alike
  row: { ...font('400'), fontSize: 16, lineHeight: 22 }, // list rows, drawer entries, suggestions, menu items
  label: { ...font('500'), fontSize: 16, lineHeight: 20 }, // buttons
  section: { ...font('500'), fontSize: 14, lineHeight: 20, letterSpacing: 0.1 }, // section headings (muted)
  small: { ...font('400'), fontSize: 14, lineHeight: 20 }, // notices, helper text, row subtitles
  caption: { ...font('400'), fontSize: 13, lineHeight: 18, letterSpacing: 0.1 }, // status line, tool lines, times
  micro: { ...font('600'), fontSize: 11, lineHeight: 14, letterSpacing: 0.2 }, // badges
  // kept for callers of the v2 names
  greeting: { ...font('400'), fontSize: 30, lineHeight: 36, letterSpacing: -0.6 },
  h1: { ...font('600'), fontSize: 22, lineHeight: 28, letterSpacing: -0.3 },
};
/** Line breaking for shown text: Korean breaks between words, not inside one (web keep-all, iOS hangul-word); a long unbroken run still wraps. */
export const wraps = Platform.OS === 'web' ? ({ wordBreak: 'keep-all', overflowWrap: 'anywhere' } as object) : null;
export const hangul = { lineBreakStrategyIOS: 'hangul-word' as const };
export const mono = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' });

/** 4 dp grid. gutter: text and cards from the screen edge; bar: the top bar's buttons from the edge. */
export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, x3: 32, x4: 40, x5: 48, gutter: 20, bar: 16 };
export const radius = { xs: 6, sm: 10, md: 14, card: 20, sheet: 28, bubble: 22, pill: 999 };
// bar: the top bar's glyphs; row: drawer, menu, list and action rows; suggestion: the empty state's suggestions.
export const icon = { xs: 14, sm: 18, md: 20, lg: 22, xl: 24, row: 22, bar: 26, suggestion: 26, stroke: 1.75 };
export const motion = { press: 120, fast: 150, base: 200, sheet: 250, slow: 350 };
// Shadows: RN's props (iOS and web); elevation for Android.
export const elevation = {
  float: { shadowColor: '#000', shadowOpacity: 0.45, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 6 }, // composer, jump button
  menu: { shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 28, shadowOffset: { width: 0, height: 12 }, elevation: 8 }, // popovers: soft and wide, never a hard edge
  sheet: { shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 32, shadowOffset: { width: 0, height: -8 }, elevation: 16 }, // bottom sheets
  bloom: { shadowColor: '#7a6cff', shadowOpacity: 0.45, shadowRadius: 28, shadowOffset: { width: 0, height: 0 }, elevation: 0 }, // the composer on the glow (iOS, web)
};
export const TARGET = 48; // minimum tap target, dp (44 for the top bar's round buttons)
export const BAR = 56; // the top bar's height
