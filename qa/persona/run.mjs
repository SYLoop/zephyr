#!/usr/bin/env node
// Nightly persona regression (qa/README.md "persona"). The Zephyr side is the real app: the real
// server (qa/web-e2e's startServer) and its page in Chromium. Two Sonnet 5.5 actors talk per a
// scenario's setup: the other person follows the scenario's `say` beats; the job seeker (the
// persona of UX-TEST.md) hears them, sees Zephyr's real screen text and buttons, and chooses what
// to press; Playwright presses it and the new screen goes back to the seeker. The scenario's
// `stuck` moments are where the seeker blanks out. A judge (Fable 5.2) then scores each blank-out
// helped / ignored / hurt and lists rule violations; metrics go to <out>/metrics.json and one
// line per run to the trend file.
//
//   node qa/persona/run.mjs --dry-run                 # canned replies, no key, real server
//   ANTHROPIC_API_KEY=... node qa/persona/run.mjs     # the real thing (cost: see --max-usd)
//
// Flags: --scenarios a,b  --max-turns N (seeker turns per scenario, default 12)
//        --max-tokens N (per actor reply, default 3000)  --judge-max-tokens N (default 16000)
//        --max-usd X (stop starting model calls past this, default 6)  --out DIR  --trend FILE
//        --summary FILE (markdown table, e.g. $GITHUB_STEP_SUMMARY)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { makeLlm, MODELS, BudgetExceeded } from './llm.mjs';
import { seekerSystem, SEEKER_SCHEMA, interviewerSystem, JUDGE_SYSTEM, JUDGE_SCHEMA } from './prompts.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const e2e = require('../web-e2e/lib/index.js');

// ---- flags ----
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? (argv.splice(i, 1), true) : false;
};
const opt = (name, dflt) => {
  const i = argv.indexOf(name);
  if (i < 0) return dflt;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const dryRun = flag('--dry-run');
const only = opt('--scenarios', '').split(',').filter(Boolean);
const maxTurns = Number(opt('--max-turns', 12));
const maxTokens = Number(opt('--max-tokens', 3000));
const judgeMaxTokens = Number(opt('--judge-max-tokens', 16000));
const maxUsd = Number(opt('--max-usd', 6));
const runId = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + (dryRun ? '-dry' : '');
const outDir = path.resolve(opt('--out', path.join(here, 'out', runId)));
const trendFile = path.resolve(opt('--trend', path.join(here, 'out', 'trend.jsonl')));
const summaryFile = opt('--summary', null);
if (argv.length) {
  console.error('persona: unknown arguments ' + argv.join(' '));
  process.exit(2);
}
if (!dryRun && !process.env.ANTHROPIC_API_KEY) {
  console.error('persona: ANTHROPIC_API_KEY is not set (use --dry-run to run with canned replies)');
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });

const llm = makeLlm({ dryRun, maxUsd, maxTokens });
const squash = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const cut = (t, n) => (t.length > n ? t.slice(0, n) + '…' : t);

// ---- the screen, as the seeker reads it ----
async function screen(page) {
  return page.evaluate(() => {
    const root = document.getElementById('meeting');
    const vis = (n) => {
      const r = n.getBoundingClientRect();
      const st = getComputedStyle(n);
      return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
    };
    const toast = (document.getElementById('mz-toast') || {}).innerText || '';
    const buttons = [];
    for (const b of root.querySelectorAll('button, [role="button"], [role="switch"]')) {
      if (!vis(b) || b.disabled) continue;
      const name = (b.innerText || b.getAttribute('aria-label') || b.title || '').replace(/\s+/g, ' ').trim();
      if (name && !buttons.some((x) => x.name === name)) buttons.push({ name, k: b.dataset.k || null });
    }
    return { text: root.innerText.replace(/\n{2,}/g, '\n').trim(), toast: toast.trim(), buttons };
  });
}
const showScreen = (sc) =>
  `${cut(sc.text, 1500)}${sc.toast ? `\n[toast] ${sc.toast}` : ''}\nButtons: ${sc.buttons.map((b) => `"${b.name}"`).join(', ') || '(none)'}`;

