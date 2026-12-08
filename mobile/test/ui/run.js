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
    await page.getByRole('tab', { name, exact: true }).click();
    await btn('Close menu').waitFor({ state: 'hidden' });
  };
  const prompts = async () => (await get('/__test/state')).prompts;
  const sent = async (text) => { for (let i = 0; i < 100; i++) { if ((await prompts()).includes(text)) return; await page.waitForTimeout(100); } assert.fail('prompt never sent: ' + text); };
  const status = (kind) => page.locator(`[aria-label^="status: ${kind}"]`);

  try {
    // ---- enrol ----
    await page.goto(`http://${stub.host}/`);
    await page.getByLabel('zephyr address').fill(stub.host);
    await page.getByLabel('enrolment code').fill('WRONG-CODE');
    await btn('Add this phone').click();
    await page.getByText('wrong enrolment code').waitFor();
    await shot('01-enrol-wrong-code');
    await page.getByLabel('enrolment code').fill('ABCD-1234');
    await page.getByLabel('device name').fill('testphone');
    await btn('Add this phone').click();
    await page.getByText('earlier answer').waitFor();
    // The UI face is loaded and used (Korean falls back to the system face).
    assert.ok(await page.evaluate(() => document.fonts.check('600 16px Figtree') && getComputedStyle(document.querySelector('[aria-label="message"]')).fontFamily.startsWith('Figtree')), 'Figtree is loaded and used');
    assert.equal((await get('/__test/state')).keys.length, 1);
    await shot('02-chat-after-enrol-history');
    step('enrol: registration verified by the stub (rpIdHash, origin, UP|UV|AT, id, ES256 SPKI)');

    // ---- New chat: /new, transcript clears, empty state ----
    await btn('New chat').click();
    await page.getByText('new conversation from the next message', { exact: false }).waitFor();
    await page.getByText('earlier answer').waitFor({ state: 'hidden' });
    await page.getByText('What should zephyr do?').waitFor();
    await page.getByText('zephyr can make mistakes', { exact: false }).waitFor();
    for (const t of ['Summarise what you did today', "What's scheduled this week?", 'Remind me tomorrow at 9 am']) await btn(t).waitFor();
    assert.deepEqual((await get('/__test/state')).prompts, ['/new']);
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
    await status('idle').first().waitFor();
    assert.equal(await draft.inputValue(), '');
    assert.deepEqual((await get('/__test/state')).prompts, ['/new', 'héllo 한국어']);
    await shot('05-chat-reply');
    // reply actions: Copy reply copies the text, Retry sends /retry (after the model and menu checks)
    await btn('Share reply').last().waitFor();
    const copy = btn('Copy reply').last();
    await copy.click();
    await page.getByText('Copied').or(page.getByLabel('Copied')).first().waitFor();
    assert.ok((await page.evaluate(() => navigator.clipboard.readText())).includes('안녕하세요'), 'clipboard holds the reply');
    await shot('05b-reply-actions');
    // model sheet
    await btn('Choose model').click();
    await page.getByText('Model', { exact: true }).first().waitFor();
    await page.getByText('other-model', { exact: true }).first().waitFor();
    await page.waitForTimeout(400); // let the fade and slide finish so the shot shows the sheet
    await shot('05c-model-sheet');
    await page.getByText('other-model', { exact: true }).first().click();
    await sent('/model other-model');
    await page.locator('[aria-label^="status: idle"][aria-label*="other-model"]').first().waitFor();
    await page.getByText('other-model', { exact: true }).first().waitFor({ state: 'hidden' }).catch(() => null);
    // more menu
    await btn('More options').click();
    for (const t of ['Undo last exchange', 'Compact conversation', 'Pause zephyr']) await page.getByText(t, { exact: true }).first().waitFor();
    await page.waitForTimeout(400);
    await shot('05d-more-menu');
    await page.getByText('Compact conversation', { exact: true }).first().click();
    await sent('/compact');
    await btn('Retry').last().click();
    await sent('/retry');
    // Edit last message: /undo, then the composer holds the last message we sent
    await btn('Edit last message').last().click();
    await sent('/undo');
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="message"], [aria-label="message"]')?.value === 'héllo 한국어');
    assert.equal(await draft.inputValue(), 'héllo 한국어', 'Edit puts the last message in the composer');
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
    // Pause from the menu, the bar and status say so, Resume zephyr clears it
    await btn('More options').click();
    await page.getByText('Pause zephyr', { exact: true }).first().click();
    await sent('/pause');
    await page.getByText('zephyr is paused').waitFor();
    await page.locator('[aria-label^="status:"][aria-label*="paused"]').first().waitFor();
    await btn('Resume zephyr').click();
    await sent('/resume');
    await page.getByText('zephyr is paused').waitFor({ state: 'hidden' });
    step('model sheet picks other-model (/model sent, status shows it); more menu sends /compact; Copy reply copies; Retry sends /retry');
    step('chat: newline on Enter, send, streamed markdown reply (code, bold, link, Korean), Stop shown while busy, status working -> idle');

    // ---- socket drop ----
    await get('/__test/drop');
    await page.getByText('not connected; trying again').waitFor();
    assert.equal(await btn('Send message').isDisabled(), true);
    await shot('06-offline-banner');
    await get('/__test/allow');
    await page.getByText('not connected; trying again').waitFor({ state: 'hidden', timeout: 15000 });
    step('socket drop: banner shown, Send disabled, banner clears on reconnect');

    // ---- approvals: approve (signed) ----
    const card = 'run #7: exec\nwhat: echo "안녕" > /tmp/x\nthe agent says: needed for the report\nexpires soon';
    await get('/__test/propose', { id: 7, summary: 'echo to file', card });
    await btn('Approvals, 1 waiting').waitFor();
    await shot('07-approvals-badge');
    await btn('Approvals, 1 waiting').click();
    await btn('Approvals, 1 waiting').waitFor({ state: 'hidden' });
    await shot('07b-approvals-list');
    await page.getByText('#7 run · echo to file').click();
    await page.getByText('what: echo "안녕" > /tmp/x', { exact: false }).waitFor();
    await page.waitForTimeout(500);
    await shot('08-approval-sheet');
    await get('/__test/propose', { id: 6, summary: 'also waiting', card: 'run #6: exec\nwhat: true' });
    const before = (await get('/__test/state')).keys[0].count;
    await btn('Approve').click();
    await page.getByText('approved #7').waitFor();
    let s = await get('/__test/state');
    assert.deepEqual(s.decided, [{ id: 7, verb: 'ok', signed: true }]);
    assert.ok(s.keys[0].count > before, 'sign counter grew');
    await shot('09-approved');
    // another card still waits: Next opens it (then deny it, so nothing waits below)
    await btn('Next: #6').click();
    await page.getByText('#6 ·', { exact: false }).first().waitFor();
    await btn('Deny').click();
    await page.getByText('denied #6').waitFor();
    await btn('Close').click();
    await page.getByText('nothing waits for you').waitFor();
    step('approve: web_challenge -> signed assertion verified by the stub -> card resolved, counter grew');

    // ---- deny needs no signature ----
    await get('/__test/propose', { id: 8, summary: 'second', card: 'run #8: exec\nwhat: rm -rf nothing' });
    await page.getByText('#8 run · second').click();
    await btn('Deny').click();
    await page.getByText('denied #8').waitFor();
    s = await get('/__test/state');
    assert.deepEqual(s.decided[2], { id: 8, verb: 'no', signed: false });
    await btn('Close').click();
    step('deny: sent unsigned, card resolved');

    // ---- a cancelled biometric prompt signs nothing ----
    await get('/__test/propose', { id: 9, summary: 'third', card: 'run #9: exec\nwhat: ls' });
    await page.getByText('#9 run · third').click();
    await page.evaluate(() => { window.__denyBiometric = true; });
    await btn('Approve').click();
    await page.getByText('cancelled').waitFor();
    assert.equal((await get('/__test/state')).decided.length, 3);
    await page.evaluate(() => { window.__denyBiometric = false; });
    await shot('10-cancelled-prompt');
    await btn('Deny').click();
    await btn('Close').click();
    step('cancelled prompt: nothing approved');

    // ---- a card about to expire says so in its row ----
    await get('/__test/propose', { id: 30, summary: 'soon gone', card: 'run #30: exec\nwhat: true', expires_in_secs: 120 });
    const expiring = page.getByRole('button', { name: /^Approval 30, / });
    await expiring.waitFor();
    assert.ok((await expiring.innerText()).includes('expires soon'), 'the row of a card expiring in 120 s says expires soon');
    await shot('10b-approvals-expiring');
    await expiring.click();
    await btn('Deny').click();
    await page.getByText('denied #30').waitFor();
    await btn('Close').click();
    await page.getByText('nothing waits for you').waitFor();
    step('approvals: a card expiring in 120 s shows expires soon in its row');

    // ---- a scheduled card sits under its own heading ----
    await get('/__test/propose', { id: 20, summary: 'later', card: 'run #20: exec\nwhat: date', status: 'scheduled' });
    await go('Approvals');
    await page.getByText('Scheduled', { exact: true }).first().waitFor();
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

    // ---- activity + settings render ----
    await go('Activity');
    await page.getByText('bash ls ran').waitFor();
    await page.getByText('daily review').waitFor();
    await shot('11-activity');
    await go('Settings');
    await page.getByText('built without push', { exact: false }).waitFor();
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
    await page.getByText('connected', { exact: true }).last().waitFor();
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
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await btn('Open menu').waitFor();
    s = await get('/__test/state');
    assert.equal(s.loginCount, 1);
    await go('Chat');
    await page.getByText('not connected; trying again').waitFor({ state: 'hidden', timeout: 15000 });
    step('sign-in: lapsed cookie -> login ceremony signed with the same key');

    // ---- narrow and tall viewports: enrol again, long history, no horizontal overflow ----
    for (const [label, width, height] of [['narrow', 360, 740], ['tall', 390, 844]]) {
      await get('/__test/history?n=15');
      const c2 = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
      const p2 = await c2.newPage();
      p2.on('pageerror', (e) => errors.push(String(e)));
      await p2.goto(`http://${stub.host}/`);
      await p2.getByLabel('zephyr address').fill(stub.host);
      await p2.getByLabel('enrolment code').fill('ABCD-1234');
      await p2.getByLabel('device name').fill('phone-' + label);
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
      if (label === 'tall') { // scroll up: Jump to latest appears, and brings the end back
        await p2.evaluate(() => {
          const el = [...document.querySelectorAll('div')].filter((d) => d.scrollHeight > d.clientHeight + 10 && getComputedStyle(d).overflowY !== 'visible').sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
          el.scrollTop = 0;
        });
        const jump = p2.getByRole('button', { name: 'Jump to latest', exact: true });
        await jump.waitFor();
        await jump.click();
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
