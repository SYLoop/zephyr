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
| Top-bar paired pill (edit, more) | 93 × 40 | 100 × 44 (two 50 × 42 halves) |
| Title | ~16.5 regular, white, then the model in `#8e8e90` | 18/24 medium `c.strong`, model 400 `c.muted` |
| Text gutter (reply, lists, headings) | 22 left, ~24 right | 20 both (`space.gutter`) |
| Hero (greeting) | cap 21 → ~29.5 regular, `#e0e0e0`, one line, centre at 41% of the screen | `type.display` 30/36, 400, −0.6, `c.text` |
| Mark above the hero | 33 tall, 19 above the hero's cap | `Mark` 40, gap 16 |
| Suggestion rows | pitch 39.5, icon 22 at x 36, text 16 at x 75 | pitch 44, icon 22 at x 28, gap 16, `type.row` |
| Composer | 65 tall, radius 32.5, inset 28, fill `#1f1f1f`, 1 px rim lit top and bottom, soft shadow; placeholder 17 `#9b9b9b` at 24 from its edge | 64, radius 32, inset 20, `c.panel` + rim + `elevation.float`; text 17 at 22 |
| Send button | 36 circle, 14 from the composer's right edge | 44 circle, 10 from the right edge, accent→violet gradient |
| Floor glow | black to 50% of the height, then `#0b0a1e` (66%) `#151339` (81%) `#221e5a` (90%) `#262163` (100%); a touch brighter at the right | `c.glow` stops 0 / .3 / .6 / .85 / 1 over the lower 55%, plus an accent bloom bottom-left |
| Composer over the glow | tinted `#46419e`, lit rim `#7b74dc` | `c.glass` + `c.glassRim` |
| Reply body | Latin cap 13 (~18), line pitch 21.7 (Hangul) | `type.reply` 17/24 |
| Paragraph gap / list item gap | +11.7 / +8.3 over the line pitch | 14 / 8 |
| List bullet | 8 hollow ring, 1.2 stroke, at +3 from the text edge; text indent 36 | 7 ring, 1.5 stroke, at +3; indent 28 |
| Heading in a reply | ~19 semibold | `type.h2` 19/26 600 `c.strong` |
| Links | text colour, dotted underline | `c.accent`, dotted underline (zephyr's accent) |
| Action row | 18 glyphs, white, pitch 39.5, first glyph on the text edge, 28 below the last line | 20 glyphs `c.strong`, 44 buttons (pitch 44), first glyph's ink on the text edge (row margin −15), 8 below the block |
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
| `c.accentSoft` | accent 14% | selected rows, the drawer's current entry |
| `c.focus` | accent 70% | keyboard focus ring, a focused field's rim |
| `c.warn` / `c.warnSoft` | `#ffb86b` / 14% | offline, paused, expiring soon, badges |
| `c.danger` / `c.dangerSoft` | `#ff8a80` / 14% | Deny, Forget this phone |
| `c.scrim` | black 60% | behind sheets |
| `c.glow` | `#000000 #0a0a1e #16133e #211d5a #28226b` | the empty state's floor glow, top → bottom |
| `c.glass` / `c.glassRim` | `rgba(20,18,48,.55)` / `rgba(170,160,255,.32)` | the composer while the glow shows |

Accent gradient: `c.accent` → `c.violet`, top-left to bottom-right (the send button, the `Mark`).

### Type

One face: **Figtree** (OFL, `@expo-google-fonts/figtree`, weights 400/500/600/700 only). Korean
and every other script fall back to the system face (Apple SD Gothic Neo, Noto Sans KR); on the web
the four weights are declared under one family so the fallback takes the same weight. Use
`font(w)` for a weight, never a bare `fontWeight` (on native it would fake-bold the regular face).
Code is `mono` (Menlo / monospace / ui-monospace).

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
- `icon`: sizes 14 (tool line, chips), 18 (chevrons, small buttons), 20 (rows, action row, menu),
  22 (top bar, drawer, suggestions, send); outline on a 24 grid, stroke 1.75, round caps and joins.
- `elevation`: `float` (y 6, blur 16, 45%: composer outside the glow, Jump to latest), `menu` (y 10,
  blur 24, 60%: popovers), `sheet` (y −8, blur 32, 50%). Floating pills also carry the 1 dp rim.
- `motion`: press 120, fast 150 (menus), base 200 (drawer), sheet 250, slow 350; ease-out. Pressed
  states change the fill one surface step (panel → raised → pressed) or, for bare icons, add a
  white 8% disc (`c.hover`); opacity 0.6 only on borderless text links and suggestion rows.

## 3. Components (`src/ui/kit.tsx`)

States everywhere: **default**; **pressed** (fill one step up, as above); **focused** (web keyboard
focus only, after Tab: a 2 dp `c.focus` outline offset 2, `ring()`; native uses the OS's);
**disabled** (opacity 0.4, `accessibilityState.disabled`, no press); **selected** where it applies
(`c.accentSoft` fill, `c.accent` ink).

| Component | Props | Look |
| --- | --- | --- |
| `Button` | `title, onPress, variant: primary \| secondary \| onPanel \| ghost \| danger` (or `primary`/`danger` booleans), `size: md \| sm`, `icon`, `label`, `hint`, `disabled`, `hidden`, `style` | pill; md 48 tall, 22 side padding; sm 44 tall, 16 padding, 15 text. primary `c.accent` + `c.onAccent` 600 (pressed `#a6d7ff`); secondary `c.panel` (pressed raised); onPanel, for a button inside a `Group`, `c.raised` (pressed `c.pressed`); ghost transparent (pressed `c.hover`); danger `c.dangerSoft` + `c.danger` (pressed 24%). Icon 20 (sm 18) 8 before the text |
| `IconButton` | `name, label, onPress, variant: filled \| plain \| glass \| accent, size = 44, iconSize, color, disabled, selected, role: button \| tab, ref, hint, style` | circle. filled: `c.panel` + rim (top bar, the approval sheet's Close); pressed `c.raised`. plain: bare glyph (action row, drawer gear), pressed `c.hover`. glass: `c.hover`. accent: accent→violet gradient, `c.onAccent` glyph; disabled accent: white 6% + `c.faint` glyph. selected: `c.accentSoft` disc, `c.accent` glyph. `role` `tab` for a screen switch; `ref` to move focus to it |
| `Pill` | `children, style` | 44 tall rounded group, `c.panel` + rim: holds the top bar's New chat and More options halves (50 × 42 each) |
| `Group` / `ListGroup` | `children, style` | `c.panel`, radius 20, clips; dividers 2 × hairline `c.line`, inset 16 both sides |
| `Row` | `title, subtitle, icon, iconColor, titleColor, subtitleColor, trailing, chevron, onPress, label, hint, disabled, selected, children` | min 56 (64 with subtitle), padding 12/16, gap 14; leading icon 20 in a 24 box; title `row`, subtitle `small` muted; chevron 18 muted; pressed/selected `c.raised` |
| `Heading` / `SectionHeading` | `children, style` | `section` muted, 28 above, 8 below, 16 in (aligns with row text inside a group) |
| `Chip` | `label, icon, tone: neutral \| accent \| warn \| danger, onPress, selected, a11yLabel, style` | static: 24 tall, 10 padding, `caption` 500; interactive: 32 tall inside a 44 target. Tones: panel/muted, accentSoft/accent, warnSoft/warn, dangerSoft/danger |
| `TextField` | `label, error, helper`, every `TextInput` prop | visible caption label 6 above; field 52 tall, `c.panel`, radius 14, `row` text, 16 padding; focused: `c.focus` rim and `c.raised` fill; error: `c.warn` rim and a `Note` under it; `helper` `small` muted under that (both show when both are set), 6 apart |
| `Sheet` | `open, onClose, title, closeLabel, sub, children` | on `Layer` (never a react-native-web `Modal`); `c.scrim`, a tap above closes (`closeLabel`); `c.panel`, top radius 28, `elevation.sheet`; handle 36 × 4 white 20%, 10 from the top; title `title` `c.strong` 24 in; optional `sub` caption; max 75% height; slides up 250 ms; Escape and back close it |
| `SheetRow` | `title, onPress, selected, role: button \| radio, label` | 52 tall, 24 in, `row` text (500 when selected), 22 check `c.accent` at the right |
| `Note` | `children` | `small` `c.warn`, polite live region; nothing when empty |
| `Muted` | `children, style` | `small` `c.muted` |
| `Divider` | `inset` | 2 × hairline `c.line` |
| `ring(state)` | Pressable style state | the keyboard focus ring, for custom Pressables; lives in `focus.ts` (so `Menu.tsx` can use it), re-exported by kit |

Also: `Icon`, `Mark`, `Glow`, `Badge` (`icons.tsx`); `Layer`, `useEscape`, `Menu` (`Menu.tsx`:
keep `Layer` there and use it for every overlay on the web build).

## 4. Screens

Each screen ends with a checklist to verify against a screenshot at 412 × 860, 2× (`SHOTS=… npm run
test:ui`). Measure screenshots in CSS px (= dp): divide image px by 2.

### 4.1 Top bar (`Shell.tsx`)

- 56 tall, 16 side insets, items centred vertically, gap 8.
- Left: `IconButton` filled 44 `menu`, label `Open menu`.
- Title block, 16 after the button (the bar's 8 gap + 8 padding), flexes, clips with an ellipsis:
  - chat: `Choose model` button: `zephyr` in `title` `c.strong`, then ` MODEL` in 400 `c.muted`,
    then `chevronDown` 16 `c.muted` 4 after. Under it the status line (min 18): a 6 dot
    (`c.accent` working, `c.faint` idle, `c.warn` not connected), 6 gap, `caption` `c.muted`
    status text (labelled `status: …`), and when paused a `micro` `paused` tag (`c.warnSoft`,
    radius 9, 2/8 padding). The block is 42 tall and centred, so the title's centre sits 8 above
    the buttons' centre: accepted for the always-visible status.
  - other screens: the screen's name in `title` `c.strong`, one line, centred on the buttons; a
    pulsing 8 dot `c.accent` beside it while the agent works.
- Right: on chat a `Pill` (New chat `edit` 22 | More options `more` 22). When approvals wait and
  the approvals screen is not shown: a filled 44 button holding the `Badge`.
- A 20 tall fade from `c.bg` to transparent under the bar, over the content, takes no touches.

Checklist: buttons' outer edges at x 16 and x 396; button circles 44 with a visibly lighter top
edge; `zephyr` 18 medium white, model muted 400 on the same baseline; status line 13 with its dot;
nothing wraps at 360 (the model ellipsises first).

### 4.2 Chat: empty state (`Chat.tsx`)

- `Glow` fills the lower 55% of the screen behind everything (`c.glow` ramp + accent bloom at
  15% / 100%). Notices that arrive before the first message (e.g. `/new`) sit at the top in a
  short scroll (max 40%), 20 in.
- Centre block (flex, centred, 28 side padding, 40 bottom padding): `Mark` 40, 16 gap, the
  greeting `What should zephyr do?` in `display` `c.text`, centred; one line at 390 and wider.
- Suggestions: 28 left padding, 20 right, 12 below; rows 44 tall, icon 22 `c.text`, 16 gap,
  `row` text `c.text`. A tap fills the composer and focuses it; it never sends.
- Composer over the glow uses `c.glass` with a `c.glassRim` rim (no shadow).

Checklist: greeting one line at 412, ~30 px cap-to-cap size, centre near 43% of the height; mark
40 wide 16 above; three suggestion rows 44 apart with 22 icons at x 28 and text at x 66; the glow
black above mid-screen and deep indigo (≈ `#28226b`) at the bottom edge; the composer's rim visible
against the glow.

### 4.3 Chat: transcript

- List padding 20 sides, 12 top, 8 bottom; content max 760 wide, centred.
- **User message**: right-aligned bubble, max 85%, `c.panel`, radius 22 with the top-right 6,
  padding 11/18, `body` `c.text`; 8 above, 16 below. Channel name (not `web`/`you`) above it in
  `caption` muted, 6 above, 4 from the right. Under the last one: `Edit last message` and
  `Copy message`, plain 44 buttons, 20 glyphs `c.muted`, the last glyph on the bubble's right edge.
- **Agent reply** (`Markdown.tsx`), full width, blocks 14 apart:
  - prose `reply` (17/24) `c.text`; **bold** 600 `c.strong`; *italic*; ~~strike~~;
  - headings `headline` / `h2` / `h3` in `c.strong`, 22 above (8 + the gap), 6 below;
  - lists: items 8 apart, marker column 28; level 0 a 7 ring (1.5 stroke `c.text`), deeper a 5
    dot, both 3 in and centred on the first line; ordered `N.` in `c.muted`, tabular;
  - inline code: `mono` 15, white 8% fill, radius 4; short spans never break;
  - code block: `c.panel`, radius 14, padding 14/16 (48 on the right for the button), `mono`
    14/21, scrolls sideways; `Copy code` 40 bare circle at 4/4 from the top-right (pressed
    `c.pressed`), check for 1.5 s after copying;
  - links: `c.accent`, dotted underline; a label that is not its URL is followed by
    ` (host)` in `c.muted`;
  - quote: 3 bar `c.raised`, 14 in, `c.muted` text; rule: 1 `c.line`; tables: 1 `c.line`
    border, radius 14, `small` cells 6/10, header `c.panel` 600, scroll sideways.
- **Action row** under each finished reply: 8 above, 12 below, plain 44 `IconButton`s with 20
  `c.strong` glyphs, the first glyph's ink on the text edge (row margin −15: 12 to the 20 box,
  3 more to the ink): `Copy reply` (`check` for 1.5 s after, and a hidden live `Copied`),
  `Share reply`, and on the last reply when idle `Retry`.
- **Tool line**: `activity` 14 `c.muted`, 8 gap, `caption` `c.muted`, 14 below:
  `2 tools · bash ×2`, then ` · 1.2s` when the run ends (` · failed · 1.2s` when a tool failed).
- **Notice**: 8 above and below; a neutral `Chip` with the command (`/new`), 10 gap, `small`
  `c.muted` text.
- **Typing**: three 6 dots `c.muted`, 6 apart, 26 tall, fading 0.3 ↔ 1 staggered 180 ms; 24 below.
- **Jump to latest**: filled 44 `IconButton` `chevronDown`, centred, 12 above the composer,
  `elevation.float`; shown when scrolled up from the end.
- Queued line: `caption` muted, 28 in, one line, above the composer.

Checklist: reply text 17/24 at x 20; bold white and heavier in Latin and Hangul alike; bullets
are rings centred on line one; the action row's first glyph lines up with the text's left edge;
code block radius 14 with its copy glyph inside the top-right; no row touches the screen edge.

### 4.4 Composer and its states

- Wrapper: 20 side padding, 6 top, 8 bottom. Field: min 64, radius 32, 1 rim (`c.rim`, top
  `c.rimTop`), `c.panel`, `elevation.float`; padding 10 vertical, 22 left, 10 right; gap 8.
- Textbox `message`: `body`, grows to 160 then scrolls; placeholder `Ask zephyr` (offline:
  `Not connected; your draft is kept`) in `c.muted`. Enter is a newline; Ctrl/⌘+Enter sends (web).
- `Send message`: `IconButton` accent 44 (`send` 22). Disabled (no text or offline): white 6% fill,
  `c.faint` arrow. With two or more lines the buttons sit at the bottom.
- While busy: `Stop the agent` 44 circle `c.strong` with a 14 `c.bg` square, before Send (Send
  shows only when there is text); `Stopping` at 50% while it waits.
- Focused: the rim turns accent 45%.
- Over the glow (empty state): `c.glass` and `c.glassRim`, no shadow.
- Under it, centred: `zephyr can make mistakes; it asks before sending or paying.` `caption`
  12/16 `c.muted`, 8 above (two lines at 360 is accepted).

Checklist: composer 64 tall with its edges at x 20 / 392; send circle 44 with 10 to the field's
edge; placeholder starts 23 in; focused rim visible; stop and send side by side while busy with text.

### 4.5 Offline and paused bars

- Offline: a warn `Chip` with the `warn` icon, 32 tall, centred, floating 4 under the top bar over
  the content (role `alert`, label `not connected; trying again`). Send disabled.
- Paused: above the composer, 20 in, `c.warnSoft`, radius 20, padding 6/6/6/16: `pause` 18
  `c.warn`, `small` `c.warn` `zephyr is paused; messages wait until you resume.`, then a 44 tall
  text button `Resume` (`label` 15 `c.warn`, pressed warn 24%), label `Resume zephyr`.

### 4.6 Drawer (`Shell.tsx`)

Full screen, `c.bg`, slides in from the left in 200 ms; focus goes to New chat; back, Escape and
`Close menu` close it. The screen behind is hidden from screen readers. No conversation list.

- Header: 56 tall; `zephyr` in `title` `c.strong` at x 24; right a filled 44 `Close menu`
  (`close`) at 16 from the edge.
- `New chat`: 48 tall, 8 from each side, radius pill, `c.sunken` (pressed `c.panel`), no shadow;
  `edit` 22 at x 24, text `row` at x 60.
- Tabs (role `tab`, selected state), 4 below New chat: `Chat`, `Approvals` (the visible text stays
  `Approvals`, the `Badge` after it; label `Approvals (N)` when N wait), `Activity`; rows 48
  tall, same insets as New chat; icon 22 `c.text`, `row` text; selected:
  `c.accentSoft` pill, `c.accent` icon and text at 500.
- `Upcoming`: `section` `c.muted` at x 24, 24 above, 4 below; up to 5 rows 44 tall at x 24, no
  icon: the name `row` `c.text` flexes, the time `caption` `c.muted` at the right, 24 from the
  edge; a tap opens Activity. Empty: `Nothing scheduled` `small` `c.muted` at x 24.
- Footer, pinned to the bottom, 72 tall, 16 in: avatar 36 (`c.raised`, 2 `c.accent` ring, the
  host's first letter in `label`, or `Mark` 20), 12 gap, the host `row` `c.text` over a status line
  (6 dot `c.accent` / `c.faint`, `caption` muted `connected` / `not connected`); right a plain
  44 `IconButton` `settings`, role `tab`, label `Settings`, selected when Settings shows.

Checklist: title baseline level with the close button's centre; New chat pill 48 tall, 8 from both
edges, darker than the buttons; rows 48 apart; icons at x 24, labels at x 60; Upcoming rows have
no icons; footer avatar 36 with a blue ring and a bare gear, no filled circle around it.

### 4.7 Model sheet (`ModelSheet.tsx`, done on `Sheet`)

`Sheet` titled `Model` (close label `Close model sheet`), `Applies after the current reply.` as
`sub` while busy; a spinner (52) while loading; errors `small` muted; per account (when more than
one) a `section` heading 24 in; each model a `SheetRow` role `radio`. A tap sends `/model M`,
shows the check at once and closes after 600 ms.

Checklist: handle centred 10 from the top; `Model` 18 medium white at x 24; rows 52 tall; check
22 accent at 24 from the right; scrim dims the chat to 40%.

### 4.8 More options menu (`Menu.tsx`)

- `Layer`, transparent backdrop (`Close options`), popover anchored 60 from the top and 16 from
  the right, min width 240, `c.raised`, radius 20, rim, `elevation.menu`, 6 vertical padding.
- Rows (role `menuitem`): 48 tall, 18 in, `icon` 20, 14 gap, `row` text: `Compact conversation`,
  `Pause zephyr` / `Resume zephyr`, a divider (a 6 dp `c.pressed` band, 6 above and below), then
  `Undo last exchange` (asks first). Pressed `c.pressed`; keyboard focus `ring()`.
- Opens with a 150 ms fade and scale from 0.96 at the top-right.

Checklist: popover's right edge at x 396 and top 4 under the bar; rows 48 apart; divider visible
before Undo; no row taller than 48.

### 4.9 Approvals (`Approvals.tsx`)

- **List**: 20 side padding. `Waiting` heading, a `Group` of rows: icon `approvals` 20 (`c.warn`
  when it expires within 5 min), title `#ID CLASS · SUMMARY` `row`, subtitle `AGE ago · expires in
  T` `small` (warn when soon, and then `expires soon, in T`), chevron. `Scheduled` heading, rows
  with `clock`, subtitle `goes by itself TIME`. Pull to refresh tinted accent.
- **Empty**: centred: `approvals` 40 `c.faint` in a 72 `c.panel` circle, 16 gap, `nothing waits
  for you` in `title` `c.text`, 6 gap, `small` muted explanation, max 280 wide, centred.
- **Sheet** (full screen, slides up): header 56: `#ID` in `title` `c.strong` + ` · expires in T`
  in 400 `c.muted` (`c.warn` when it expires within 5 min; scheduled: ` · goes by itself TIME`;
  done: ` · handled`), filled 44 `IconButton` `Close` at the right, 20 in; focus moves to it after
  a decision.
  Content 20 in, 12 apart: subject `CLASS · SUMMARY` in `headline` `c.strong`; the daemon's card
  in a `c.panel` radius 20 box, padding 16, 8 gap: first a `From zephyr` line (`approvals` 14 and
  `caption` 500, both `c.muted`, 6 apart), which keeps the daemon's text apart from the agent's
  words, then the card in `mono` 14/21 (greys to 45% when stale); `What the agent says` as a
  `c.panel` radius 20 box holding one `Row` (`chat` icon `c.muted`, chevron right, down when
  open) that expands `small` muted text under the title (54 in); notes.
  Footer (no rule; `c.bg`, 20 in, 12 top, 16 bottom, gap 10): `small` muted explanation(s);
  `Approve` primary md full width, `check` icon, 52 tall; then a row, gap 10, of `Approve once`
  (secondary, when the card allows it) and `Deny` (danger, `close` icon), each flex 1; for
  scheduled ones `Cancel it`, secondary, full width on its own row under them (three side by side
  truncate below ~430).
- **Done**: the result card `c.panel` radius 20 padding 16: a 32 circle (`c.accentSoft` + `check`
  accent when approved, `c.raised` + `close` muted otherwise), 12 gap, `✓ TEXT` `row` 600; then
  `Next: #N` primary when another waits, and `Back to approvals` secondary.

Checklist: list rows 64 tall with subtitles; sheet subject 22 semibold; Approve is the only light
fill on the screen; Deny reads red on a dark red wash; buttons 52/48 tall, 20 from the edges.

### 4.10 Activity (`Activity.tsx`)

20 side padding. `Upcoming` heading (the first heading 12 above), a `Group`: scheduled cards
(`clock`, title, `goes by itself …`) and jobs (`clock`, name, time trailing `caption` muted
tabular). Empty: `nothing is scheduled` `small` muted 16 in. `Activity` heading, a `Group` of
entries: `activity` 20, the line `row` (tool entries muted), the time trailing. `Older`: secondary
Button, 12 above, full width. `nothing in the last 24 hours` when empty.

Checklist: rows 56 (64 with subtitle); times right-aligned on one column 16 from the card's edge;
headings 14 medium muted at x 36 (20 + 16).

### 4.11 Settings (`Settings.tsx`)

20 side padding. `This phone`: a `Group` of `zephyr` (`phone`, host · connected), `Passkey`
(`key`), `Notifications` (`bell`, with a `Button` size sm `onPanel` trailing when push is built,
reading `Turn on` / `Turn off`, labelled `Turn notifications on` / `off`; else the `built without
push` subtitle). 16 below: a `Group` of `Sign out` (`logout`) and `Forget this phone` (`trash`,
`c.danger` icon and title; asks first). Then a `small` muted footnote 8 below, 16 in. Then the daemon's sections, each a `Heading` and a
`Group` of read-only rows (label, `value · source`), and the setting's help, when it has one,
under them in `caption` `c.muted`, 2 below.

Checklist: three groups with 20 radius; icons at x 36, titles at x 74; the danger row red; footnote
14/20 muted; no row shorter than 56.

### 4.12 Setup and sign-in (`Setup.tsx`)

- 24 side padding, top 32, at most 480 wide and centred (tablets, the web). `Mark` 48; 16 gap;
  `zephyr` in `display` `c.strong`; 8 gap; the explanation `body` `c.muted`.
- Steps: a `Group` of three rows, each a 28 `c.accentSoft` circle with the number in `small` 600
  `c.accent`, 14 gap, `row` text.
- Fields: `TextField`s labelled `Address of your zephyr` (`zephyr address`), `One-time code`
  (`enrolment code`), `Name for this phone (optional)` (`device name`); 16 apart.
- Each error goes to the field it is about: a missing value to the empty field (the address
  first); a refused code to the code, with the helper about a new code under it; an unreachable
  host to the address. Any other error is a `Note` above the button.
- `Add this phone` primary md, full width, 24 above; when the phone has no screen lock (or cannot
  verify one) a `Note` says so above it, 12 apart, and the button is disabled when none can
  verify; the Tailscale note `small` muted centred 12 below.
- Sign-in: same head (host in `body` muted), `Sign in` primary, `Use another address or code`
  ghost, 12 apart.

Checklist: wordmark 30 regular; fields 52 tall with labels 13 medium muted 6 above; the code
field's rim warn after a wrong code; primary button full width 48.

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
- Don't add features zephyr lacks (attachments, voice, ratings, a conversation list).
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
- left: round button `Open menu` (`menu` icon)
- title: on chat a button `Choose model` showing `zephyr` and, after it in muted text, the
  current model and a `chevronDown`; it opens the model sheet (accounts and models from
  `zephyr.models`, a tap sets the model). Under the title the status line (`idle · MODEL`,
  `working · 0:12 · bash`), accessibilityLabel `status: …`, visible, not a live region (a hidden
  live region announces `working`/`idle` and `N waiting for approval`); `paused` beside it when
  paused. On other screens the title is the screen's name (plain text).
- right, on chat: a pill holding `New chat` (`edit` icon) and `More options` (`more` icon); the
  menu has `Undo last exchange` (`/undo`), `Compact conversation` (`/compact`), and `Pause zephyr`
  (`/pause`) or `Resume zephyr` (`/resume`) by `snapshot.paused`
- right, when approvals wait and the approvals screen is not shown: button `Approvals, N waiting`
  with a badge

Drawer (full screen over the app, slides in from the left; Android back, Escape and the close
button close it)
- top: `zephyr` (title) left; right a round button `Close menu` (`close` icon)
- a filled pill `New chat` (`edit` icon)
- screen entries with icons, role `tab`, selected state: `Chat`, `Approvals` (visible text
  `Approvals` with the badge; label `Approvals (N)` when N wait), `Activity`
- section `Upcoming`: the next jobs (`snapshot.jobs`: name, time) and scheduled cards, at most 5,
  each opens Activity; `Nothing scheduled` when none
- footer: an avatar circle (the device name's or host's first letter), the host, `connected` /
  `not connected`; a round button, role `tab`, label `Settings` (`settings` icon)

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
  button `Send message` enabled only with text and a link; while a run is busy a round button
  `Stop the agent` (`Stopping` after a tap), and Send still shown when there is text
- `Jump to latest` when scrolled up
- this channel's queued messages: one muted line above the composer `N queued: …`
- footer under the composer: `zephyr can make mistakes; it asks before sending or paying.`

Model sheet: header `Model`; models as radio rows by name; `Close model sheet`; `loading models`.

Approvals: rows `#ID CLASS · SUMMARY`, empty `nothing waits for you`; headings `Waiting`,
`Scheduled`; in the sheet, `From zephyr` on the daemon's card (its text kept apart from the
agent's words) and the row `What the agent says` (`chat` icon; `Hide what the agent says` when
open); the sheet's buttons `Approve` (hint: asks for the screen lock), `Approve once`,
`Deny`, `Cancel it`, `Close`; a done decision shows `✓ <daemon's text>` and the header
`#ID · handled`, then `Next: #N` and `Back to approvals`.
Activity: headings `Upcoming`, `Activity`; `nothing is scheduled`; `Older`.
Settings: `This phone` section, then the daemon's sections; push explained when off (`built
without push`), else a button showing `Turn on` / `Turn off`, labelled `Turn notifications on` /
`Turn notifications off`; `Sign out`, `Forget this phone` (asks first).
Setup and sign-in: textboxes `zephyr address`, `enrolment code`, `device name`; buttons
`Add this phone`, `Sign in`, `Use another address or code`.
