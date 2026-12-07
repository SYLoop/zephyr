# The phone app's layout

A chat-first layout: one screen of conversation under a slim top bar, a drawer from the left for
everything else, and a pill composer at the bottom. Dark, near-black, zephyr's blue accent.
Colours, radii and the tap target are in `src/theme.ts`; icons are `src/ui/icons.tsx` (drawn
with Views, no icon font); buttons, rows, inputs and headings in `src/ui/kit.tsx`.

The daemon keeps saved conversations off the web channel (`attach::WEB_METHODS`), so the drawer
lists screens, not past conversations. New chat sends `/new` (`session.newChat()`).

## Files

| File | What |
| --- | --- |
| `App.tsx` | phases (loading, setup, signin, app), notification taps, the shell |
| `src/ui/Shell.tsx` | top bar, drawer, which screen is shown |
| `src/ui/Chat.tsx` | the conversation, its empty state and the composer |
| `src/ui/Approvals.tsx`, `Activity.tsx`, `Settings.tsx`, `Setup.tsx` | the other screens |

## Labels (tests and screen readers rely on these)

Top bar
- button `Open menu` (hamburger, left)
- title `zephyr`; under it the status line (`idle · MODEL`, `working · 0:12 · bash`), its
  accessibilityLabel `status: …`, live region polite; `paused` shown beside it when paused
- right, only on the chat screen: button `New chat`; on other screens the screen's name is the title
- right, when approvals wait and the approvals screen is not shown: button `Approvals, N waiting`
  with a badge

Drawer (left, 85% wide up to 320 dp, a scrim behind it; Android back and a tap on the scrim close it)
- button `Close menu` (the scrim)
- button `New chat`
- screen buttons, role `tab` with selected state: `Chat`, `Approvals` (label `Approvals (N)` when N
  wait), `Activity`, `Settings`
- footer: the daemon's address and `connected` / `not connected`

Chat
- empty transcript: the mark, header `What should zephyr do?`, and suggestion buttons (a tap fills
  the composer, never sends): `Summarise what you did today`, `What's scheduled this week?`,
  `Remind me tomorrow at 9 am`
- user messages: right-aligned bubbles (`c.panel`, `radius.bubble`), the channel above in muted
  text when it is not `web`/`you`
- agent text: full width, no bubble (Markdown); notices: a card; tool lines: a small muted line
- offline: a banner `not connected; trying again` under the top bar, Send disabled
- composer: one pill (`c.panel`, `radius.pill`): textbox `message`, placeholder `Ask zephyr`,
  multi-line (Enter is a newline); round button `Send message` (accent, arrow) enabled only with
  text and a link; while a run is busy a round button `Stop the agent` (square) sits beside it,
  and Send is still shown when there is text (it steers into the run)
- messages of this channel waiting: one muted line above the composer `N queued: …`

Approvals: rows `#ID CLASS · SUMMARY`, empty `nothing waits for you`; the sheet's buttons
`Approve` (hint: asks for the screen lock), `Approve once`, `Deny`, `Cancel it`, `Close`.
Activity: headings `Upcoming`, `Activity`; `nothing is scheduled`; `Older`.
Settings: `This phone` section, then the daemon's sections; push explained when off.
Setup and sign-in: textboxes `zephyr address`, `enrolment code`, `device name`; buttons
`Add this phone`, `Sign in`, `Use another address or code`.
