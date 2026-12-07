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
const dist = path.join(root, 'dist');
const SHOTS = process.env.SHOTS || '/tmp/claude-0/s/013560271446/scratchpad/mobile';
fs.mkdirSync(SHOTS, { recursive: true });

(async () => {
  if (!process.env.SKIP_EXPORT || !fs.existsSync(dist)) {
    execSync('npx expo export --platform web --output-dir dist', { cwd: root, stdio: 'inherit', env: { ...process.env, CI: '1' } });
  }
  const stub = await createStub({ dist });
  const get = async (p, body) => (await fetch(`http://${stub.host}${p}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const shot = (name) => page.screenshot({ path: path.join(SHOTS, name + '.png') });
  const step = (n) => console.log('ok  ' + n);
  const btn = (name) => page.getByRole('button', { name, exact: true });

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
    assert.equal((await get('/__test/state')).keys.length, 1);
    await shot('02-chat-after-enrol');
    step('enrol: registration verified by the stub (rpIdHash, origin, UP|UV|AT, id, ES256 SPKI)');

    // ---- chat: Enter is a newline, Send sends, reply streams ----
    const draft = page.getByRole('textbox', { name: 'message' });
    await draft.fill('first');
    await draft.press('Enter');
    await draft.pressSequentially('second');
    assert.equal(await draft.inputValue(), 'first\nsecond');
    assert.equal((await get('/__test/state')).prompts.length, 0);
    await draft.fill('héllo 한국어');
    await btn('Send message').click();
    await btn('Stop the agent').waitFor();
    await shot('03-streaming-with-stop');
    await page.getByText('You said').waitFor();
    await page.getByText('ls -la').waitFor();
    await page.getByText('https://example.com/x').waitFor();
    await page.getByText('안녕하세요!', { exact: false }).waitFor();
    await page.getByText(/^idle/).waitFor();
    assert.equal(await draft.inputValue(), '');
    assert.deepEqual((await get('/__test/state')).prompts, ['héllo 한국어']);
    await shot('04-chat-reply');
    step('chat: newline on Enter, send, streamed markdown reply (code, bold, link, Korean), Stop shown while busy');

    // ---- socket drop ----
    await get('/__test/drop');
    await page.getByText('not connected; trying again').waitFor();
    assert.equal(await btn('Send message').isDisabled(), true);
    await shot('05-offline-banner');
    await get('/__test/allow');
    await page.getByText('not connected; trying again').waitFor({ state: 'hidden', timeout: 15000 });
    step('socket drop: banner shown, Send disabled, banner clears on reconnect');

    // ---- approvals: approve (signed) ----
    const card = 'run #7: exec\nwhat: echo "안녕" > /tmp/x\nthe agent says: needed for the report\nexpires soon';
    await get('/__test/propose', { id: 7, summary: 'echo to file', card });
    await page.getByRole('tab', { name: 'Approvals (1)' }).click();
    await page.getByText('#7 run · echo to file').click();
    await page.getByText('what: echo "안녕" > /tmp/x', { exact: false }).waitFor();
    await page.waitForTimeout(500);
    await shot('06-approval-sheet');
    const before = (await get('/__test/state')).keys[0].count;
    await btn('Approve with fingerprint').click();
    await page.getByText('approved #7').waitFor();
    let s = await get('/__test/state');
    assert.deepEqual(s.decided, [{ id: 7, verb: 'ok', signed: true }]);
    assert.ok(s.keys[0].count > before, 'sign counter grew');
    await shot('07-approved');
    await btn('Close').click();
    await page.getByText('nothing waits for you').waitFor();
    step('approve: web_challenge -> signed assertion verified by the stub -> card resolved, counter grew');

    // ---- deny needs no signature ----
    await get('/__test/propose', { id: 8, summary: 'second', card: 'run #8: exec\nwhat: rm -rf nothing' });
    await page.getByText('#8 run · second').click();
    await btn('Deny').click();
    await page.getByText('denied #8').waitFor();
    s = await get('/__test/state');
    assert.deepEqual(s.decided[1], { id: 8, verb: 'no', signed: false });
    await btn('Close').click();
    step('deny: sent unsigned, card resolved');

    // ---- a cancelled biometric prompt signs nothing ----
    await get('/__test/propose', { id: 9, summary: 'third', card: 'run #9: exec\nwhat: ls' });
    await page.getByText('#9 run · third').click();
    await page.evaluate(() => { window.__denyBiometric = true; });
    await btn('Approve with fingerprint').click();
    await page.getByText('cancelled').waitFor();
    assert.equal((await get('/__test/state')).decided.length, 2);
    await page.evaluate(() => { window.__denyBiometric = false; });
    await shot('08-cancelled-prompt');
    await btn('Deny').click();
    await btn('Close').click();
    step('cancelled prompt: nothing approved');

    // ---- activity + settings render ----
    await page.getByRole('tab', { name: 'Activity' }).click();
    await page.getByText('bash ls ran').waitFor();
    await page.getByText('daily review').waitFor();
    await shot('09-activity');
    await page.getByRole('tab', { name: 'Settings' }).click();
    await page.getByText('this build has no google-services.json', { exact: false }).waitFor();
    await shot('10-settings');
    step('activity, upcoming and settings render; push explained as off');

    // ---- session lapses: sign in with the same key ----
    await get('/__test/expire');
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor({ timeout: 20000 });
    await shot('11-signin');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('tab', { name: 'Chat' }).waitFor();
    s = await get('/__test/state');
    assert.equal(s.loginCount, 1);
    await page.getByRole('tab', { name: 'Chat' }).click();
    await page.getByText('not connected; trying again').waitFor({ state: 'hidden', timeout: 15000 });
    step('sign-in: lapsed cookie -> login ceremony signed with the same key');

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
