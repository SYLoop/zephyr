# The phone app's layout (v3)

The single source of truth for how the app looks. Tokens live in `src/theme.ts`, controls in
`src/ui/kit.tsx`, icons in `src/ui/icons.tsx`; this file says how they are used, screen by screen,
with numbers. A change of look changes this file in the same step.

The owner's reference is Gemini's iPhone app (`/tmp/claude-0/s/013560271446/scratchpad/ref/gemini-{empty,reply,drawer}.png`,
1186 px wide, read at 3 px per pt; open them). Match its rhythm, type, spacing and polish, never
its branding: zephyr keeps its wind `Mark`, its blue-to-violet accent and its own words. Never use
another product's name or logo, the four-point sparkle, or Google Sans.

All numbers are dp (= CSS px in the web build, = pt on iOS). The test viewport is 412 wide; layouts
must also hold at 360 and 390 (the flow test checks both for horizontal overflow).

## 1. What the reference measures (3 px = 1 pt)

| Region | Reference | zephyr v3 |
| --- | --- | --- |
| Side inset of top-bar buttons | 17.7 | 16 (`space.bar`) |
| Top-bar round button | 40 circle, fill `#1f1f1f`, 1 px rim lit at the top (`#585858` → `#2a2a2a`) | 44 (target), same fill and rim |
| Top-bar paired pill (edit, more) | 93 × 40 | 88 × 44 (two 44 × 44 halves) |
| Title | ~16.5 regular, white, then the model in `#8e8e90` | 18/24 medium `c.strong`, model 400 `c.muted` |
| Text gutter (reply, lists, headings) | 22 left, ~24 right | 20 both (`space.gutter`) |
| Hero (greeting) | cap 21 → ~29.5 regular, `#e0e0e0`, one line, centre at 41% of the screen | `type.display` 30/36, 400, −0.6, `c.text` |
| Mark above the hero | 33 tall, 19 above the hero's cap | `Mark` 40, gap 16 |
| Suggestion rows | pitch 39.5, icon 22 at x 36, text 16 at x 75 | pitch 44, icon 22 at x 28, gap 16, `type.row` |
| Composer | 65 tall, radius 32.5, inset 28, fill `#1f1f1f`, 1 px rim lit top and bottom, soft shadow; placeholder 17 `#9b9b9b` at 24 from its edge | 64, radius 32, inset 20, `c.panel` + rim + `elevation.float`; text 17 at 22 |
| Send button | 36 circle, 14 from the composer's right edge | 44 circle, 10 from the right edge, accent→violet gradient |
| Floor glow | black to 50% of the height, then `#0b0a1e` (66%) `#151339` (81%) `#221e5a` (90%) `#262163` (100%); a touch brighter at the right | `c.glow` stops 0 / .4 / .62 / .75 / .88 / 1 over the lower 55% (black for its first 40%), a faint accent bloom bottom-left and a violet bloom behind the composer |
| Composer over the glow | tinted `#46419e`, lit rim `#7b74dc` | `c.glass` (a step brighter than the glow behind it) + `c.glassRim`/`c.glassRimTop`, `elevation.bloom`; placeholder `c.glassInk` |
| Reply body | Latin cap 13 (~18), line pitch 21.7 (Hangul) | `type.reply` 17/24 |
| Paragraph gap / list item gap | +11.7 / +8.3 over the line pitch | 14 / 8 |
| List bullet | 8 hollow ring, 1.2 stroke, at +3 from the text edge; text indent 36 | 7 ring, 1.5 stroke, at +3; indent 28 |
| Heading in a reply | ~19 semibold | `type.h2` 19/26 600 `c.strong` |
| Links | text colour, dotted underline | `c.accent`, dotted underline (zephyr's accent) |
| Action row | 18 glyphs, white, pitch 39.5, first glyph on the text edge, 28 below the last line | 22 glyphs `c.strong`, 44 buttons (pitch 44), first glyph's ink on the text edge (row margin −14), 4 below the block |
| Disclaimer | 13, `#8f8f8f`, under the reply | `type.caption` 12/16 `c.muted`, under the composer |
| Drawer title | ~19 medium at x 18.7 | `type.title` at x 20 |
| Drawer New chat pill | 39 tall, inset 7 each side, fill `#141414` | 48, inset 8, `c.sunken` |
| Drawer rows | pitch 39.5, icon ~20 at x 24, text 16 at x 58 | 48, icon 22 at x 24, text at x 60 |
| Drawer section heading | ~15.5 regular `#8d8d8d` at x 22.7, 54 below the last row's centre | `type.section` `c.muted` at x 24, 24 above |
| Drawer list rows (no icon) | 16 text at x 22, pitch 39.6 | 44, `type.row`, x 24 |
| Drawer footer | 36 avatar with a blue 2 ring, name 16, plan 13 muted, gear 22 bare | 36 avatar, 2 ring `c.accent`, host `type.row`, status caption; gear `IconButton` plain |
| Body text / muted / section colours | `#e3e3e3` / `#8e8e8e` / `#8d8d8d` | `c.text` / `c.muted #9e9e9e` (AA on `c.raised`) |

## 2. Tokens (`src/theme.ts`)

### Colour

| Token | Value | Use |
| --- | --- | --- |
| `c.bg` | `#000000` | every screen, the drawer (`c.drawer`) |
| `c.sunken` | `#141414` | drawer New chat pill, quiet fills |
| `c.panel` | `#1f1f1f` | composer, round bar buttons, user bubbles, cards, groups, sheets |
| `c.raised` | `#2a2a2a` | popover menus, pressed row on panel, selected row |
| `c.pressed` | `#333333` | pressed row on raised |
| `c.strong` | `#ffffff` | titles, headings, bold in replies, action-row glyphs (21:1) |
| `c.text` | `#e3e3e3` | body (12.8:1 on panel) |
| `c.muted` | `#9e9e9e` | secondary text, section headings, placeholders, times (6.2:1 on panel, 5.4:1 on raised) |
| `c.faint` | `#6e6e6e` | disabled glyphs, the idle status dot; never text that must be read |
| `c.line` | `#2e2e2e` | dividers inside a group |
| `c.rim` / `c.rimTop` | white 8% / 16% | the 1 dp edge of floating pills; the top edge is lit |
| `c.hover` | white 8% | a bare icon's pressed disc, ghost pressed, glass fill |
| `c.accent` | `#7cc4ff` | links, selection, focus, the send gradient's start (8.8:1 on panel) |
| `c.violet` | `#8b7cf6` | the mark's and the send gradient's end |
| `c.onAccent` | `#06121c` | ink on accent fills (10:1) |
| `c.accentSoft` | accent 14% | selected rows |
| `c.selected` | accent 9% | the drawer's current entry: softer than New chat's filled pill |
| `c.focus` | accent 70% | keyboard focus ring, a focused field's rim |
| `c.warn` / `c.warnSoft` | `#ffb86b` / 14% | offline, paused, expiring soon, badges |
| `c.danger` / `c.dangerSoft` | `#ff8a80` / 14% | Deny, Forget this phone |
| `c.scrim` | black 60% | behind sheets |
| `c.glow` | `#000000 #03030a #121032 #201b55 #262164 #25205f` | the empty state's floor glow, top → bottom (`Glow`'s six stops) |
| `c.glass` / `c.glassRim` / `c.glassRimTop` | `rgba(96,88,200,.5)` / `rgba(150,140,255,.45)` / `rgba(190,182,255,.6)` | the composer while the glow shows: brighter than the glow behind it |
| `c.glassInk` | `#cdc8f6` | placeholder and secondary text on glass (5:1) |
| `c.glassOff` | white 12% | a disabled button's fill on glass (send before there is text); the focused glass composer takes `glassFocus` (kit: a 2 dp `c.focus` rim) |
| `c.dim` | `#141414` | a done or stale panel's fill (`Group dim`, `s.dim`): dim the panel, never its text |