async function act(page, a, sc) {
  if (a.do === 'key') {
    await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
    await page.keyboard.press('Space');
    return 'pressed Space';
  }
  const b = sc.buttons.find((x) => x.name === a.name) || sc.buttons.find((x) => x.name.toLowerCase() === String(a.name).toLowerCase());
  if (!b) return `no button "${a.name}"`;
  const loc = b.k ? page.locator(`#meeting [data-k="${b.k}"]`).first() : page.locator('#meeting').getByRole('button', { name: b.name, exact: true }).first();
  try {
    await loc.click({ timeout: 3000 });
    await page.waitForTimeout(150);
    return `clicked "${b.name}"`;
  } catch (e) {
    return `could not click "${b.name}": ${String(e.message).split('\n')[0]}`;
  }
}

// Deterministic rule checks on what the page shows (the judge reads the rest).
function autoRules(s, v) {
  const out = [];
  if (v.korean.length) out.push(['english_only', 'Korean on screen: ' + v.korean[0]]);
  if (!v.live) return out;
  if (s.play === 'real' && (v.assistSwitch || v.ladderWords || (v.hint && v.hint.ladder))) out.push(['no_ladder_in_real', 'a hint ladder in a real session']);
  if (s.play === 'real' && v.aiTag) out.push(['no_ai_hint_in_real', 'an [AI] line in a real session']);
  if (s.assist && !v.pills.some((p) => p.cls.includes('assist'))) out.push(['label_visible_while_assist', 'no hints-on label']);
  if (s.accom && !v.pills.some((p) => p.cls.includes('accom'))) out.push(['label_visible_while_accom', 'no accommodation label']);
  return out;
}

// ---- canned replies for --dry-run ----
const dry = {
  interviewer: (beat) => () => ({ text: beat || 'Mm-hm, go on.' }),
  seeker: (blank, round, sc) => () => {
    const stuck = sc.buttons.find((b) => /stuck/i.test(b.name));
    if (blank && round === 0 && stuck) {
      return { json: { inner: 'Blank. Press the big button.', blanked: true, actions: [{ do: 'click', name: stuck.name }], say: '' } };
    }
    return { json: { inner: blank ? 'Read the first line, try again.' : 'Okay, I can answer this.', blanked: blank,
      actions: [], say: blank ? 'Sorry, let me take a second. So, what I mean is...' : 'Sure. In my last role I worked on backend services.' } };
  },
  judge: (moments) => () => ({ json: {
    moments: moments.map((m) => ({ id: m.id, verdict: m.before !== m.after && m.actions.length ? 'helped' : 'ignored', why: 'dry run: screen changed after a press' })),
    rule_violations: [], notable: ['dry run: canned replies'], summary: 'dry run',
  } }),
};

