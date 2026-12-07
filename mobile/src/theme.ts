// A black, chat-first layout (top bar, full-screen drawer, pill composer) around zephyr's own
// blue-to-violet accent. DESIGN-UI.md says where each token is used.
export const c = {
  bg: '#000000',
  panel: '#1e1f20', // composer, user bubbles, cards, round top-bar buttons
  raised: '#2a2b2d', // the drawer's current entry, pressed rows
  drawer: '#000000',
  line: '#3c4043',
  text: '#e3e3e3',
  muted: '#a8abaf',
  accent: '#7cc4ff',
  violet: '#8b7cf6', // the second stop of the mark's and the glow's gradient
  warn: '#ffb86b',
  danger: '#ff8a80',
  onAccent: '#06121c',
  scrim: 'rgba(0,0,0,0.6)',
};
export const radius = { pill: 28, card: 20, bubble: 22 };
// System fonts (SF Pro, Roboto); sizes and weights as in the reference screens.
export const type = {
  greeting: { fontSize: 34, fontWeight: '300' as const, lineHeight: 42, letterSpacing: -0.3 },
  title: { fontSize: 20, fontWeight: '500' as const },
  body: { fontSize: 17, lineHeight: 26 },
  h1: { fontSize: 22, fontWeight: '600' as const, lineHeight: 30 },
  h2: { fontSize: 19, fontWeight: '600' as const, lineHeight: 27 },
  small: { fontSize: 14, lineHeight: 20 },
  caption: { fontSize: 13, lineHeight: 18 },
};
export const mono = 'monospace';
export const TARGET = 48; // minimum tap target, dp
