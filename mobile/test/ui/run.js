// UI flow test: the real app (react-native-web build, software-key keystore shim) in Chromium
// against test/ui/stub-server.js. Run with `npm run test:ui`; screenshots go to $SHOTS.
'use strict';
const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createStub } = require('./stub-server');

const root = path.resolve(__dirname, '../..');
// DIST lets parallel runs build into their own folders (e.g. DIST=dist-chat).
const dist = path.join(root, process.env.DIST || 'dist');
const SHOTS = process.env.SHOTS || '/tmp/claude-0/s/013560271446/scratchpad/mobile';
fs.mkdirSync(SHOTS, { recursive: true });

(async () => {
  if (!process.env.SKIP_EXPORT || !fs.existsSync(dist)) {
    execSync(`npx expo export --platform web --output-dir ${path.relative(root, dist)}`, { cwd: root, stdio: 'inherit', env: { ...process.env, CI: '1' } });
  }
  const stub = await createStub({ dist });
  const get = async (p, body) => (await fetch(`http://${stub.host}${p}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2 });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const shot = (name) => page.screenshot({ path: path.join(SHOTS, name + '.png') });
  const step = (n) => console.log('ok  ' + n);
  const btn = (name) => page.getByRole('button', { name, exact: true });
  // Everything but the chat is reached through the drawer.
  const go = async (name) => {
    await btn('Open menu').click();
    await btn('Close menu').waitFor();
    // Settings is the footer's gear (a button marked current), the others the drawer's tabs.
    await page.getByRole(name === 'Settings' ? 'button' : 'tab', { name, exact: true }).click();
    await btn('Close menu').waitFor({ state: 'hidden' });
  };
  const prompts = async () => (await get('/__test/state')).prompts;
  const sent = async (text) => { for (let i = 0; i < 100; i++) { if ((await prompts()).includes(text)) return; await page.waitForTimeout(100); } assert.fail('prompt never sent: ' + text); };
  // The idle status is in the tree but not drawn (DESIGN-UI.md "Top bar"): wait for it to be attached.
  const status = (kind) => page.locator(`[aria-label^="status: ${kind}"]`);

  try {
    // ---- enrol ----
    await page.goto(`http://${stub.host}/`);
    // The Add this phone button is on screen without scrolling.
    const cta = await btn('Add this phone').boundingBox();
    assert.ok(cta && cta.y + cta.height <= 860, `Add this phone is above the fold (bottom ${cta && cta.y + cta.height})`);
    // A malformed address and an empty code are refused before anything is fetched, each under its field.
    await page.getByLabel('Address of your zephyr').fill('my zephyr');
    await btn('Add this phone').click();
    await page.getByText("That isn't an address", { exact: false }).waitFor();
    await page.getByText('Enter the code from zephyr.').waitFor();
    await shot('00-enrol-field-errors');
    await page.getByLabel('Address of your zephyr').fill('127.0.0.1:1');
    await page.getByText("That isn't an address", { exact: false }).waitFor({ state: 'hidden' });
    await page.getByLabel('One-time code').fill('ABCD-1234');
    await page.getByText('Enter the code from zephyr.').waitFor({ state: 'hidden' });
    // An address nothing answers on says so in words, not "Failed to fetch".
    await btn('Add this phone').click();
    await page.getByText("Can't reach 127.0.0.1:1. Check the address and that Tailscale is on.").waitFor();
    assert.equal((await get('/__test/state')).keys.length, 0, 'nothing enrolled from a bad address');
    step('setup: field errors before fetching, cleared on edit; an unreachable host in words; button above the fold');
    await page.getByLabel('Address of your zephyr').fill(stub.host);
    await page.getByLabel('One-time code').fill('WRONG-CODE');
    await btn('Add this phone').click();
    await page.getByText('wrong enrolment code').waitFor();
    // The refused field takes the keyboard once the attempt ends.
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'One-time code');
    await shot('01-enrol-wrong-code');
    await page.getByLabel('One-time code').fill('ABCD-1234');
    await page.getByLabel('Name for this phone').fill('testphone');
    await btn('Add this phone').click();
    await page.getByText('earlier answer').waitFor();
    // The UI face is loaded and used (Korean falls back to the system face).
    assert.ok(await page.evaluate(() => document.fonts.check('600 16px Figtree') && getComputedStyle(document.querySelector('[aria-label="message"]')).fontFamily.startsWith('Figtree')), 'Figtree is loaded and used');
    assert.equal((await get('/__test/state')).keys.length, 1);
    await shot('02-chat-after-enrol-history');
    step('enrol: registration verified by the stub (rpIdHash, origin, UP|UV|AT, id, ES256 SPKI)');

    // ---- New chat: /new, transcript clears, empty state ----
    await btn('New chat').click();
    await page.getByText('earlier answer').waitFor({ state: 'hidden' });
    await page.getByText('What should zephyr do?').waitFor();
    await page.getByText('zephyr can make mistakes', { exact: false }).waitFor();
    for (const t of ['Summarise what you did today', "What's scheduled this week?", 'Remind me tomorrow at 9 am']) await btn(t).waitFor();
    assert.deepEqual((await get('/__test/state')).prompts, ['/new']);
    await page.waitForTimeout(300); // the /new reply has arrived; on the empty state it is not shown
    assert.equal(await page.getByText('New conversation', { exact: true }).count(), 0, "/new's reply is not shown on the empty state");
    await shot('03-empty-state-after-new-chat');
    await btn('Remind me tomorrow at 9 am').click();
    const draft = page.getByRole('textbox', { name: 'message' });
    assert.equal(await draft.inputValue(), 'Remind me tomorrow at 9 am');
    assert.deepEqual((await get('/__test/state')).prompts, ['/new'], 'a suggestion sends nothing');
    await shot('03b-suggestion-in-composer');
    step('empty state after New chat: /new sent, notice shown, suggestions fill the composer and send nothing');

    // ---- chat: Enter is a newline, Send sends, reply streams ----
    await draft.fill('first');
    await draft.press('Enter');
    await draft.pressSequentially('second');
    assert.equal(await draft.inputValue(), 'first\nsecond');
    assert.equal((await get('/__test/state')).prompts.length, 1);
    await draft.fill('héllo 한국어');
    await btn('Send message').click();
    await btn('Stop the agent').waitFor();
    await status('working').first().waitFor();
    await shot('04-streaming-with-stop');
    await page.getByText('You said').waitFor();
    await page.getByText('ls -la').waitFor();
    await page.getByText('https://example.com/x').waitFor();
    await page.getByText('안녕하세요!', { exact: false }).waitFor();
    await status('idle').first().waitFor({ state: 'attached' });
    assert.equal(await draft.inputValue(), '');
    assert.deepEqual((await get('/__test/state')).prompts, ['/new', 'héllo 한국어']);
    await shot('05-chat-reply');
    // reply actions: Copy reply copies the text, Retry sends /retry (after the model and menu checks)
    await btn('Share reply').last().waitFor();
    const copy = btn('Copy reply').last();
    await copy.click();
    await page.getByText('Copied').or(page.getByLabel('Copied')).first().waitFor();
    assert.ok((await page.evaluate(() => navigator.clipboard.readText())).includes('안녕하세요'), 'clipboard holds the reply');
    assert.equal(await page.getByText('안녕하세요', { exact: false }).last().evaluate((el) => getComputedStyle(el).wordBreak), 'keep-all', 'Korean wraps between words');
    await shot('05b-reply-actions');
    // Reply, message and code actions are full 44 targets, side by side (DESIGN-UI.md "Action row").
    for (const n of ['Copy reply', 'Share reply', 'Edit last message', 'Copy message', 'Copy code']) {
      const b = await btn(n).last().boundingBox();
      assert.ok(b.width >= 44 && b.height >= 44, `${n} is a 44 target (${b.width}x${b.height})`);
    }
    // model sheet; its button is 44 tall to the touch, though drawn as one 24 line
    const pickModel = page.getByRole('button', { name: /choose model/i });
    assert.ok((await pickModel.boundingBox()).height >= 44, 'the model button is a 44 tall target');
    await pickModel.click();
    await page.getByText('Model', { exact: true }).first().waitFor();
    await page.getByText('other-model', { exact: true }).first().waitFor();
    // A long id: its short name as the title, the whole id under it (what tells variants apart), named by the whole id.
    const long = page.getByRole('radio', { name: 'anthropic/claude-sonnet-4-5-20250929-thinking', exact: true });
    await long.getByText('claude-sonnet-4-5-thinking', { exact: true }).waitFor();
    await long.getByText('anthropic/claude-sonnet-4-5-20250929-thinking', { exact: true }).waitFor();
    await page.waitForTimeout(400); // let the fade and slide finish so the shot shows the sheet
    await shot('05c-model-sheet');
    await page.getByText('other-model', { exact: true }).first().click();
    await sent('/model other-model');
    await page.locator('[aria-label^="status: idle"][aria-label*="other-model"]').first().waitFor({ state: 'attached' });
    await page.getByText('other-model', { exact: true }).first().waitFor({ state: 'hidden' }).catch(() => null);
    // The pill's halves are whole 44x44 targets.
    for (const n of ['New chat', 'More options']) {
      const b = await btn(n).boundingBox();
      assert.ok(b.width >= 44 && b.height >= 44, `${n} is a 44x44 target (${b.width}x${b.height})`);
    }
    // Reduced motion: the menu only fades (no scale), as the drawer and sheets do (no slide).
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await btn('More options').click();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('[role=menu]')).transform === 'none', null, { timeout: 2000 });
    await page.keyboard.press('Escape');
    await page.locator('[role=menu]').waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: null });
    // more menu
    await btn('More options').click();
    for (const t of ['Undo last exchange', 'Compact conversation', 'Pause zephyr']) await page.getByText(t, { exact: true }).first().waitFor();
    await page.waitForTimeout(400);
    await shot('05d-more-menu');
    await page.getByText('Compact conversation', { exact: true }).first().click();
    await sent('/compact');
    await page.getByText('Conversation compacted', { exact: true }).waitFor();
    await btn('Retry').last().click();
    await sent('/retry');
    // The stub drops the exchange and runs it again: the transcript holds it once, not twice.
    await btn('Stop the agent').waitFor();
    await btn('Stop the agent').waitFor({ state: 'hidden' });
    await page.getByText('Sending your last message again', { exact: true }).waitFor();
    assert.equal(await page.getByText('You said', { exact: false }).count(), 1, 'after Retry the reply shows once');
    // Edit last message: /undo, then the composer holds the last message we sent, and the exchange is gone
    await btn('Edit last message').last().click();
    await sent('/undo');
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="message"], [aria-label="message"]')?.value === 'héllo 한국어');
    assert.equal(await draft.inputValue(), 'héllo 한국어', 'Edit puts the last message in the composer');
    await page.getByText('You said', { exact: false }).waitFor({ state: 'hidden' });
    await page.getByText('What should zephyr do?').waitFor(); // nothing else was said since New chat
    await shot('05e-after-edit-undo');
    await draft.fill('');
    // Ctrl+Enter sends
    await draft.fill('ctrl enter works');
    await draft.press('Control+Enter');
    await sent('ctrl enter works');
    await btn('Stop the agent').waitFor();
    await btn('Stop the agent').waitFor({ state: 'hidden' });
    // Copy code puts the block's text on the clipboard
    await btn('Copy code').last().click();
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).trim(), 'ls -la', 'clipboard holds the code block');
    // Stop: the reply cut short is marked, and its open **bold** shows no raw marker
    await draft.fill('please stop here');
    await btn('Send message').click();
    await btn('Stop the agent').click();
    await page.getByText('Stopped', { exact: true }).waitFor();
    await btn('Stop the agent').waitFor({ state: 'hidden' });
    assert.ok(!(await page.getByText('please stop', { exact: false }).last().innerText()).includes('**'), 'no raw ** in a stopped reply');
    await shot('05f-stopped-reply');
    // A reply taller than the screen, then your next message: followed to the end, no Jump to latest
    const gapToEnd = () => page.evaluate(() => {
      const el = [...document.querySelectorAll('div')].filter((d) => d.scrollHeight > d.clientHeight + 10 && getComputedStyle(d).overflowY !== 'visible').sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
      return el.scrollHeight - el.scrollTop - el.clientHeight;
    });
    await draft.fill('tall reply');
    await btn('Send message').click();
    await page.getByText('Paragraph 15:', { exact: false }).waitFor();
    await btn('Stop the agent').waitFor({ state: 'hidden' });
    await draft.fill('ok thanks');
    await btn('Send message').click();
    await sent('ok thanks');
    await btn('Stop the agent').waitFor({ state: 'hidden' });
    await page.waitForTimeout(300);
    const followGap = await gapToEnd();
    assert.ok(followGap >= 0 && followGap < 80, `after a tall reply, your next message and its reply are followed to the end (gap ${followGap}px)`);
    assert.equal(await page.getByRole('button', { name: /jump to latest/i }).count(), 0, 'no Jump to latest after your own send');
    await shot('05g-followed-after-tall-reply');
    step('Retry and Edit redraw the transcript from the history (no stale exchange); a stopped reply is marked, no raw **; a send after a tall reply follows to the end');
    // Undo last exchange asks first (window.confirm on web); accept it for this step only
    const undos = async () => (await prompts()).filter((t) => t === '/undo').length;
    const undone = await undos();
    const accept = (d) => d.accept();
    page.on('dialog', accept);
    await btn('More options').click();
    await page.getByText('Undo last exchange', { exact: true }).first().click();
    for (let i = 0; i < 100 && (await undos()) === undone; i++) await page.waitForTimeout(100);
    page.off('dialog', accept);
    assert.equal(await undos(), undone + 1, 'Undo last exchange sent /undo after confirming');
    await page.getByText('ok thanks', { exact: false }).first().waitFor({ state: 'hidden' }); // the undone exchange leaves the screen
    await page.getByText('Last exchange undone', { exact: true }).waitFor();
    // Pause from the menu, the bar and status say so, Resume zephyr clears it
    await btn('More options').click();
    await page.getByText('Pause zephyr', { exact: true }).first().click();
    await sent('/pause');
    await page.getByText('zephyr is paused').waitFor();
    await page.locator('[aria-label^="status:"][aria-label*="paused"]').first().waitFor({ state: 'attached' });
    await btn('Resume zephyr').click();
    await sent('/resume');
    await page.getByText('zephyr is paused').waitFor({ state: 'hidden' });
    await page.getByText('Paused', { exact: true }).waitFor({ state: 'hidden' }); // a pause and its resume show nothing
    assert.equal(await page.getByText('Resumed', { exact: true }).count(), 0, 'no Resumed notice right after Paused');
    step('model sheet picks other-model (/model sent, status shows it); more menu sends /compact; Copy reply copies; Retry sends /retry');
    step('chat: newline on Enter, send, streamed markdown reply (code, bold, link, Korean), Stop shown while busy, status working -> idle');

    // ---- socket drop ----
    await get('/__test/drop');
    await page.getByText('not connected; trying again').waitFor();
    assert.equal(await btn('Send message').isDisabled(), true);
    // The chip is in the flow: the transcript's scroller starts under it, never behind it.
    const under = await page.evaluate(() => {
      const chip = document.querySelector('[role="alert"][aria-label="Not connected; trying again"]').getBoundingClientRect();
      const el = [...document.querySelectorAll('div')].filter((d) => d.scrollHeight > d.clientHeight + 10 && getComputedStyle(d).overflowY !== 'visible').sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
      return el.getBoundingClientRect().top - chip.bottom;
    });
    assert.ok(under >= 0, `the offline chip pushes the transcript down (${under}px)`);
    await shot('06-offline-banner');
    await get('/__test/allow');
    await page.getByText('not connected; trying again').waitFor({ state: 'hidden', timeout: 15000 });
    // The transcript is read again from the history: each turn's tool line is rebuilt (untimed).
    await page.getByText('1 tool · bash', { exact: true }).first().waitFor();
    step('socket drop: banner shown, Send disabled, banner clears on reconnect; tool lines rebuilt from history');

    // ---- approvals: approve (signed) ----
    // Shaped like gate.rs `card`; `signed` is it less the countdown, which the sheet shows (one source for the time left).
    const signed = '[zephyr] approve #7: outgoing command\ncommand: "echo \\"안녕\\" > /tmp/x"\nthe agent says: "needed for the report"\n/ok 7 · /ok 7 once · /no 7';
    await get('/__test/propose', { id: 7, summary: 'echo to file', card: signed + ' · expires in 24 h', signed, class: 'outbound', kind: 'run' });
    await btn('Approvals, 1 waiting').waitFor();
    // At 412 the compact count leaves `zephyr` its room.
    await btn('zephyr other-model, choose model').waitFor();
    assert.equal(await btn('Approvals, 1 waiting').locator('svg').count(), 1, 'the count has its shield');
    await shot('07-approvals-badge');
    await btn('Approvals, 1 waiting').click();
    await btn('Approvals, 1 waiting').waitFor({ state: 'hidden' });
    await shot('07b-approvals-list');
    // Approval text breaks between words (Korean) like chat text does.
    assert.equal(await btn('Approval 7, command: echo to file, expires in 23 hours').getByText('echo to file').evaluate((el) => getComputedStyle(el).wordBreak), 'keep-all', 'approval rows wrap between words');
    await btn('Approval 7, command: echo to file, expires in 23 hours').click();
    const sheet = page.getByRole('dialog', { name: 'Approval 7' });
    await sheet.getByRole('heading', { name: 'echo to file' }).waitFor();
    await page.waitForTimeout(500);
    assert.ok(await page.evaluate(() => !!document.querySelector('[aria-label="Open menu"]')?.closest('[inert]')), 'the page behind the sheet is inert');
    // A card opens on its subject, not on Close.
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'echo to file', 'the sheet opens with focus on the subject');
    // Every line of the signed card, in order, label and value apart; no countdown in the card.
    const text = await sheet.innerText();
    let at = -1;
    for (const part of ['[zephyr] approve #7: outgoing command', 'command\n"echo \\"안녕\\" > /tmp/x"', 'the agent says\n"needed for the report"', '/ok 7 · /ok 7 once · /no 7']) {
      const i = text.indexOf(part, at + 1);
      assert.ok(i > at, `the card's line part ${part} shows, after the one before it`);
      at = i;
    }
    assert.ok(!text.includes('expires in 24 h') && text.includes('#7 · expires in 23h'), 'the time left is said once, in the header');
    assert.ok(!text.includes('recipient'), 'a command card does not explain Approve once by a recipient');
    // What the buttons do sits right under the card, not pushed down onto them.
    const footLine = await sheet.getByText('/ok 7 · /ok 7 once · /no 7', { exact: true }).boundingBox();
    const hint = await sheet.getByText(/^Approving asks for your fingerprint/).boundingBox();
    assert.ok(hint.y - (footLine.y + footLine.height) < 60, `the hint is directly under the card (gap ${hint.y - (footLine.y + footLine.height)})`);
    // A bottom sheet as tall as its content: the buttons right under the hints, Approve once's caption at the
    // screen's bottom, the list dimmed above the sheet.
    const approveBox = await btn('Approve').boundingBox();
    const toButtons = approveBox.y - (hint.y + hint.height);
    assert.ok(toButtons >= 0 && toButtons < 48, `the buttons sit right under the hints (gap ${toButtons})`);
    const caption = await sheet.getByText('Approve once: asks again next time.', { exact: true }).boundingBox();
    assert.ok(860 - (caption.y + caption.height) < 40, `the sheet ends at the screen's bottom (${860 - (caption.y + caption.height)} under it)`);
    const closeBox = await btn('Close').boundingBox();
    assert.ok(closeBox.y > 120, `the sheet is no taller than its content (its header at ${closeBox.y})`);
    await shot('08-approval-sheet');
    await get('/__test/propose', { id: 6, summary: 'also waiting', card: 'run #6: exec\nwhat: true' });
    const before = (await get('/__test/state')).keys[0].count;
    await btn('Approve').click();
    await page.getByText('Approved', { exact: true }).waitFor();
    // What happens next, not the daemon's bare `approved #7` again.
    await page.getByText('zephyr runs it now; the result comes back in chat.', { exact: true }).waitFor();
    assert.equal(await page.getByText('approved #7').count(), 0, 'the bare reply is not repeated under Approved');
    let s = await get('/__test/state');
    assert.deepEqual(s.decided, [{ id: 7, verb: 'ok', signed: true }]);
    assert.ok(s.keys[0].count > before, 'sign counter grew');
    // One way on: Next while another card waits, no Back beside it; focus goes to it; the card's /ok foot is gone.
    await page.waitForFunction(() => (document.activeElement?.getAttribute('aria-label') || '').startsWith('Next approval: '));
    assert.equal(await btn('Back to approvals').count(), 0, 'the done state offers Next or Back, never both');
    assert.equal(await sheet.getByText('/ok 7 · /ok 7 once · /no 7', { exact: true }).count(), 0, 'a decided card drops its stale /ok foot');
    await shot('09-approved');
    // another card still waits: Next opens it (then deny it, so nothing waits below)
    await btn('Next approval: also waiting').click();
    await page.getByText('#6 ·', { exact: false }).first().waitFor();
    // The screen lock is explained until the first approval on this phone, not on every card.
    assert.equal(await page.getByText(/^Approving asks/).count(), 0, 'the fingerprint hint is gone after the first approval');
    await btn('Deny').click();
    await page.getByText('The agent was told no.', { exact: true }).waitFor();
    // The last card: Back to approvals is the one way out, and has focus.
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Back to approvals');
    assert.equal(await page.getByRole('button', { name: /^Next approval/ }).count(), 0, 'no Next once nothing waits');
    await shot('09b-denied-last');
    await btn('Close').click();
    await page.getByText('nothing waits for you').waitFor();
    step('approve: web_challenge -> signed assertion verified by the stub -> card resolved, counter grew');

    // ---- deny needs no signature ----
    await get('/__test/propose', { id: 8, summary: 'second', card: 'run #8: exec\nwhat: rm -rf nothing' });
    await page.getByRole('button', { name: /^Approval 8, command: second, / }).click();
    await btn('Deny').click();
    await page.getByText('The agent was told no.', { exact: true }).waitFor();
    s = await get('/__test/state');
    assert.deepEqual(s.decided[2], { id: 8, verb: 'no', signed: false });
    await btn('Close').click();
    step('deny: sent unsigned, card resolved');

    // ---- a cancelled biometric prompt signs nothing ----
    await get('/__test/propose', { id: 9, summary: 'third', card: 'run #9: exec\nwhat: ls' });
    await page.getByRole('button', { name: /^Approval 9, / }).click();
    await page.evaluate(() => { window.__denyBiometric = true; });
    await btn('Approve').click();
    await page.getByText('cancelled').waitFor();
    assert.equal((await get('/__test/state')).decided.length, 3);
    await page.evaluate(() => { window.__denyBiometric = false; });
    await shot('10-cancelled-prompt');
    // A signing failure shows a sentence, never the platform's raw error text.
    await page.evaluate(() => { window.__sign = crypto.subtle.sign; crypto.subtle.sign = () => Promise.reject(new DOMException('Invalid keyData: JWK raw', 'DataError')); });
    await btn('Approve').click();
    await page.getByText("Couldn't sign this approval. Try again.", { exact: true }).waitFor();
    assert.equal(await page.getByText('Invalid keyData', { exact: false }).count(), 0, 'the raw signing error is not shown');
    await page.evaluate(() => { crypto.subtle.sign = window.__sign; });
    assert.equal((await get('/__test/state')).decided.length, 3);
    await btn('Deny').click();
    await btn('Close').click();
    step('cancelled prompt: nothing approved');

    // ---- a card about to expire says so in its row ----
    await get('/__test/propose', { id: 34, summary: 'not urgent', card: 'run #34: exec\nwhat: true' });
    await get('/__test/propose', { id: 30, summary: 'soon gone', card: 'run #30: exec\nwhat: true', expires_in_secs: 120 });
    const expiring = page.getByRole('button', { name: /^Approval 30, / });
    await expiring.waitFor();
    // A card expiring within the hour is listed first, before one proposed earlier.
    const rows = await page.getByRole('button', { name: /^Approval \d+, / }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label').split(',')[0]));
    assert.deepEqual(rows, ['Approval 30', 'Approval 34'], 'expiring-soon cards go first');
    await get('/__test/unpropose', { id: 34 });
    await page.getByRole('button', { name: /^Approval 34, / }).waitFor({ state: 'hidden' });
    assert.ok((await expiring.innerText()).includes('expires soon'), 'the row of a card expiring in 120 s says expires soon');
    await shot('10b-approvals-expiring');
    // The time left counts down by itself, every second under 2 minutes.
    await expiring.getByText('expires soon, in 1m', { exact: false }).waitFor({ timeout: 5000 });
    await expiring.click();
    // Offline, nothing can be decided: the buttons wait for the connection.
    await get('/__test/drop');
    await page.getByText('Waiting for the connection', { exact: true }).waitFor();
    assert.equal(await btn('Approve').isDisabled(), true, 'Approve is disabled offline');
    await page.waitForTimeout(500); // the sheet's slide
    await shot('10c-approval-offline');
    await get('/__test/allow');
    await page.getByText('Waiting for the connection', { exact: true }).waitFor({ state: 'hidden', timeout: 15000 });
    assert.equal(await btn('Approve').isDisabled(), false, 'Approve is back once linked');
    await btn('Close').click();
    await page.waitForFunction(() => (document.activeElement?.getAttribute('aria-label') || '').startsWith('Approval 30, '));
    await expiring.click();
    await btn('Deny').click();
    await page.getByText('The agent was told no.', { exact: true }).waitFor();
    await btn('Close').click();
    await page.getByText('nothing waits for you').waitFor();
    // Closing the last card leaves focus on the screen's title.
    await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'heading' && document.activeElement.textContent === 'Approvals');
    step('approvals: a card expiring in 120 s shows expires soon in its row');

    // ---- an expired card cannot be decided; a card handled elsewhere only offers a way out ----
    await get('/__test/propose', { id: 31, summary: 'too late', card: 'run #31: exec\nwhat: true', expires_in_secs: 0 });
    await page.getByRole('button', { name: /^Expired approval 31, / }).click();
    // An expired card is settled: no dead buttons, one way out.
    await page.getByText('zephyr no longer takes an answer to this card.', { exact: true }).waitFor();
    await page.getByRole('dialog', { name: 'Approval 31' }).getByText('Expired', { exact: true }).waitFor();
    assert.equal(await btn('Approve').count() + await btn('Deny').count(), 0, 'an expired card has no dead buttons');
    assert.equal(await page.getByText(/^Approving asks/).count(), 0, 'nor hints');
    await page.waitForTimeout(500); // the sheet's slide
    await shot('10e-approval-expired');
    await btn('Back to approvals').click();
    // In the list it no longer waits: it sits under Expired.
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name: 'Expired', exact: true }).waitFor();
    assert.equal(await page.getByText('Waiting', { exact: true }).count(), 0, 'an expired card is not under Waiting');
    await shot('10e2-approvals-expired-list');
    await get('/__test/unpropose', { id: 31 });
    await page.getByText('nothing waits for you').waitFor();
    // A card gone from the list while open was handled elsewhere.
    await get('/__test/propose', { id: 32, summary: 'elsewhere', card: 'run #32: exec\nwhat: true' });
    await page.getByRole('button', { name: /^Approval 32, / }).click();
    await btn('Approve').waitFor();
    await get('/__test/unpropose', { id: 32 });
    await page.getByText('Handled elsewhere', { exact: true }).waitFor();
    assert.equal(await btn('Approve').count() + await btn('Deny').count(), 0, 'a card handled elsewhere has no dead buttons');
    assert.equal(await page.getByText(/^Approving asks/).count(), 0, 'nor hints');
    await page.waitForTimeout(500); // the sheet's slide
    await shot('10f-approval-handled-elsewhere');
    await btn('Back to approvals').click();
    await page.getByText('nothing waits for you').waitFor();
    step('approvals: an expired card is settled and listed under Expired; one handled elsewhere says so with Back to approvals');

    // ---- a scheduled card sits under its own heading ----
    await get('/__test/propose', { id: 20, summary: 'later', card: 'run #20: exec\nwhat: date', status: 'scheduled', due_at: Math.floor(Date.now() / 1000) + 3600 });
    await go('Approvals');
    await page.getByText('Scheduled', { exact: true }).first().waitFor();
    // Its sheet says what the buttons do to a delayed card, and offers Cancel it in Deny's place.
    await page.getByRole('button', { name: /^Scheduled approval 20, / }).click();
    await page.getByText(/^Goes ahead at .+ unless you cancel\. Approve runs it now; Cancel it stops it\.$/).waitFor();
    assert.equal(await btn('Deny').count(), 0, 'a scheduled card offers Cancel it, not Deny');
    await btn('Cancel it').waitFor();
    await page.waitForTimeout(500); // the sheet's slide
    await shot('10d-approval-scheduled');
    await btn('Close').click();
    await go('Chat');
    step('approvals: Next: #N opens the other waiting card; scheduled card under Scheduled');

    // ---- a draft survives a visit to another screen ----
    await go('Chat');
    await page.getByRole('textbox', { name: 'message' }).fill('half-written thought');
    await go('Activity');
    await go('Chat');
    assert.equal(await page.getByRole('textbox', { name: 'message' }).inputValue(), 'half-written thought');
    await page.getByRole('textbox', { name: 'message' }).fill('');
    step('draft kept across screens');

    // Attach: each picked file goes up raw and its line joins the draft, after what was typed.
    await page.getByRole('textbox', { name: 'message' }).fill('see these');
    const chooser = page.waitForEvent('filechooser');
    await btn('Attach a file').click();
    await (await chooser).setFiles([
      { name: 'notes ü.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
      { name: 'b.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') },
    ]);
    await page.waitForFunction(() => document.querySelector('[aria-label="message"]')?.value.includes('b.pdf]'));
    assert.equal(await page.getByRole('textbox', { name: 'message' }).inputValue(), 'see these\n[attached file: /home/zephyr/inbox/notes ü.txt]\n[attached file: /home/zephyr/inbox/b.pdf]');
    assert.deepEqual((await get('/__test/state')).uploads, [{ name: 'notes ü.txt', bytes: 5 }, { name: 'b.pdf', bytes: 8 }]);
    assert.equal(await btn('Attach a file').isDisabled(), false, 'attach is free again');
    await page.getByRole('textbox', { name: 'message' }).fill('');
    step('attach: two files uploaded raw, one at a time, each line added to the draft');

    // ---- activity + settings render ----
    await go('Activity');
    // The audit's tool and command, in mono, so `ls` never reads `Is`.
    assert.match(await page.getByText('bash ls -la', { exact: true }).evaluate((el) => getComputedStyle(el).fontFamily), /mono/, 'a command is mono');
    await page.getByText('Tool · main chat', { exact: true }).waitFor(); // the daemon's line, split into what (in words) and text
    await page.getByText('Setting changed', { exact: true }).waitFor();
    await page.getByText(/^#20 .+ · goes ahead at .+ unless you cancel$/).waitFor(); // a scheduled card under Upcoming
    await page.getByText('daily review').waitFor();
    await shot('11-activity');
    await go('Settings');
    await page.getByText('This build has no notifications', { exact: true }).waitFor();
    await page.getByText('Set by you', { exact: true }).waitFor(); // the daemon's source in plain words
    await page.getByText('Semi', { exact: true }).waitFor(); // a choice in sentence case
    // An approval class nobody set shows the value in effect and the preset it follows.
    await page.getByText('Ask', { exact: true }).waitFor();
    await page.getByText('From the Semi preset', { exact: true }).waitFor();
    // Sign out and Forget this phone come last, under the daemon's sections.
    assert.ok((await btn('Sign out').boundingBox()).y > (await page.getByText('Payments', { exact: true }).boundingBox()).y, 'sign out is after the daemon settings');
    await page.getByText('Change the others by asking zephyr in chat.', { exact: true }).waitFor();
    // The Model row opens the model sheet, which changes it.
    await page.getByRole('button', { name: /^Model, / }).click();
    await page.getByRole('radiogroup', { name: 'Model' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('radiogroup', { name: 'Model' }).waitFor({ state: 'hidden' });
    assert.equal(await page.getByText('Signing out turns notifications off', { exact: false }).count(), 0, 'no sign-out note about notifications this build lacks');
    await shot('12-settings');
    // Forget this phone asks first; dismissing it keeps the phone signed in.
    let asked = 0;
    page.once('dialog', (d) => { asked++; d.dismiss(); });
    await btn('Forget this phone').click();
    await page.waitForTimeout(300);
    assert.equal(asked, 1, 'forget asked for confirmation');
    await btn('Open menu').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Sign in', exact: true }).count(), 0);
    step('activity, upcoming and settings render; push explained as off');

    // ---- drawer: open, address and link state, close by Escape and button ----
    await btn('Open menu').click();
    await btn('Close menu').waitFor();
    await page.getByText(stub.host, { exact: false }).first().waitFor();
    await page.getByText('Connected', { exact: true }).last().waitFor();
    await page.getByText('Upcoming', { exact: true }).first().waitFor();
    await page.getByText('daily review').first().waitFor();
    await page.waitForTimeout(300);
    await shot('13-drawer-open');
    await page.keyboard.press('Escape');
    await btn('Close menu').waitFor({ state: 'hidden' });
    await btn('Open menu').click();
    await btn('Close menu').click();
    await btn('Close menu').waitFor({ state: 'hidden' });
    step('drawer: opens, shows address and connected, Upcoming job; closes on Escape and the Close menu button');

    // ---- session lapses: sign in with the same key ----
    await get('/__test/expire');
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor({ timeout: 20000 });
    await shot('14-signin');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Sign in', 'sign-in starts focused on Sign in');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await btn('Open menu').waitFor();
    s = await get('/__test/state');
    assert.equal(s.loginCount, 1);
    await go('Chat');
    await page.getByText('not connected; trying again').waitFor({ state: 'hidden', timeout: 15000 });
    step('sign-in: lapsed cookie -> login ceremony signed with the same key');

    // ---- a short window: the button follows the fields instead of covering them ----
    {
      const c3 = await browser.newContext({ viewport: { width: 320, height: 640 }, deviceScaleFactor: 2 });
      const p3 = await c3.newPage();
      await p3.goto(`http://${stub.host}/`);
      const name = await p3.getByLabel('Name for this phone').boundingBox();
      const add = await p3.getByRole('button', { name: 'Add this phone', exact: true }).boundingBox();
      assert.ok(name && add && add.y > name.y + name.height, `320x640: Add this phone sits after the fields (${name && name.y}, ${add && add.y})`);
      // Large text: the command has its own line and stays inside its panel, whole.
      await p3.evaluate(() => { document.body.style.zoom = '1.5'; });
      const fits = await p3.evaluate(() => {
        const cmd = [...document.querySelectorAll('div')].find((d) => d.textContent === '/web enrol phone' && !d.children.length);
        let panel = cmd.parentElement; while (panel && getComputedStyle(panel).overflow !== 'hidden') panel = panel.parentElement;
        const a = cmd.getBoundingClientRect(), b = (panel || document.body).getBoundingClientRect();
        return a.right <= b.right + 0.5 && a.left >= b.left && cmd.scrollWidth <= cmd.clientWidth + 1;
      });
      assert.ok(fits, '320x640 at zoom 1.5: /web enrol phone is inside its panel, not clipped');
      await p3.screenshot({ path: path.join(SHOTS, '14b-setup-320-zoom15.png') });
      await c3.close();
      step('setup at 320x640: the button scrolls after the fields');
    }

    // ---- narrow and tall viewports: enrol again, long history, no horizontal overflow ----
    for (const [label, width, height] of [['narrow', 360, 740], ['tall', 390, 844]]) {
      await get('/__test/history?n=15');
      const c2 = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
      const p2 = await c2.newPage();
      p2.on('pageerror', (e) => errors.push(String(e)));
      await p2.goto(`http://${stub.host}/`);
      await p2.getByLabel('Address of your zephyr').fill(stub.host);
      await p2.getByLabel('One-time code').fill('ABCD-1234');
      await p2.getByLabel('Name for this phone').fill('phone-' + label);
      await p2.getByRole('button', { name: 'Add this phone', exact: true }).click();
      await p2.getByText('answer 14', { exact: false }).first().waitFor();
      const overflow = () => p2.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      assert.ok(await overflow(), `${label}: no horizontal overflow in chat`);
      // Your own message, and the reply under it, are followed to the end of a long transcript.
      await p2.getByRole('textbox', { name: 'message' }).fill('follow me ' + label);
      await p2.getByRole('button', { name: 'Send message', exact: true }).click();
      await p2.getByRole('button', { name: 'Stop the agent', exact: true }).waitFor({ state: 'hidden', timeout: 15000 });
      await p2.waitForTimeout(300);
      const gap = await p2.evaluate(() => {
        const el = [...document.querySelectorAll('div')].filter((d) => d.scrollHeight > d.clientHeight + 10 && getComputedStyle(d).overflowY !== 'visible').sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
        return el ? el.scrollHeight - el.scrollTop - el.clientHeight : -1;
      });
      assert.ok(gap >= 0 && gap < 80, `${label}: transcript followed to the end after a send (gap ${gap}px)`);
      assert.ok((await p2.getByRole('textbox', { name: 'message' }).boundingBox()).height < 70, `${label}: composer back to one line after a send`);
      if (label === 'tall') { // scroll up (by hand: only the owner's own scroll leaves the end): Jump to latest appears, and brings the end back
        await p2.mouse.move(width / 2, height / 2);
        await p2.mouse.wheel(0, -4000);
        const jump = p2.getByRole('button', { name: 'Jump to latest', exact: true });
        await jump.waitFor();
        await jump.click();
        assert.equal(await p2.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'message', 'Jump to latest leaves focus in the composer');
        await p2.waitForTimeout(500);
        const gap2 = await p2.evaluate(() => {
          const el = [...document.querySelectorAll('div')].filter((d) => d.scrollHeight > d.clientHeight + 10 && getComputedStyle(d).overflowY !== 'visible').sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
          return el.scrollHeight - el.scrollTop - el.clientHeight;
        });
        assert.ok(gap2 >= 0 && gap2 < 80, `Jump to latest brings the end into view (gap ${gap2}px)`);
      }
      await p2.screenshot({ path: path.join(SHOTS, `15-${label}-chat-long-history.png`) });
      await p2.getByRole('button', { name: 'Open menu', exact: true }).click();
      await p2.getByRole('button', { name: 'Close menu', exact: true }).waitFor();
      await p2.waitForTimeout(300);
      assert.ok(await overflow(), `${label}: no horizontal overflow with the drawer open`);
      await p2.screenshot({ path: path.join(SHOTS, `16-${label}-drawer-open.png`) });
      await c2.close();
      step(`${label} ${width}x${height}: long history followed to the end after a send; drawer; no horizontal overflow`);
    }

    s = await get('/__test/state');
    assert.deepEqual(s.failures, [], 'stub saw no verification failures except those asserted');
    assert.deepEqual(errors, [], 'no page errors');
  } catch (e) {
    await shot('FAILED').catch(() => null);
    console.error('FAILED', e);
    console.error('stub failures', stub.st.failures, 'page errors', errors);
    process.exitCode = 1;
  } finally {
    await browser.close();
    stub.close();
  }
})();