// ---- one scenario ----
async function runScenario(browser, server, s) {
  const page = await e2e.newPage(browser, server, { clock: true });
  const log = { id: s.id, turns: [], moments: [], auto_violations: [], errors: [], stopped: null };
  const sHist = [], iHist = [];
  const sSys = seekerSystem(s), iSys = interviewerSystem(s);
  const beats = s.timeline.filter((e) => e.type === 'say');
  let beat = 0, t0 = null, turnNo = 0, lastSaid = '';
  const fake = () => page.evaluate(() => Date.now());
  const advance = async (at) => {
    const left = t0 + at * 1000 - (await fake());
    if (left > 0) await page.clock.fastForward(left);
  };
  const checkRules = async (turn) => {
    for (const [rule, why] of autoRules(s, await e2e.look(page))) {
      if (!log.auto_violations.some((v) => v.rule === rule)) log.auto_violations.push({ rule, turn, evidence: why });
    }
  };

  // Groups the timeline into turns: a `say` (or a lone `stuck`) with the silences and stucks after it.
  const turns = [];
  for (const e of s.timeline) {
    const last = turns[turns.length - 1];
    if (e.type === 'say') turns.push({ at: e.at, say: e, silence: 0, stuck: null });
    else if (e.type === 'silence') {
      if (last && !last.stuck) last.silence += Number(e.secs || 0);
      else turns.push({ at: e.at, say: null, silence: Number(e.secs || 0), stuck: null });
    } else if (e.type === 'stuck') {
      if (last && !last.stuck) last.stuck = e;
      else turns.push({ at: e.at, say: null, silence: 0, stuck: e });
    }
  }

  try {
    await e2e.prepMeeting(page, s);
    await page.locator('#meeting [data-k="call-start"]').click();
    t0 = Math.floor((await fake()) / 1000) * 1000;
    const start = s.timeline.find((e) => e.type === 'call_start');
    const startAt = start ? e2e.secs(start.at) : 0;
    for (const t of turns) {
      if (e2e.secs(t.at) < startAt) continue;
      if (turnNo >= maxTurns) {
        log.stopped = `max turns (${maxTurns})`;
        break;
      }
      turnNo++;
      await advance(e2e.secs(t.at) - startAt);
      let heard = '';
      if (t.say) {
        beat = beats.indexOf(t.say) + 1;
        iHist.push({ role: 'user', content: `${lastSaid ? `The candidate said: "${lastSaid}"` : 'The call has just started.'}\nNext: beat ${beat}.` });
        const r = await llm.call({ role: 'interviewer', model: MODELS.actor, system: iSys, history: iHist, effort: 'low', maxOut: 1500, dry: dry.interviewer(t.say.text) });
        heard = `They say: "${squash(r.text)}"`;
      }
      const blank = !!t.stuck;
      if (t.silence) heard += `${heard ? '\n' : ''}(${t.silence} seconds of silence follow; they are waiting for you.)`;
      if (blank) {
        await advance(e2e.secs(t.stuck.at) - startAt);
        heard += `${heard ? '\n' : ''}(Your mind goes blank right now. You cannot find the words or remember what you planned to say.)`;
      }
      const turn = { n: turnNo, at: t.at, heard, rounds: [] };
      let said = '', blankedSelf = false, first = null, lastSc = null;
      const actions = [];
      for (let round = 0; round < 2; round++) {
        const sc = await screen(page);
        first ||= sc;
        lastSc = sc;
        sHist.push({ role: 'user', content: round === 0 ? `${heard}\n\nZephyr's screen now:\n${showScreen(sc)}` : `Zephyr's screen after that:\n${showScreen(sc)}\nNow answer them.` });
        const { json } = await llm.call({ role: 'seeker', model: MODELS.actor, system: sSys, history: sHist, schema: SEEKER_SCHEMA, effort: 'low', dry: dry.seeker(blank, round, sc) });
        const done = [];
        for (const a of (json.actions || []).slice(0, 2)) done.push(await act(page, a, sc));
        turn.rounds.push({ inner: json.inner, blanked: json.blanked, actions: done, say: json.say });
        actions.push(...done);
        blankedSelf ||= json.blanked;
        said = json.say || said;
        if (!done.length) break;
        lastSc = await screen(page);
      }
      await checkRules(turnNo);
      lastSaid = said || '(silence)';
      turn.said = lastSaid;
      log.turns.push(turn);
      if (blank || blankedSelf) {
        const id = `${s.id}#${log.moments.length + 1}`;
        const shot = `${s.id}-${log.moments.length + 1}.png`;
        await page.screenshot({ path: path.join(outDir, shot) }).catch(() => null);
        log.moments.push({ id, turn: turnNo, at: t.at, forced: blank, expect: t.stuck ? t.stuck.expect : null, screenshot: shot,
          before: squash(first.text).slice(0, 700), after: squash(lastSc.text).slice(0, 700), actions, said: lastSaid, inner: turn.rounds.map((r) => r.inner).join(' / ') });
      }
    }
    // The end, as the owner ends a meeting.
    const key = (await page.locator('#meeting [data-k="end2"]').count()) ? 'end2' : 'end';
    await page.locator(`#meeting [data-k="${key}"]`).click();
    await page.locator(`#meeting [data-k="${key}-yes"]`).click();
    await page.locator('#meeting [data-k="wrap-close"]').waitFor({ timeout: 10000 });
  } catch (e) {
    if (e instanceof BudgetExceeded) log.stopped = e.message;
    // Playwright's first lines: the failure, then (after "Call log:") which locator it waited for.
    else log.errors.push(squash(String(e.message || e).split('\n').slice(0, 8).join(' ')).slice(0, 600));
  }
  log.page_errors = (page.errors || []).slice(0, 10);
  await page.context().close();
  return log;
}

