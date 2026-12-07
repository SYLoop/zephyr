# The phone app's layout

The owner's reference is Gemini's phone app: black, generous type, outline icons, round filled
top-bar buttons, a full-screen drawer, a greeting over a soft gradient glow, rich replies with an
action row. zephyr keeps its own identity: its mark, its blue-to-violet accent, its words. Never
use another product's name, logo, or the four-point sparkle. Reference screenshots (look at them):
`/tmp/claude-0/s/013560271446/scratchpad/ref/gemini-{empty,reply,drawer}.png`.

Tokens: `src/theme.ts` (`c` colours, `radius`, `type` sizes, `TARGET`). Icons: `src/ui/icons.tsx`
(`<Icon name=… size color/>`, `Mark`, `Glow`, `Badge`; outline SVG via react-native-svg). Shared
controls: `src/ui/kit.tsx`. No other new dependency without the lead.

The daemon keeps saved conversations off the web channel (`attach::WEB_METHODS`), so the drawer
lists screens and what is scheduled, not past conversations. New chat sends `/new`
(`session.newChat()`); other commands are sent as text the same way (`session.send('/undo')`).

## Look

- Black background; surfaces `c.panel`; 16 dp side margins; 8 dp spacing grid.
- Top bar 56 dp: round filled 44 dp buttons (`c.panel`); title in `type.title`.
- Greeting `type.greeting`, centred, the `Mark` above it (56), a `Glow` behind the lower half.
- Body text `type.body`; agent replies render headings, lists, bold, code, links, quotes.
- Motion: drawer and sheets 200–250 ms ease-out; pressed states lower opacity to 0.6.

## Files (one owner each)

| File | What |
| --- | --- |
| `src/ui/icons.tsx` | the icon set, the mark, the glow, the badge |
| `src/markdown.ts`, `src/ui/Markdown.tsx` | the reply renderer |
| `App.tsx`, `src/ui/Shell.tsx`, `src/ui/ModelSheet.tsx`, `src/ui/Menu.tsx` | top bar, drawer, model picker, ⋯ menu |
| `src/ui/Chat.tsx` | the conversation, its empty state, reply actions, the composer |
| `src/ui/Approvals.tsx`, `Activity.tsx`, `Settings.tsx`, `Setup.tsx`, `kit.tsx` | the other screens |
| `test/ui/*` | the flow test and its stub daemon |

## Labels (tests and screen readers rely on these; keep them exact)

Top bar
- left: round button `Open menu` (`menu` icon)
- title: on chat a button `Choose model` showing `zephyr` and, after it in muted text, the
  current model and a `chevronDown`; it opens the model sheet (accounts and models from
  `zephyr.models`, a tap sets the model). Under the title the status line (`idle · MODEL`,
  `working · 0:12 · bash`), accessibilityLabel `status: …`, not a live region (a hidden live
  region announces `working`/`idle` and `N waiting for approval`); `paused` beside it when paused.
  On other screens the title is the screen's name (plain text).
- right, on chat: a pill holding `New chat` (`edit` icon) and `More options` (`more` icon); the
  menu has `Undo last exchange` (`/undo`), `Compact conversation` (`/compact`), and `Pause zephyr`
  (`/pause`) or `Resume zephyr` (`/resume`) by `snapshot.paused`
- right, when approvals wait and the approvals screen is not shown: button `Approvals, N waiting`
  with a badge

Drawer (full screen over the app, slides in from the left; Android back, Escape and the close
button close it)
- top: `zephyr` (title) left; right a round button `Close menu` (`close` icon)
- a filled pill `New chat` (`edit` icon)
- screen entries with icons, role `tab`, selected state: `Chat`, `Approvals` (label
  `Approvals (N)` when N wait, with the badge), `Activity`
- section `Upcoming`: the next jobs (`snapshot.jobs`: name, time) and scheduled cards, at most 5,
  each opens Activity; `Nothing scheduled` when none
- footer: an avatar circle (the device name's or host's first letter), the host, `connected` /
  `not connected`; a round button, role `tab`, label `Settings` (`settings` icon)

Chat
- empty: `Mark`, header `What should zephyr do?`, the glow; suggestion rows with an icon each
  (a tap fills the composer, never sends): `Summarise what you did today` (`summary`),
  `What's scheduled this week?` (`calendar`), `Remind me tomorrow at 9 am` (`bell`)
- user messages: right-aligned bubbles (`c.panel`, `radius.bubble`), the channel above in muted
  text when it is not `web`/`you`
- agent replies: full width, Markdown; under each finished reply an action row of round icon
  buttons `Copy reply`, `Share reply`, and on the last reply `Retry` (`/retry`); a copied state
  shows `Copied` briefly
- notices: a card; tool lines: a small muted line with the `activity` icon
- offline: a banner `not connected; trying again`, Send disabled
- composer: one pill (`c.panel`, `radius.pill`): textbox `message`, placeholder `Ask zephyr`,
  multi-line (Enter is a newline); round button `Send message` (accent, `send`) enabled only with
  text and a link; while a run is busy a round button `Stop the agent` (`stop`) beside it, and
  Send still shown when there is text
- this channel's queued messages: one muted line above the composer `N queued: …`
- footer under the composer, caption size, muted: `zephyr can make mistakes; it asks before it
  sends, posts or pays.`

Approvals: rows `#ID CLASS · SUMMARY`, empty `nothing waits for you`; the sheet's buttons
`Approve` (hint: asks for the screen lock), `Approve once`, `Deny`, `Cancel it`, `Close`; a done
decision shows `✓ <daemon's text>` and the header `#ID · handled`.
Activity: headings `Upcoming`, `Activity`; `nothing is scheduled`; `Older`.
Settings: `This phone` section, then the daemon's sections; push explained when off (`built
without push`); `Sign out`, `Forget this phone` (asks first).
Setup and sign-in: textboxes `zephyr address`, `enrolment code`, `device name`; buttons
`Add this phone`, `Sign in`, `Use another address or code`.