Accent gradient: `c.accent` → `c.violet`, top-left to bottom-right (the send button, the primary `Button`, the `Mark`).

### Type

One face: **Figtree** (OFL, `@expo-google-fonts/figtree`, weights 400/500/600/700 only). Korean
and every other script fall back to the system face (Apple SD Gothic Neo, Noto Sans KR); on the web
the four weights are declared under one family so the fallback takes the same weight. Use
`font(w)` for a weight, never a bare `fontWeight` (on native it would fake-bold the regular face).
Code is `mono` (Menlo / monospace / ui-monospace).
Replies, your messages and notices keep a Korean word whole when wrapping (`Markdown.tsx` `wraps`
and `hangul`: web `word-break: keep-all` with `overflow-wrap: anywhere` so a long unbroken run still
wraps; iOS `hangul-word`), and a hyphenated token up to 24 characters (`INV-2207`, `test-model`)
never splits at its hyphen (`unbroken`: `white-space: nowrap` on the web, a no-break hyphen native).

| Token | Size / line | Weight | Tracking | Use |
| --- | --- | --- | --- | --- |
| `display` | 30 / 36 | 400 | −0.6 | empty-state greeting, setup wordmark |
| `headline` | 22 / 28 | 600 | −0.3 | approval subject, Markdown h1 |
| `title` | 18 / 24 | 500 | −0.2 | top bar, drawer title, sheet titles |
| `h2` | 19 / 26 | 600 | −0.2 | Markdown h2 |
| `h3` | 17 / 25 | 600 | 0 | Markdown h3 |
| `body` | 17 / 26 | 400 | 0 | bubbles, composer |
| `reply` | 17 / 24 | 400 | 0 | agent replies (the reference's denser rhythm, Latin and Hangul alike) |
| `row` | 16 / 22 | 400 | 0 | list rows, drawer, suggestions, menu and sheet rows, fields |
| `label` | 16 / 20 | 500 | 0 | buttons (primary: 600) |
| `section` | 14 / 20 | 500 | +0.1 | section headings, always `c.muted` |
| `small` | 14 / 20 | 400 | 0 | notices, helper text, row subtitles |
| `caption` | 13 / 18 | 400 | +0.1 | status line, tool lines, times, chips |
| `micro` | 11 / 14 | 600 | +0.2 | badges, the `paused` tag |

`type.greeting` and `type.h1` remain as aliases of `display` and `headline`.

### Space, radius, icons, elevation, motion

- `space`: 2 4 8 12 16 20 24 32 40 48 (`xxs`…`x5`); `gutter` 20 (text and cards from the edge),
  `bar` 16 (top-bar buttons from the edge). `BAR` = 56 (top bar height). `TARGET` = 48 (44 allowed
  for the top bar's round buttons, action-row buttons and chips).
- `radius`: `xs` 6, `sm` 10, `md` 14 (code blocks, fields, tables), `card` 20 (groups, cards,
  popovers), `bubble` 22 (user bubble; its top-right corner 6), `sheet` 28 (sheet top corners),
  `pill` 999.
- `icon`: sizes `xs` 14 (tool line, chips), `sm` 18 (chevrons, small buttons), `md` 20 (buttons),
  `row` 22 (drawer, menu, list and action rows, send), `bar` 26 (top bar), `suggestion` 26 (the
  empty state's suggestions); outline on a 24 grid, stroke 1.75, round caps and joins. Targets stay 44+.
- `elevation`: `float` (y 6, blur 16, 45%: composer outside the glow, Jump to latest), `menu` (y 12,
  blur 28, 50%: popovers, soft and wide), `sheet` (y −8, blur 32, 50%), `bloom` (violet `#7a6cff`, blur 28, 45%, no
  offset: the composer on the glow; iOS and web). Floating pills also carry the 1 dp rim.
- `motion`: press 120, fast 150 (menus), base 200 (drawer), sheet 250, slow 350; ease-out. With reduced
  motion (`ui/motion.ts` `useReducedMotion`: the OS setting, `prefers-reduced-motion` on the web) the
  menu's scale, the sheets' and the drawer's slides become a 150 fade and loops hold still. Pressed
  states change the fill one surface step (panel → raised → pressed) or, for bare icons, add a
  white 8% disc (`c.hover`); opacity 0.6 only on borderless text links and suggestion rows.

## 3. Components (`src/ui/kit.tsx`)

States everywhere: **default**; **pressed** (fill one step up, as above); **focused** (web keyboard
focus only, after Tab or arrow keys: a 2 dp `c.focus` outline offset 2, `ring(st)`; `ring(st, true)`
draws it inset (offset −2) for a control inside a clipping parent, as `Row` and `SheetRow` do; native uses the OS's. The web never draws the browser's own outline (`focus.ts` adds `:focus{outline:none}`, and the same ring on `:focus-visible` after a navigation key for any control without `ring`), so script focus (cold start, a sheet's first row, the opener after Escape) shows no white box);
**disabled** (opacity 0.4, `accessibilityState.disabled`, no press); **selected** where it applies
(`c.accentSoft` fill, `c.accent` ink).

| Component | Props | Look |
| --- | --- | --- |
| `Button` | `title, onPress, variant: primary \| secondary \| onPanel \| ghost \| danger` (or `primary`/`danger` booleans), `size: md \| sm`, `icon`, `label`, `hint`, `disabled`, `hidden`, `style` | pill; md 48 tall, 22 side padding; sm 44 tall, 16 padding, 15 text. primary: the accent gradient + `c.onAccent` 600 (5.6:1 on its violet end; pressed 85%); secondary `c.panel` (pressed raised); onPanel, for a button inside a `Group`, `c.raised` (pressed `c.pressed`); ghost transparent (pressed `c.hover`); danger `c.dangerSoft` + `c.danger` (pressed 24%). Icon 20 (sm 18) 8 before the text |
| `IconButton` | `name, label, onPress, variant: filled \| plain \| glass \| accent, size = 44, iconSize, color, disabled, selected, current, ref, hint, style` | circle. filled: `c.panel` + rim (top bar, the approval sheet's Close); pressed `c.raised`. plain: bare glyph (action row, drawer gear), pressed `c.hover`. glass: `c.hover`. accent: accent→violet gradient, `c.onAccent` glyph; disabled accent: white 6% + `c.faint` glyph. selected: `c.accentSoft` disc, `c.accent` glyph. `current` for a screen switch outside a tablist (the drawer's gear: `aria-current="page"`); `ref` to move focus to it. Glyph unless `iconSize`: filled `icon.bar` 26, plain/glass/accent `icon.row` 22 (under 44: 20) |
| `Pill` | `children, style` | 44 tall rounded group, `c.panel`, its rim drawn over the halves: holds the top bar's New chat and More options halves (44 × 44 each) |
| `Group` | `children, style, dim` | `c.panel` (`dim`: `c.dim`, text untouched), radius 20, clips; tells each row if it is first/last so it rounds those corners itself; dividers 2 × hairline `c.line` from the text column (`TEXT_INSET` 54 under a row with an `icon`, else 16) to the right edge |
| `Row` | `title, subtitle, icon, iconColor, titleColor, subtitleColor, trailing, chevron, onPress, label, hint, disabled, selected, children` | min 56 (64 with subtitle), padding 12/16, gap 14 (text at `TEXT_INSET` 54); leading icon 22 in a 24 box; title `row`, subtitle `small` muted; chevron 18 muted; pressed/selected `c.raised`; inset focus ring |
| `Heading` | `children, style` | `section` muted, 28 above, 8 below, 16 in (aligns with row text inside a group); a level-2 heading (screen titles are level 1) |
| `Chip` | `label, icon, tone: neutral \| accent \| warn \| danger, onPress, selected, a11yLabel, style` | static: 24 tall, 10 padding, `caption` 500; interactive: 32 tall inside a 44 target. Tones: panel/muted, accentSoft/accent, warnSoft/warn, dangerSoft/danger |
| `TextField` | `label, error, helper`, every `TextInput` prop | visible caption label 6 above; field 52 tall, `c.panel`, radius 14, `row` text, 16 padding; focused: `c.focus` rim and `c.raised` fill; error: `c.warn` rim and the error under it (`small` `c.warn`, polite); `helper` `small` muted under that (both show when both are set), 6 apart; both describe the field (`aria-describedby` on the web, the hint on native, unless the caller sets one) and an error marks it `aria-invalid` |
| `Sheet` | `open, onClose, title, closeLabel, sub, children` | on `Layer` (never a react-native-web `Modal`); `c.scrim`, a tap above closes (`closeLabel`); `c.panel`, top radius 28, `elevation.sheet`; handle 36 × 4 white 20%, 10 from the top; title `title` `c.strong` 24 in; optional `sub` caption; max 75% height; slides up 250 ms (reduced motion: fades in 150); Escape and back close it |
| `SheetRow` | `title, onPress, selected, role: button \| radio, label` | 52 tall, 24 in, `row` text (500 when selected), 22 check `c.accent` at the right; inset focus ring |
| `Note` | `children` | `small` `c.warn`, polite live region; nothing when empty |
| `Muted` | `children, style` | `small` `c.muted` |
| `Divider` (inside `Group` only) | `inset = 16`, `icon` | 2 × hairline `c.line`, inset on the left only (`icon`: `TEXT_INSET`) |
| `ring(state, inset?)` | Pressable style state | the keyboard focus ring (inset: inside the edge and its corners), for custom Pressables; lives in `focus.ts` (so `Menu.tsx` can use it), re-exported by kit |

Also: `Icon`, `Mark`, `Glow`, `Badge` (`icons.tsx`); `Layer`, `useEscape`, `Menu` (`Menu.tsx`:
keep `Layer` there and use it for every overlay on the web build).

## 4. Screens

Each screen ends with a checklist to verify against a screenshot at 412 × 860, 2× (`SHOTS=… npm run
test:ui`). Measure screenshots in CSS px (= dp): divide image px by 2.

### 4.1 Top bar (`Shell.tsx`)

- 56 tall, 16 side insets (12 under 360), items centred vertically, gap 8.
- Left: `IconButton` filled 44 `menu`, label `Open menu`.
- Title block, 16 after the button (the bar's 8 gap + 8 padding; 4 under 360), flexes, clips:
  - chat: a button showing `zephyr` in `title` `c.strong`, then ` MODEL` in 400 `c.muted`, then
    `chevronDown` 16 `c.muted` 2 after; its name is the visible words then `, choose model`
    (`zephyr test-model, choose model`, WCAG 2.5.3). `zephyr` stays from 360 layout units (400
    with the approvals count); narrower, when the whole title does not fit (measured, so it holds at
    150% text), `zephyr` gives way and the model alone shows in `title` `c.strong`. A title that
    still does not fit is clipped under a 24 fade to `c.bg` (no ellipsis, whose leftover space would
    push the chevron away), so the chevron always sits 2 after the last visible glyph. Never narrower than 44, and 44 tall to the touch (laid out as
    its 24 line, the target reaching 10 above and below). A model id shows without its
    `provider/` and its date (`Chat.tsx` `shortModel`: `anthropic/claude-sonnet-4-5-20250929` →
    `claude-sonnet-4-5`), here and in the status.
  - Under it the status line (18), drawn only when there is a run state to tell: a 6 dot
    (`c.accent` working, `c.warn` not connected), 6 gap, `caption` `c.muted` text (`working · 0:12
    · bash`, `not connected`; under 400 layout units the current tool is left out). Idle and
    connected it is not drawn, and the title centres on the buttons. The drawn line is hidden from
    readers; a hidden text beside it holds the whole sentence (`status: idle · MODEL`, `, paused`
    added when paused, `status: not connected` offline), read in order and named the same.
    Offline it says `not connected` and no timer runs (the snapshot is stale). No paused tag: the
    paused bar over the composer says it.
  - A hidden live region says a change of state once (`working`, `idle`, `not connected`,
    `, paused`, `N waiting for approval`) and is emptied after 4 s, so the status is never read twice.
  - other screens: the screen's name in `title` `c.strong`, role header, one line, centred on the
    buttons; a pulsing 8 dot `c.accent` (steady with reduced motion) beside it while the agent works (role `img`, named
    `zephyr is working`).
  - The screen's title takes focus on each new screen and on the first mount (after enrolment); on Chat
    that is a visually hidden level-1 heading `Chat` (the bar shows the model picker instead).
- Right: when approvals wait and the approvals screen is not shown, a compact count: a 28 tall
  `c.warnSoft` pill with a 12 `shield` (left out under 360) 2 before the count in `label` 600 `c.warn`, in a 44 square target laid out as the pill
  alone (it reaches into the gaps beside it, so `zephyr test-model` keeps its room at 412), label
  `Approvals, N waiting`. On chat a `Pill` (New chat `edit` 26 | More options `more`
  26), each half a whole 44 × 44 target with its outer corners rounded and an inset focus ring.
- Narrow (the bar's measured width, divided by the font scale on native): under 300, or under 360
  with the count shown, New chat leaves the bar for the top of More options (a filled 44 `more`
  button stays); under 260 the count rides on the menu button as a `Badge` (label `Open menu, N
  approvals waiting`).
- A 28 tall fade from `c.bg` to transparent under the bar, over the content, takes no touches,
  hidden from screen readers.
- Changing screen (a drawer tab, the count, a push) moves focus to the new screen's title (web:
  keyboard focus, no ring, not a Tab stop; native: screen-reader focus), after the drawer closes.

Checklist: buttons' outer edges at x 16 and x 396; button circles 44 with a visibly lighter top
edge; `zephyr` 18 medium white, model muted 400 on the same baseline; idle shows no status line;
nothing wraps or overlaps at 320, 360 and 412, nor at 150% text, and the page never scrolls sideways.

### 4.2 Chat: empty state (`Chat.tsx`)

- `Glow` fills the lower 55% of the screen behind everything (`c.glow` ramp, black for its first
  40%, a faint accent bloom at 15% / 100% and a violet bloom at 50% / 86% behind the composer). Notices that arrive before the first message sit at the top in a
  short scroll (max 40%), 20 in; `/new`'s own reply is not shown there.
- Centre block (flex, centred, 28 side padding, 40 bottom padding): `Mark` 40, 16 gap, the
  greeting `What should zephyr do?` in `display` `c.text`, centred; one line at 400 and wider, below that
  two even lines (`What should` / `zephyr do?`), never `do?` alone.
- Suggestions: 28 left padding, 20 right, 16 below; rows 48 tall, icon 26 (`icon.suggestion`)
  `c.text`, 16 gap, `row` text at 17 `c.text`. A tap fills the composer and focuses it; it never sends.
- Composer over the glow uses `c.glass` with a `c.glassRim` rim (`c.glassRimTop` on top),
  `elevation.bloom`, placeholder `c.glassInk`.

Checklist: greeting one line at 412, ~30 px cap-to-cap size, centre near 43% of the height; mark
40 wide 16 above; three suggestion rows 48 apart with 26 icons at x 28 and text at x 70; the glow
black above mid-screen and deep indigo (≈ `#28226b`) at the bottom edge; the composer's rim visible
against the glow.

### 4.3 Chat: transcript

- List padding 20 sides, 12 top, 8 bottom; content max 760 wide, centred.
- **User message**: right-aligned bubble, max 85%, `c.panel`, radius 22 with the top-right 6,
  padding 11/18, `body` `c.text`; 8 above, 16 below. When it came from another channel (not
  `web`/`you`), `from <channel>` above it in `caption` muted, 6 above, flush with the bubble's
  right edge. Under the last one: `Edit last message` and `Copy message`, plain 44 buttons (44
  pitch), 22 glyphs `c.muted`, the last glyph on the bubble's right edge (row margin −14), 0 above.
- Speaker cues for screen readers (never seen): `You:`, `Agent:`, `zephyr notice:` before each
  message (web: a hidden element just before the text; native: the text's label).
- **Agent reply** (`Markdown.tsx`), full width, blocks 14 apart:
  - prose `reply` (17/24) `c.text`; **bold** 600 `c.strong`; *italic*; ~~strike~~;
  - headings `headline` / `h2` / `h3` in `c.strong`, 22 above (8 + the gap), 6 below;
  - lists: items 8 apart, marker column 28; level 0 a 6 filled dot, deeper a 7 ring (1.5 stroke
    `c.text`), both about 3 in and centred on the first line; ordered `N.` in `c.muted`, tabular;
  - a reply that ends inside `**bold**` or `` `code` `` (streaming, or stopped) shows the open span
    styled to the end, never its raw marker;
  - inline code: `mono` 15, white 8% fill, radius 4; short spans never break;
  - code block: `c.panel`, radius 14, padding 14/16 (48 on the right for the button), `mono`
    14/21, scrolls sideways; `Copy code` 44 bare circle at 2/2 from the top-right (pressed
    `c.pressed`), check for 1.5 s after copying;
  - links: `c.accent`, dotted underline; a label that is not its URL is followed by
    ` (host)` in `c.muted`;
  - quote: 3 bar `c.raised`, 14 in, `c.muted` text; rule: 1 `c.line`; tables: a light grid, no
    box and no vertical rules: `small` cells 8/12 (the first column's text on the reply's edge),
    header 600 `c.strong` underlined 1 `c.line`, a hairline `c.line` between rows; columns share the reply's width equally (at least 120 each, past that the table
    scrolls sideways), so every row's cells line up.
- **Stopped**: a reply cut short by Stop (`stopReason: aborted`, live or in the history) has
  `Stopped` in `caption` muted 8 under it, above its action row.
- **Action row** under each finished reply: 4 above, 10 below, plain 44 `IconButton`s (44 pitch:
  each a full 44 target, none overlapping)
  with 22 (`icon.row`) `c.strong` glyphs, the first glyph's ink on the text edge (row margin −14:
  11 to the 22 box, 3 more to the ink): `Copy reply` (`check` for 1.5 s after, and a hidden live
  `Copied`), `Share reply`, and on the last reply when idle `Retry`.
- **Tool line**: `activity` 14 `c.muted`, 8 gap, `caption` `c.muted`, 14 below:
  `2 tools · bash ×2`, then ` · 1.2s` when the run ends (` · failed · 1.2s` when a tool failed;
  the word `failed` in `c.warn`).
  Read from the history (a reconnect, after `/undo`), each turn's line is rebuilt from its
  assistant `toolCall` parts and `toolResult` errors, untimed (`2 tools · bash ×2 · failed`).
- **Notices** (the daemon's replies, `markdown.ts` `notice`): 4 above, 16 below; consecutive ones
  are one group, 8 apart. A known short reply is a plain sentence, centred, `caption` `c.muted`:
  `/pause` → `Paused`, `/resume` → `Resumed`, `/model x` → `Model set to x`, `/compact` →
  `Conversation compacted`, `/undo` → `Last exchange undone. Files it changed stay changed (see
  /rollback).`, `/retry` → `Sending your last message again`. Any other one-line reply up to 80
  characters is centred the same in the daemon's words (less `[zephyr] ` and a repeat of the
  command), its first letter capitalised unless it starts with `zephyr` (`Unknown command /foo;
  try /help`); a longer one (`/help`, `/usage`) is shown in full, left-aligned in a `c.sunken`
  panel, radius 14, padding 12/16: the command in `caption` muted, then `small` `c.text`.
  A `Paused` followed directly by `Resumed` (nothing between) changed nothing: neither shows.
- After a reply to `/undo`, `/retry` or `/compact` the app calls `zephyr.subscribe` again and
  redraws the transcript from the history (the undone exchange leaves the screen), then the notice.
- **Typing**: three 6 dots `c.muted`, 6 apart, 26 tall, fading 0.3 ↔ 1 staggered 180 ms; 24 below.
  With reduced motion (the OS setting, `useReducedMotion`; `prefers-reduced-motion` on the web) they hold still at 0.6.
- **Jump to latest**: filled 44 `IconButton` `chevronDown` 20, centred, 16 above the composer,
  `elevation.float`; shown when scrolled up from the end. When a new reply arrived while scrolled
  up it is a 44 tall pill instead, `New reply` (`label` 15) and an 18 chevron, label `New reply,
  jump to latest`. Centred, it stays clear of the action row on the left. After the jump focus goes
  to the composer (web), not lost with the button. The jump never animates on the web, nor with
  reduced motion on native.
- Following: the list follows the end while the owner is there, and always after their own send.
  It scrolls with the ScrollView's own `scrollToEnd` (FlatList's estimates row heights and ran
  short after a tall reply) and turns off the web's scroll anchoring, which scrolled up when a row
  above shrank and read as the owner leaving the end.
- Queued line: a 14 `clock` `c.muted`, 8 gap, `caption` `c.text`, 28 in, one line, above the
  composer: `Queued: <preview>` (`N queued: <preview>` for more).

Checklist: reply text 17/24 at x 20; bold white and heavier in Latin and Hangul alike; top-level bullets
are dots and nested ones rings, centred on line one; the action row's first glyph lines up with the text's left edge;
code block radius 14 with its copy glyph inside the top-right; no row touches the screen edge.

### 4.4 Composer and its states

- Over the transcript's bottom edge, just above the composer (and the queued line or paused bar), a 20 tall fade
  from transparent to `c.bg` (the bar's stops), so text going under is never cut sharp; no touches, hidden from
  screen readers; not on the empty state.
- Wrapper: 20 side padding, 6 top, 8 bottom. Field: min 64, radius 32, 1 rim (`c.rim`, top
  `c.rimTop`), `c.panel`, `elevation.float`; padding 10 vertical, 22 left, 10 right; gap 8.
- Textbox `message`: `body`, grows to 160 then scrolls; placeholder `Ask zephyr` (while busy:
  `Queued after this reply`; offline it stays `Ask zephyr`: the chip and the bar say so, Send is disabled) in `c.muted`
  (`c.glassInk` on the glass). Enter is a newline; Ctrl/⌘+Enter sends (web).
- `Send message`: `IconButton` accent 44 (`send` 22). Disabled (no text or offline): white 6% fill
  (`c.glassOff`, white 12%, on the glass), `c.faint` arrow. With two or more lines the buttons sit at the bottom.
- `Attach a file`: plain `IconButton` 44 (`plus` 22), first of the buttons; disabled offline and while
  a file is going up. It picks files, refuses one over 25 MB, sends each (`session.upload`) and adds its
  `[attached …]` line to the draft, as the web app's File; a failure is a notice naming the file.
- While busy: `Stop the agent` 44 circle `c.strong` with a 14 `c.bg` square, before Send (Send
  shows only when there is text); `Stopping` at 50% while it waits; disabled at 50% while offline.
- Focused: the rim turns accent 45%; on the glass, whose rim is already bright, kit's `glassFocus`
  (a 2 dp `c.focus` rim).
- Over the glow (empty state): `c.glass`, `c.glassRim` (`c.glassRimTop` on top), `elevation.bloom`.
- Under it, centred: `zephyr can make mistakes. It asks before sending or paying.` `caption`
  12/16 `c.muted` (`c.glassInk` over the glow), 8 above; one line from 400 wide, below that
  one sentence per line (no orphan word).

Checklist: composer 64 tall with its edges at x 20 / 392; send circle 44 with 10 to the field's
edge; placeholder starts 23 in; focused rim visible; stop and send side by side while busy with text.

### 4.5 Offline and paused bars

- Offline: a warn `Chip` with the `warn` icon, 32 tall, centred, 4 under the top bar and 4 above
  the transcript, in the flow (it pushes the transcript down, never covers it; role `alert`,
  label `Not connected; trying again`). The bar's fade falls on the chip, so the transcript's top edge under it gets a 20
  fade of its own (`c.bg` to transparent). Send and Stop disabled; the typing dots stop (the
  snapshot's `busy` is stale while offline).
- Paused: above the composer, 20 in, `c.warnSoft`, radius 20, padding 6/6/6/16: `pause` 18
  `c.warn`, `small` `c.warn` `zephyr is paused; messages wait until you resume.`, then a 44 tall
  text button `Resume` (`label` 15 `c.warn`, pressed warn 24%), label `Resume zephyr`; it moves
  focus to the composer (web), as the bar goes.

### 4.6 Drawer (`Shell.tsx`)

Full screen, `c.bg`, slides in from the left in 200 ms (reduced motion: fades in 150); back, Escape and `Close menu` close it. No
conversation list. With the drawer closed, Android back on Approvals, Activity or Settings goes to Chat; on Chat it leaves the app. Modal (see "Overlays" in 4.8): web role `dialog`, label `Menu`, the app behind
inert, focus starts on New chat, Tab cycles inside, and focus returns to `Open menu` on close (or
moves to the new screen's title). Native: `accessibilityViewIsModal`, and the screen behind is
hidden from TalkBack.

- Header: 56 tall; `zephyr` in `title` `c.strong` at x 24; right a filled 44 `Close menu`
  (`close`) at 16 from the edge.
- `New chat`: 44 tall, 8 from each side, radius pill, `c.panel` (pressed `c.raised`), no shadow,
  4 above and below; `edit` 22 at x 24, text `row` at x 60. The drawer's only filled pill.
- Tabs (role `tab`, selected state, `aria-selected` on the web): `Chat`, `Approvals` (the visible
  text stays `Approvals`, the `Badge` after it; label `Approvals (N)` when N wait), `Activity`;
  rows 44 tall, same insets as New chat; icon 22 `c.text`, `row` text; selected: a `c.selected`
  pill (softer than New chat's), the icon `c.accent` and the text `c.strong` at 500. Pressed `c.panel`.
- `Upcoming`: `section` `c.muted` at x 24, 24 above, 4 below, a level-2 heading; up to 5 rows 44 tall at x 24, no
  icon: the name `row` `c.text` flexes, the time `caption` `c.muted` at the right, 24 from the
  edge, as `when()` in `src/time.ts` writes it (`9:05 AM` today, `Tue 9:05 AM` within a week,
  `Mar 3` beyond; Activity uses the same), `Soon` when the daemon gave none (also `when()`); a tap opens
  Activity. Empty: `Nothing scheduled` `small` `c.muted` at x 24.
- Footer, pinned to the bottom, 72 tall, 16 in: avatar 36 (`c.raised`, 2 `c.accent` ring, the
  host's first letter in `label`, or `Mark` 20), 12 gap, the host's first label `row` `c.text`
  (`zephyr` of `zephyr.tail1234.ts.net`; an IP address whole) over a line with a 6 dot (`c.accent`
  / `c.warn`) and `caption` muted: the whole host for a name, `Connected` for an address (readers
  hear `Connected` either way), `Not connected` offline; right a plain
  44 `IconButton` `settings`, a button (it sits outside the tabs' tablist) with `aria-current="page"` and the selected look when Settings shows.

Checklist: title baseline level with the close button's centre; New chat pill 44 tall, 8 from both
edges; rows 44 apart; icons at x 24, labels at x 60; only New chat is filled; Upcoming rows have
no icons; footer avatar 36 with a blue ring and a bare gear, no filled circle around it.

### 4.7 Model sheet (`ModelSheet.tsx`, done on `Sheet`)

`Sheet` titled `Model` (close label `Close model sheet`), `Applies after the current reply.` as
`sub` while busy; a spinner (52) while loading; errors as a `Note` (announced); per account (when more than
one) a `section` heading 24 in; each model a `SheetRow` role `radio` titled by its short name
(`shortModel`, two lines at most) with the whole id under it in `caption` muted when they differ
(`anthropic/claude-sonnet-4-5-20250929-thinking`: the end tells variants apart), named by the whole id, all inside one `radiogroup` named `Model`; arrow keys (all
four), Home and End move focus between them (`useArrows`, shared with the menu); the group is one Tab stop (roving
tabindex: the radio last focused, at first the checked one). When no account lists the current model it is listed first, checked. A tap sends `/model M`,
shows the check at once and closes after 600 ms.

Checklist: handle centred 10 from the top; `Model` 18 medium white at x 24; rows 52 tall; check
22 accent at 24 from the right; scrim dims the chat to 40%.

### 4.8 More options menu (`Menu.tsx`)

- `Layer` labelled `More options`, a transparent backdrop (`Close options`, a touch target, not a
  Tab stop: `tabIndex -1`, as a `Sheet`'s backdrop), popover (role `menu`) anchored 60 from the top and 16 from the right, min width 240,
  `c.raised`, radius 20, rim, `elevation.menu`, 6 vertical padding.
- Rows (role `menuitem`): 48 tall, 6 from the popover's sides, radius 14, 12 in, `icon` 22, 14
  gap, `row` text: `New chat` (only when the bar has no room for it), `Compact conversation`,
  `Pause zephyr` / `Resume zephyr`, a divider (a hairline `c.rimTop`, full width, 6 above and below), then
  `Undo last exchange` (asks first). Pressed `c.pressed`; keyboard focus an inset `ring()`.
  Arrow keys move between items (wrapping), Home and End jump; focus starts on the first item.
- Opens with a 150 ms fade and scale from 0.96 at the top-right (reduced motion: the fade alone).

Overlays (`Layer`, `useModal` in `Menu.tsx`): on the web every overlay (sheets, this menu, the
drawer) is a modal dialog: role `dialog`, `aria-modal`, named by its `label` or its first heading;
while open every sibling of it and of its ancestors is `inert` and `aria-hidden`; focus moves to
the checked radio, the first menu item, or the first control (the drawer: New chat), Tab and
Shift+Tab cycle inside, Escape closes, and focus goes back to the opener. Native: `Modal` and
`accessibilityViewIsModal`.

Checklist: popover's right edge at x 396 and top 4 under the bar; rows 48 apart; divider visible
before Undo; no row taller than 48; the focus ring sits inside the popover's curve.

### 4.9 Approvals (`Approvals.tsx`, `card.ts`)

- **List**: 20 side padding. `Waiting` heading, a `Group` of rows that lead with the subject: icon
  by kind (`kindOf`: message `chat`, post `share`, payment `payment`, command `terminal`, call
  `phone`, browser and connector `link`, other `shield`; `c.warn` when it expires within 5 min), title the subject
  (`summary`, else the card's first line less `[zephyr] approve #N: `) in `row`, subtitle
  `#ID · expires in T` `small` (warn when soon, and then `expires soon, in T`), chevron. Label
  `Approval ID, KIND: SUBJECT, expires in 23 hours` (KIND from `kindWord`: the class, or for
  `outbound` the action's kind, e.g. `command`); cards expiring within the hour first, soonest
  first, the rest in the daemon's order (`urgentFirst`, through `waiting`). `Scheduled` heading,
  rows with `clock`, subtitle `#ID · goes ahead at TIME unless you cancel` (`when`). Pull to refresh tinted accent. The time left counts
  down: `loadProposals` stamps each card `receivedAt`, `secsLeft` takes the time since from
  `expires_in_secs`, and the screen re-renders every 15 s, every second while a card has under
  2 minutes; at 0 (`lapsed`) the card leaves `Waiting` (and the top bar's count, `waiting`) for a
  last `Expired` heading: a dimmed `Group`, rows with `clock` and muted title, subtitle `#ID ·
  expired`, label `Expired approval ID, KIND: SUBJECT`; the daemon drops it from its list soon after.
- **Empty**: centred: `approvals` 40 `c.faint` in a 72 `c.panel` circle, 16 gap, `Nothing waits
  for you` in `title` `c.text`, 6 gap, `small` muted explanation, max 280 wide, centred.
- **Sheet**: a bottom sheet over `c.scrim` (the list dimmed behind; a tap on it closes), `c.panel`,
  `radius.sheet` top corners, `elevation.sheet`, at most 640 wide, centred; as tall as its content up
  to the screen less the top inset and 24; the model sheet's grab handle. It slides up over
  `motion.sheet` with the scrim fading in; under reduced motion (`useReducedMotion`) it is simply
  there. Web: the Modal's dialog is named `Approval ID`, and `useModal` makes the page behind it
  inert. Header 56+, a hairline `c.line` under it once the content scrolls
  (wraps to two lines rather than cut): `#ID` in `title` `c.strong` + ` · expires in T` in 400
  `c.muted` (`c.warn` when it expires within 5 min), the one place the time left shows, read live
  from the list (`secsLeft`); scheduled: ` · goes ahead at TIME`; ` · approved|denied|cancelled`
  once decided here, ` · handled` once gone from the list, ` · changed` when its hash moved,
  ` · expired` (warn) at 0. Filled 44 `IconButton` `Close` at the right, 20 in. Focus opens on the
  subject heading, moves to the one way on (Next, else Back to approvals) after a decision, and on
  close back to the list's row, else another row, else the screen's title.
  Content 20 in, 12 apart: a kind line (icon 18 + `Message`/`Command`/… `caption` 500 muted),
  then the subject in `headline` `c.strong`, role header; the daemon's card (`signed`: the card
  less its countdown) in a `c.raised` radius 20 box, padding 16, 12 gap: first `From zephyr`
  (`approvals` 14 and `caption` 500, both muted), then every line of the card in order, none
  dropped or moved (`cardLines`): a `label: value` line as the label (`caption` 500 muted, the
  daemon's word as is) over its value (`row`; `mono` 14/21 for `command` and `tool`; a payment's
  `amount` in `title` 600, in place), any other line as `small` text; the daemon's head (the first
  line, `[zephyr] approve #N: …` or `run #N: …`) and the `/ok N · /no N` (or `sending at … unless
  /cancel N`) foot (the last line), tagged `meta` `head`/`foot` by position in `cardLines`, in
  `caption` `c.muted` (not `c.faint`: the foot can say `this one needs tui or chat`). A proposed
  command or setting is one `mono` text. Stale or done: the box takes `s.dim` (fill `c.dim`) and
  its text `c.muted`, never opacity; settled (decided here or gone), the foot's stale commands are
  dropped. Directly under the card, 16 in, in line with its text, while it can be answered:
  `small` muted footnotes (a scheduled card's `Goes ahead at TIME unless you cancel. Approve
  sends|runs it now; Cancel it stops it.`; the screen lock, `Cancelling needs none` for a
  scheduled card, only until the first approval signed on this phone: `storage` key `approved`).
  Footer: pinned at the sheet's bottom, so right under the hints while it all fits; once it
  doesn't, the content scrolls above it, never under it (no rule; a 20 fade from `c.panel` over
  the content above it). It scrolls after the card and hints instead, so the card is read before
  Approve shows, when the screen is under 560 tall over `fontScale` and not landscape (360×780 at
  150% zoom), or when pinning would leave the card under 120 of room. 20 in,
  12 top, 16 bottom, gap 10; when
  the sheet measures (`onLayout`, over `fontScale`) under 700 tall: 8 top, 12 bottom, gap 8,
  buttons 48): the warn note of a failed or cancelled decision (centred, just above the buttons;
  a dismissed lock screen reads `Approval cancelled at the lock screen. Nothing was signed.`, a
  signing failure `Couldn't sign this approval. Try again.` (its raw text only to `console.warn`),
  the daemon's refusal or a link error through `sentence`), or of a changed card; offline, `Waiting for the
  connection` and every button disabled (any note of a failed decision clears when the link is
  back); `Approve` primary full width, `check` icon, 52 tall; then
  `Approve once` (`onPanel`, when the card allows it) and `Deny` (danger, `close` icon), side by
  side flex 1, stacked full width when the sheet measures under 340 of text room (320 wide,
  large text or page zoom); under them, with `Approve once`, one centred `caption` muted line
  `Approve once: asks again next time.`, the button's hint the whole sentence by kind (`Sends it,
  but zephyr still asks before the next one to the same recipient` (message, post), `… the next
  payment to the same payee` (payment), `… the next card for the same site` (card request), else
  `… to the same place`: `/ok N once` approves without remembering the targets, actions.rs). A scheduled card has `Cancel it` (danger, `close`) in Deny's place:
  actions.rs takes `/ok` on pending and scheduled, `/cancel` only on scheduled.
- **Done**: the footer's result card `c.raised` radius 20 padding 16, role alert: a 40 circle
  (`c.accentSoft` + `check` accent when approved, `c.pressed` + `close` `c.text` otherwise), 12
  gap, the headline `Approved` / `Denied` / `Cancelled` in `title` 600 `c.strong` over what
  happens next in `small` muted (`zephyr sends it|pays|places the call|runs it now; the result
  comes back in chat.`, for a card request `The card is issued now.`, `The agent was told no.`,
  `It won't go, and the agent was told.`), then the daemon's text unless it only says
  `approved|denied|dropped|cancelled #N`; iOS hears the same through `announce`. Then one way on,
  primary: `Next: SUBJECT` (one line, cut; label `Next approval: SUBJECT`) when another waits, else
  `Back to approvals`; never both (Close stays in the header). A card gone from the list while
  open (handled elsewhere) shows the same footer: `approvals` badge, `Handled elsewhere` over
  `It was decided or expired somewhere else; nothing is left to answer.`, no hints or buttons. An
  expired card (at 0, listed or since dropped) the same: `clock` badge, `Expired` over `zephyr no
  longer takes an answer to this card.`, the header's ` · expired` in warn, its `/ok` foot dropped.

Checklist: list rows 64 tall with subtitles, the subject first; sheet subject 22 semibold; no card
line missing or out of order; nothing truncated at 320 wide or 150% text; Approve is the only
accent fill on the screen; Deny reads red on a dark red wash; buttons 52/48 tall, 20 from the edges.

### 4.10 Activity (`Activity.tsx`)

20 side padding. `Upcoming` heading (the first heading 12 above), a `Group`: scheduled cards
(`shield`, the card's subject, `#ID WORD · goes ahead at TIME unless you cancel` under it with
`kindWord` from `card.ts`, `goes ahead soon …` with no due time; no trailing time, the words carry it) and jobs (`clock`, name, time trailing `caption` muted
tabular). Empty: `Nothing is scheduled` `small` muted 16 in. `Recent` heading (never `Activity`,
which the top bar already says), a `Group` of entries: the kind's icon 20 (`tool`/`process`
`terminal`, muted for tools; `gate`/`proposal` `shield`; `setting` `settings`; `job` `clock`; `out`
`share`; `refused` `warn`; `task` and anything else `activity`), the entry's text `row` in
`c.text` (its first letter upper case for display: `Model set to test-model`; a `tool` entry, the
audit's `TOOL ARGS`, keeps its case and shows the tool's name in mono, 14, with the command after it
in the same mono run when ARGS is JSON with a `command`, so `ls` never reads `Is`: `bash ls -la`), what it was in words under it muted (`Tool · main chat`, `Approval · main chat ·
approved`: the kind's word, the subject with `main` read as `main chat`, the daemon's status;
`Setting changed` alone, as its text names the setting), the time trailing. The daemon's line is
split at its first `: `; nothing of it is dropped. Times everywhere are `when(ts)` from
`src/time.ts` (`9:05 AM` today, `Tue 9:05 AM` within a week, `Mar 3` beyond), from the entry's
`at`. Under 300 wide (the list's width over the font scale: a small phone at large text) the time
goes under the row's text instead of trailing. `Older`: secondary Button, 12 above, full width.
`Nothing in the last 24 hours` when empty.

Checklist: rows 56 (64 with subtitle); times right-aligned on one column 16 from the card's edge;
headings 14 medium muted at x 36 (20 + 16).

### 4.11 Settings (`Settings.tsx`)

20 side padding. No row here has an icon (as the drawer's Upcoming): every title starts on the
headings' line. `Connection`: a `Group` of `zephyr` (the host under it, `Connected` /
`Not connected` trailing, warn when not). `This phone`: `Passkey` (`Kept in this phone's secure
hardware`, `Ready` / `No screen lock` / `Unavailable` trailing), `Notifications` (with a
`Button` size sm `onPanel` trailing when push is built, reading `Turn on` / `Turn off`, labelled
`Turn notifications on` / `off`; else `This build has no notifications` and nothing trailing).
Then the daemon's sections, each a `Heading` and a `Group` of read-only rows: the label,
its help under it and where the value came from under that in `caption` (`Default`, `From the Semi
preset` (the `approvals.preset` row's value; `From the approval preset` without one), `Set by you`,
`Set by the agent (#N)`, `Until 14:00`), and at the right ONE value (`small` muted, at most 45% wide,
two lines at most; an approval class nobody set carries the value in effect, `Ask`; `Not set` when
unset, `Follows the preset` for a preset-sourced row without a value; a `choice` or `mode` in
sentence case, `Semi`, a `bool` `On`/`Off`, anything else as the daemon wrote it), never two
stacked right values. A row named like its section (`Model` under `Model`) shows its value as the
title and its help and source under it, so nothing reads `Model` twice. Under the last group a `small`
muted foot: `Change the others by asking zephyr in chat.` (`Change these …` when the daemon lists no
model). Last, 32 below: a `Group` of `Sign out` and `Forget this phone` (`c.danger` title; asks
first, and the dialog says to remove it on the daemon with `/web rm NAME`). Only while notifications
are on, a `small` muted footnote 8 below, 16 in: `Signing out turns notifications off until you sign
in again.` The model row (`model`) is a button with a `chevronRight`, named `Model, VALUE`: it opens the
model sheet (the same one as the top bar's), and the settings are read again when the model changes.
Under 300 wide (as in Activity) values go under the row's text, left-aligned. No other chevrons:
nothing else here opens another screen yet; a row that does gets one.

Checklist: groups with 20 radius; titles at x 36, on the headings' line; the danger row red; footnote
14/20 muted; no row shorter than 56; no developer words (README paths, `config`).

### 4.12 Setup and sign-in (`Setup.tsx`)

- 24 side padding, top 32, at most 480 wide and centred (tablets, the web). `Mark` 40 beside
  `zephyr` in `display` `c.strong`, 12 apart; 12 gap; one line `body` `c.muted`: `Add this phone
  as a passkey.` (the steps say the rest).
- Steps: a `Group` of three rows (52 tall), each a 28 `c.accentSoft` circle with the number in
  `small` 600 `c.accent`, 14 gap, `row` text. Step 1's command `/web enrol phone` takes its own line under
  its text (`In zephyr chat, run`), 4 below: mono 15/22 `c.strong` on white 8%, radius 4, 6 in; it wraps only
  at its spaces and is never clipped by the panel (large text, 320 wide).
- Fields: `TextField`s labelled, visibly and for assistive tech alike, `Address of your zephyr`,
  `One-time code`, `Name for this phone (optional)`; 16 apart. The Tailscale note `small` muted
  16 below them.
- Checked before anything is fetched (`checkHost` in `api.ts`): an empty address says `Enter the
  address of your zephyr.`, one that is not a host's shape `That isn't an address. It looks like
  name.tailnet.ts.net`, an empty code `Enter the code from zephyr.` A request that never reaches
  the daemon says `Can't reach HOST. Check the address and that Tailscale is on.` (`Client.http`),
  never `Failed to fetch`; a server that answers with anything but JSON (or nothing) says `HOST
  answered but isn't zephyr. Check the address.`, or for a 5xx (tailscale serve with nothing
  behind it) `HOST answered 502. Is zephyr running there?` (`answered`, also used by `passkey.ts`
  when a refusal has no `error`). Both sit under the address.
- Each error sits under the field it is about (warn rim, `Note`; iOS also hears it through
  `announce`): a refused code under the code, with the helper about a new code; an unreachable
  host under the address. Editing a field clears what was said about it. Any other error is a
  `Note` above the button.
- `Add this phone` primary md, full width, 12 under the Tailscale note inside the scroll at every
  height (no gap between the form and its button); only while the keyboard is up (native) is it
  pinned above it (16 below). On the web a refused field takes the keyboard once the attempt ends
  (the address before the code). When the phone has no screen lock (or cannot
  verify one) a `Note` says so above it, 12 apart, and the button is disabled when none can verify.
- Sign-in: the same head, centred in the screen a little above the middle (the line `Your session
  ended. Sign in with this phone's passkey.`, then the host `small` muted), `Sign in` primary,
  `Use another address or code` ghost, 12 apart. On the web the keyboard starts on `Sign in`.

Checklist: wordmark 30 regular; fields 52 tall with labels 13 medium muted 6 above; the code
field's rim warn after a wrong code; primary button full width 48; the button visible without
scrolling at 412x915 and 360x780 (at 320x640 it follows the fields).

## 5. Do and don't

- Do take every colour, size and radius from `theme.ts`; a literal number in a screen is a
  spacing value from the scale or a measured exception written here.
- Do use `font(w)` for weight; don't set `fontWeight` alone (except `mono` resets).
- Do put text 20 from the screen edge and rows' text 16 inside their card.
- Do keep one primary (accent-filled) action per screen.
- Do keep the top bar's controls 44 and every other target 48 (44 for action-row and chip targets).
- Don't add borders to cards or rows; separate with surface steps and inset dividers.
- Don't use `c.faint` or opacity for text that must be read; disabled controls dim to 40%.
- Don't use a react-native-web `Modal` for new overlays; use `Layer` (`Sheet` does).
- Don't add features zephyr lacks (voice, ratings, a conversation list).
- Don't show the accent gradient anywhere but the mark and the send button.

## 6. Files (one owner each)

| File | What |
| --- | --- |
| `src/theme.ts`, `src/ui/kit.tsx`, `src/ui/icons.tsx` | tokens, the font, shared controls, icons (the lead) |
| `src/markdown.ts`, `src/ui/Markdown.tsx` | the reply renderer |
| `App.tsx`, `src/ui/Shell.tsx` | top bar, drawer |
| `src/ui/ModelSheet.tsx`, `src/ui/Menu.tsx` | model picker, ⋯ menu |
| `src/ui/Chat.tsx` | the conversation, its empty state, reply actions, the composer |
| `src/ui/Approvals.tsx`, `Activity.tsx`, `Settings.tsx`, `Setup.tsx` | the other screens |
| `test/ui/*` | the flow test and its stub daemon |

The daemon keeps saved conversations off the web channel (`attach::WEB_METHODS`), so the drawer
lists screens and what is scheduled, not past conversations. New chat sends `/new`
(`session.newChat()`); other commands are sent as text the same way (`session.send('/undo')`).

## 7. Labels (tests and screen readers rely on these; keep them exact)

Top bar
- left: round button `Open menu` (`menu` icon; `Open menu, N approvals waiting` when the count
  rides on it, under 260 wide)
- title: on chat a button named by its visible words then `, choose model` (`zephyr test-model,
  choose model`, or `test-model, choose model` when narrow) showing `zephyr` and, after it in
  muted text, the current model and a `chevronDown`; it opens the model sheet (accounts and models
  from `zephyr.models`, a tap sets the model). Under the title the status line (`working · 0:12 ·
  bash`, `not connected`), accessibilityLabel `status: …` (`status: idle · MODEL`, `, paused`
  added when paused), not a live region, not drawn when idle and connected (a hidden live region
  says `working`/`idle` and `N waiting for approval` once). On other screens the title is the
  screen's name, role header; it takes focus when the screen changes.
- right, on chat: a pill holding `New chat` (`edit` icon) and `More options` (`more` icon); the
  menu (role `menu` in a dialog `More options`) has `Undo last exchange` (`/undo`), `Compact
  conversation` (`/compact`), and `Pause zephyr` (`/pause`) or `Resume zephyr` (`/resume`) by
  `snapshot.paused`, and `New chat` first when the bar is too narrow for the pill
- right, when approvals wait and the approvals screen is not shown: button `Approvals, N waiting`,
  a compact count

Drawer (full screen over the app, slides in from the left; a dialog `Menu`; Android back, Escape
and the close button close it)
- top: `zephyr` (title) left; right a round button `Close menu` (`close` icon)
- a filled pill `New chat` (`edit` icon)
- screen entries with icons, role `tab`, selected state: `Chat`, `Approvals` (visible text
  `Approvals` with the badge; label `Approvals (N)` when N wait), `Activity`
- section `Upcoming`: the next jobs (`snapshot.jobs`: name, time) and scheduled cards, at most 5,
  each opens Activity; `Nothing scheduled` when none
- footer: an avatar circle (the device name's or host's first letter), the host, `Connected` /
  `Not connected`; a round button, label `Settings` (`settings` icon), `aria-current="page"` when shown

Chat
- empty: `Mark`, header `What should zephyr do?`, the glow; suggestion rows with an icon each
  (a tap fills the composer, never sends): `Summarise what you did today` (`summary`),
  `What's scheduled this week?` (`calendar`), `Remind me tomorrow at 9 am` (`bell`)
- user messages: right-aligned bubbles, the channel above in muted text when it is not
  `web`/`you`; under the last one `Edit last message` (sends `/undo`, puts the text back) and
  `Copy message`
- agent replies: full width, Markdown; `Copy code` on code blocks; under each finished reply an
  action row `Copy reply`, `Share reply`, and on the last reply `Retry` (`/retry`); a copied state
  shows `Copied` briefly
- notices: a chip and a line; tool lines: a small muted line with the `activity` icon
- offline: an alert `not connected; trying again`, Send disabled
- paused: `zephyr is paused; messages wait until you resume.` and a button `Resume zephyr`
- composer: textbox `message`, placeholder `Ask zephyr`, multi-line (Enter is a newline); round
  button `Attach a file` (disabled offline and while sending a file); round button `Send message` enabled only with text and a link; while a run is busy a round button
  `Stop the agent` (`Stopping` after a tap), and Send still shown when there is text
- `Jump to latest` when scrolled up
- this channel's queued messages: one muted line above the composer `N queued: …`
- footer under the composer: `zephyr can make mistakes; it asks before sending or paying.`

Model sheet: a dialog named by its header `Model`; models as radio rows named by the whole id; `Close model sheet`; `loading models`.

Approvals: rows `SUBJECT` over `#ID · expires in T`, labelled `Approval ID, KIND: SUBJECT, expires
in T`; empty `Nothing waits for you`; headings `Waiting`, `Scheduled`; the sheet (dialog `Approval
ID`) has the subject as a heading and `From zephyr` on the daemon's card, every line in order; its
buttons `Approve` (hint: asks for the screen lock), `Approve once`, `Deny`, `Cancel it`, `Close`;
a done decision shows `Approved`/`Denied`/`Cancelled` over what happens next and the header
`#ID · approved|denied|cancelled`, then `Next approval: SUBJECT` or else `Back to approvals`; a
card gone while open `Handled elsewhere`; an expired one `Expired. …` with its buttons disabled; offline `Waiting for the
connection`; a scheduled card `Goes by itself at TIME. …` and `Cancel it` for `Deny`.
Activity: headings `Upcoming`, `Recent`; `Nothing is scheduled`; `Older`.
Settings: `Connection` and `This phone` sections, then the daemon's sections, then Sign out / Forget; push explained when off (`This
build has no notifications`), else a button showing `Turn on` / `Turn off`, labelled `Turn notifications on` /
`Turn notifications off`; `Sign out`, `Forget this phone` (asks first); the model row a button `Model, VALUE`
that opens the model sheet.
Setup and sign-in: textboxes `Address of your zephyr`, `One-time code`, `Name for this phone`; buttons
`Add this phone`, `Sign in`, `Use another address or code`.