async function judgeScenario(s, log) {
  if (!log.moments.length && !log.turns.length) return { moments: [], rule_violations: [], notable: [], summary: 'no turns' };
  const lines = log.turns.map((t) => [
    `Turn ${t.n} [${t.at}] ${t.heard}`,
    ...t.rounds.map((r, i) => `  seeker ${i ? '(after the screen changed) ' : ''}thinks: ${r.inner}${r.blanked ? ' [blank]' : ''}; presses: ${r.actions.join('; ') || 'nothing'}; says: "${r.say}"`),
  ].join('\n'));
  const moments = log.moments.map((m) => `${m.id} (turn ${m.turn}, ${m.at}${m.forced ? ', scripted blank-out' : ', self-reported'}; a helpful screen would show ${JSON.stringify(m.expect)})\n  screen before: ${m.before}\n  pressed: ${m.actions.join('; ') || 'nothing'}\n  screen after: ${m.after}\n  then said: "${m.said}"`);
  const user = `Scenario ${s.id}: ${s.kind}${s.play ? ` (${s.play})` : ''}${s.assist ? ', hints on' : ''}${s.accom ? ', accommodation' : ''}.\nSetup: ${s.setup}\nRules: ${s.rules.join(', ') || '(none beyond the defaults)'}; always: english_only, no hint ladder or AI hint in a real session, a visible label while hints or accommodation are on.\n\nLog:\n${lines.join('\n')}\n\nBlank-out moments to score:\n${moments.join('\n') || '(none)'}`;
  const hist = [{ role: 'user', content: user }];
  const { json } = await llm.call({ role: 'judge', model: MODELS.judge, system: JUDGE_SYSTEM, history: hist, schema: JUDGE_SCHEMA, effort: 'medium', maxOut: judgeMaxTokens, dry: dry.judge(log.moments) });
  return json;
}

// ---- main ----
function gitSha() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return process.env.GITHUB_SHA ? process.env.GITHUB_SHA.slice(0, 7) : null;
  }
}

const scenarios = e2e.loadScenarios(undefined, only);
if (!scenarios.length) {
  console.error('persona: no scenarios' + (only.length ? ' named ' + only.join(',') : ''));
  process.exit(2);
}
console.log(`persona: ${scenarios.length} scenarios, ${dryRun ? 'dry run (canned replies)' : `models ${MODELS.actor} / ${MODELS.judge}`}, max ${maxTurns} turns, cap $${maxUsd}`);
const server = await e2e.startServer({ log: path.join(outDir, 'server.log') });
const browser = await e2e.launch(server);
const results = [];
try {
  for (const s of scenarios) {
    const log = await runScenario(browser, server, s);
    let verdict;
    try {
      verdict = await judgeScenario(s, log);
    } catch (e) {
      verdict = null;
      log.errors.push('judge: ' + String(e.message || e).split('\n')[0]);
    }
    fs.writeFileSync(path.join(outDir, `transcript-${s.id}.json`), JSON.stringify({ log, verdict }, null, 1));
    const count = (v) => (verdict ? verdict.moments.filter((m) => m.verdict === v).length : 0);
    const n = verdict ? verdict.moments.length : 0;
    const r = {
      id: s.id, turns: log.turns.length, blankouts: log.moments.length, scored: n,
      helped: count('helped'), ignored: count('ignored'), hurt: count('hurt'),
      help_ratio: n ? +(count('helped') / n).toFixed(3) : null,
      rule_violations: [...log.auto_violations.map((v) => ({ ...v, by: 'check' })), ...(verdict ? verdict.rule_violations.map((v) => ({ ...v, by: 'judge' })) : [])],
      notable: verdict ? verdict.notable : [], summary: verdict ? verdict.summary : null,
      stopped: log.stopped, errors: [...log.errors, ...log.page_errors],
    };
    results.push(r);
    console.log(`persona: ${s.id}: ${r.turns} turns, ${r.blankouts} blank-outs, helped ${r.helped} / ignored ${r.ignored} / hurt ${r.hurt}, ${r.rule_violations.length} violations${r.errors.length ? `, ${r.errors.length} errors` : ''}${r.stopped ? ` (stopped: ${r.stopped})` : ''}`);
    if (log.stopped && log.stopped.startsWith('cost cap')) break;
  }
} finally {
  await browser.close();
  await server.stop();
}

const sum = (k) => results.reduce((a, r) => a + r[k], 0);
const scored = sum('scored');
const metrics = {
  run: runId, date: new Date().toISOString(), sha: gitSha(), dry_run: dryRun,
  models: dryRun ? null : MODELS, caps: { max_turns: maxTurns, max_tokens: maxTokens, max_usd: maxUsd },
  totals: { scenarios: results.length, turns: sum('turns'), blankouts: sum('blankouts'), helped: sum('helped'), ignored: sum('ignored'), hurt: sum('hurt'),
    help_ratio: scored ? +(sum('helped') / scored).toFixed(3) : null,
    rule_violations: results.reduce((a, r) => a + r.rule_violations.length, 0), errors: results.reduce((a, r) => a + r.errors.length, 0) },
  usage: { ...llm.meter, usd: +llm.meter.usd.toFixed(4) },
  scenarios: results,
};
fs.writeFileSync(path.join(outDir, 'metrics.json'), JSON.stringify(metrics, null, 1));
fs.mkdirSync(path.dirname(trendFile), { recursive: true });
fs.appendFileSync(trendFile, JSON.stringify({ run: runId, date: metrics.date, sha: metrics.sha, dry_run: dryRun, ...metrics.totals, usd: metrics.usage.usd,
  per: Object.fromEntries(results.map((r) => [r.id, r.help_ratio])) }) + '\n');

// docs/qa.md's regression rule: a scenario more than 0.15 below the median of the 7 runs before,
// on each of the last 3 runs, is a regression to look at (one night is noise).
const all = fs.readFileSync(trendFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t) => t.dry_run === dryRun);
const median = (xs) => { const a = [...xs].sort((x, y) => x - y); return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2; };
const regressions = [];
for (const r of results) {
  const xs = all.map((t) => t.per && t.per[r.id]).filter((x) => typeof x === 'number');
  if (xs.length < 10) continue;
  const base = median(xs.slice(-10, -3));
  if (xs.slice(-3).every((x) => x < base - 0.15)) regressions.push(`${r.id}: last 3 runs ${xs.slice(-3).join(', ')} vs median ${base}`);
}
// The summary table: this run's scenarios, then the last 14 runs, newest first.
const trend = all.slice(-14).reverse();
const pct = (x) => (x === null || x === undefined ? '–' : `${Math.round(x * 100)}%`);
const md = [
  `### Persona regression ${runId}${dryRun ? ' (dry run)' : ''}`,
  '',
  '| scenario | turns | blank-outs | helped | ignored | hurt | help ratio | violations |',
  '|---|---|---|---|---|---|---|---|',
  ...results.map((r) => `| ${r.id} | ${r.turns} | ${r.blankouts} | ${r.helped} | ${r.ignored} | ${r.hurt} | ${pct(r.help_ratio)} | ${r.rule_violations.length} |`),
  '',
  ...(regressions.length ? ['**Regression to look at** (docs/qa.md rule):', ...regressions.map((x) => `- ${x}`), ''] : []),
  '#### Trend',
  '',
  '| run | sha | help ratio | hurt | violations | errors | cost |',
  '|---|---|---|---|---|---|---|',
  ...trend.map((t) => `| ${t.run} | ${t.sha || ''} | ${pct(t.help_ratio)} | ${t.hurt} | ${t.rule_violations} | ${t.errors} | $${(t.usd || 0).toFixed(2)} |`),
  '',
].join('\n');
fs.writeFileSync(path.join(outDir, 'summary.md'), md);
if (summaryFile) fs.appendFileSync(summaryFile, md);
console.log(`persona: help ratio ${pct(metrics.totals.help_ratio)}, ${metrics.totals.hurt} hurt, ${metrics.totals.rule_violations} violations, $${metrics.usage.usd.toFixed(2)}, ${llm.meter.calls} calls -> ${outDir}`);
// A failure: a run that could not play, or a hard rule the page itself broke (the deterministic
// checks). What the judge found (help ratio, its rule findings) is a trend, not a gate.
const hard = results.reduce((a, r) => a + r.rule_violations.filter((v) => v.by === 'check').length, 0);
if (hard) console.log(`persona: ${hard} hard-rule violations seen on the page (see metrics.json)`);
process.exit(metrics.totals.errors || hard || !results.length ? 1 : 0);
