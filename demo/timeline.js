// The demo's script: a calm morning that moves through beats. sceneAt() is
// the whole office at one beat, worked out from the beat alone, so the
// presenter can jump to any beat in any order and get the same picture.
// Pure: no fs, no clock (the caller passes the times).

const BEATS = [
  { id: 'morning', title: 'A calm morning', says: 'Four orchestrators at work, plain agents on the Office tab. PiPi has the morning brief ready.' },
  { id: 'api-done', title: 'A worker finishes', says: 'Express delivery: the orders-api worker is done. Two board lines tick off and PR #231 opens.' },
  { id: 'permission', title: 'Stuck on a permission prompt', says: 'Express delivery: the shop-web worker wants to run the Playwright suite and waits for approval.' },
  { id: 'boss-asks', title: 'The boss needs you', says: 'Express delivery: the boss cannot pick the express fee on its own and puts the question to you.' },
  { id: 'slack', title: 'Someone in Slack waits on you', says: 'Lina asks in #express-delivery whether express makes Friday\'s campaign. The phone rings.' },
  { id: 'deploy', title: 'Ops watches a deploy', says: 'Checkout cache: PR #229 goes to prod and the ops agent sits down to watch it. All green.' },
  { id: 'alert', title: 'An alert fires', says: 'Checkout cache: 5xx on POST /checkout since the deploy. Red banner, chime, ops agent on its feet.' },
  { id: 'investigate', title: 'The investigation lands as a question', says: 'The worker found the cause, walks over to the boss, and the boss asks you: roll back or hotfix?' },
  { id: 'qa-review', title: 'QA review starts', says: 'Gift cards: the last task is done, so the QA reviewer sits down in the boss room.' },
  { id: 'qa-findings', title: 'QA has findings', says: 'Gift cards: changes requested (one must, one should). The boss hands them to the workers.' },
  { id: 'compact', title: 'Context fills up and compacts', says: 'Office tab: the flaky-test agent\'s paper pile spills over, then it compacts. The infra Codex agent finishes.' },
  { id: 'variants', title: 'Two variants side by side', says: 'Search ranking: variants a and b report their numbers; the boss suggests keeping b.' },
  { id: 'answers', title: 'You answered', says: 'Fee, permission, Slack and hotfix answered: everyone is back at work, the hotfix is being written.' },
  { id: 'qa-approved', title: 'QA approves', says: 'Gift cards: the fixes are in and the second review approves. All tasks done: confetti.' },
  { id: 'recovered', title: 'The alert recovers', says: 'Checkout cache: hotfix #233 is out, the error rate is back to normal, the banner goes with a Recovered notice.' },
  { id: 'wrap', title: 'Wrapping up', says: 'Express delivery: shop-web is done and PR #232 opens; every task is ticked. PiPi reminds you to merge.' },
];

const indexOf = (id) => {
  const i = BEATS.findIndex((b) => b.id === id);
  if (i === -1) throw new Error(`unknown beat ${id}`);
  return i;
};
const clampBeat = (i) => Math.max(0, Math.min(BEATS.length - 1, Number.isInteger(i) ? i : 0));
const nextBeat = (i) => clampBeat(i + 1);
const prevBeat = (i) => clampBeat(i - 1);

// "3", "qa-review" or "" → a beat index (1-based numbers, as DEMO.md lists them).
function parseBeat(value) {
  const s = String(value ?? '').trim();
  if (!s) return 0;
  if (/^\d+$/.test(s)) return clampBeat(Number(s) - 1);
  const i = BEATS.findIndex((b) => b.id === s);
  return i === -1 ? 0 : i;
}

// The beat key a presenter pressed: 'next' | 'prev' | 'start' | 'indicator' | null.
// input: Electron's before-input-event input.
function keyAction(input) {
  if (!input || input.type !== 'keyDown') return null;
  if (!input.alt && !input.control && !input.meta && !input.shift) {
    if (input.key === 'PageDown') return 'next';
    if (input.key === 'PageUp') return 'prev';
  }
  if (!input.meta || !input.shift || input.alt || input.control) return null;
  if (input.key === 'ArrowRight') return 'next';
  if (input.key === 'ArrowLeft') return 'prev';
  if (input.code === 'Digit0' || input.key === '0' || input.key === ')' || input.key === '=') return 'start';
  if (input.code === 'KeyB' || input.key.toLowerCase() === 'b') return 'indicator';
  return null;
}

// ---- the scene ----

const MIN = 60_000;
const BEAT_GAP = 3 * MIN; // how far back an earlier beat "happened", for times shown on screen

const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const fm = (fields, body) => `---\n${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n${body.trim()}\n`;
const task = (done, text, owner) => `- [${done ? 'x' : ' '}] ${text}${owner ? ` (@${owner})` : ''}`;
function board(title, updated, { tasks = [], blockers = [], questions = [], next = [] }) {
  return [
    `# ${title}`, `Updated: ${updated}`, '',
    '## Tasks', ...tasks, '',
    '## Blockers', ...(blockers.length ? blockers.map((b) => `- ${b}`) : ['- none']), '',
    '## Questions', ...(questions.length ? questions.map((q) => `- ${q}`) : ['- none']), '',
    ...(next.length ? ['## Next', ...next.map((n) => `- ${n}`), ''] : []),
  ].join('\n');
}

// i: the beat; enteredAt: when the presenter got to it; now: the snapshot's
// time (a few things change seconds after a beat starts, like a boss that
// works briefly and goes quiet again); persona: { name, handle }; at: when
// each beat was first entered ({ id: ms }), so times on screen stay put while
// the presenter steps back and forth. Beats not entered yet are estimated.
// Returns { agents: { role: { status, present, context } }, files: { path: text },
// prs: { role: pr }, usage, assistant, reminderDue }. File paths are relative
// to the orchestrators folder.
function sceneAt(i, { enteredAt, now = enteredAt, persona, at: firstAt = {} }) {
  i = clampBeat(i);
  const at = (id) => i >= indexOf(id);
  const only = (from, until) => at(from) && !at(until);
  const now_ = (id) => i === indexOf(id);
  // When an earlier beat happened, counted back from this one.
  const t = (id) => firstAt[id] ?? enteredAt - (i - indexOf(id)) * BEAT_GAP;
  const elapsed = now - enteredAt;
  // Busy for a few seconds after this beat starts, then quiet.
  const burst = (id, secs = 6) => now_(id) && elapsed < secs * 1000;
  // A board's "Updated:": the last of its beats so far, else minutes before the morning.
  const updated = (minsBefore, ...ids) => {
    const last = ids.filter((id) => at(id)).pop();
    return hhmm(last ? t(last) : t('morning') - minsBefore * MIN);
  };
  const u = persona;
  const agents = {};
  const files = {};
  const prs = {};
  const set = (role, status, context = null, present = true) => { agents[role] = { status, context, present }; };
  const ctx = (pct, compactedAt = null) => ({ pct: Math.min(97, Math.round(pct)), windowSize: 1_000_000, compactedAt });

  // ---- Express delivery: a ticket in two repos, a permission prompt, a question, Slack ----
  {
    const s = 'express-delivery';
    const api = `${s}-orders-api`, web = `${s}-shop-web`;
    set(`${s}/boss`, burst('api-done') || burst('answers') || burst('wrap') ? 'working' : 'idle', ctx(48 + 2 * i));
    set(`${s}/orders-api`, at('api-done') ? 'idle' : 'working', ctx(at('api-done') ? 71 : 58 + 4 * i));
    set(`${s}/shop-web`, only('permission', 'answers') ? 'blocked' : at('wrap') ? 'idle' : 'working', ctx(31 + 3 * i));
    set(`${s}/slack`, burst('slack', 5) || burst('answers', 4) ? 'working' : 'idle', ctx(9));
    const fee = `Express fee: a flat 49 kr, or free over 600 kr like standard delivery? The design shows both. (@${web})`;
    files[`${s}/BOARD.md`] = board('EKO-412 Express delivery', updated(12, 'api-done', 'permission', 'boss-asks', 'answers', 'wrap'), {
      tasks: [
        task(true, 'Read EKO-412 and the delivery slot design; split the work per repo'),
        task(at('api-done'), 'orders-api: reserve 2-hour express slots per postcode', api),
        task(at('api-done'), 'orders-api: tests green, PR #231 opened', api),
        task(at('answers'), 'shop-web: express option and slot picker at checkout', web),
        task(at('wrap'), 'shop-web: e2e suite green, PR opened', web),
      ],
      blockers: only('permission', 'answers') ? ['shop-web worker waits for approval to run the Playwright suite'] : [],
      questions: only('boss-asks', 'answers') ? [fee] : [],
      next: at('wrap') ? ['QA review of both PRs', 'Watch the deploy of #231 to prod (30 min)'] : [],
    });
    if (at('api-done')) files[`${s}/inbox/done/${api}-1797400310.md`] = fm({ kind: 'done', from: api }, 'Slots endpoint done: `POST /v1/express-slots/reserve`, 2-hour windows per postcode, 14 new tests. PR #231.');
    // The Slack watcher's memory and what it found.
    files[`${s}/slack/state.json`] = JSON.stringify({
      me: { id: 'U0EKO42', name: u.name },
      watches: {
        '#express-delivery': { channel: 'C0EXPRESS', last_ts: '1797401000.000100', summary: 'Express delivery for EKO-412' },
        'https://ekorre.slack.com/archives/C0EXPRESS/p1797300000123456': { channel: 'C0EXPRESS', thread_ts: '1797300000.123456', last_ts: '1797300000.123456', summary: 'Slot sizes with ops' },
      },
      last_check: iso(at('slack') ? t(at('answers') ? 'answers' : 'slack') : enteredAt - 4 * MIN),
      error: null,
    }, null, 2) + '\n';
    if (only('slack', 'answers')) {
      files[`${s}/slack/waiting/C0EXPRESS-1797401000.000100.md`] = fm({
        status: 'open', watch: '#express-delivery',
        link: 'https://ekorre.slack.com/archives/C0EXPRESS/p1797401000000100',
        author: 'Lina', asked: iso(t('slack') - MIN), found: iso(t('slack')),
        title: 'Will express delivery make Friday\'s campaign?', why: 'aimed at you',
      }, `@${u.name} marketing wants express delivery in Friday's newsletter. Will it be live by then, or should they hold it a week?`);
    }
    if (at('api-done')) prs[`${s}/orders-api`] = { number: 231, state: 'OPEN', url: 'https://github.com/ekorre/orders-api/pull/231' };
    if (at('wrap')) prs[`${s}/shop-web`] = { number: 232, state: 'OPEN', url: 'https://github.com/ekorre/shop-web/pull/232' };
  }

  // ---- Gift cards (a Pi orchestrator): the QA round ----
  {
    const s = 'gift-cards';
    const api = `${s}-orders-api`, app = `${s}-mobile-app`, qa = `${s}-qa`;
    const fixing = only('qa-findings', 'qa-approved');
    set(`${s}/boss`, burst('qa-findings') || burst('qa-approved') ? 'working' : 'idle');
    set(`${s}/orders-api`, fixing ? 'working' : 'idle');
    set(`${s}/mobile-app`, !at('qa-review') || fixing ? 'working' : 'idle');
    set(`${s}/qa`, now_('qa-review') || burst('qa-approved', 8) ? 'working' : 'idle', null, at('qa-review'));
    files[`${s}/BOARD.md`] = board('EKO-398 Gift cards', updated(25, 'qa-review', 'qa-findings', 'qa-approved'), {
      tasks: [
        task(true, 'orders-api: gift card balances and redemption', api),
        task(true, 'orders-api: refunds go back to the card', api),
        task(true, 'mobile-app: pay with a gift card at checkout', app),
        task(at('qa-review'), 'mobile-app: balance screen under Account', app),
        ...(at('qa-review') ? [task(at('qa-approved'), 'QA review of both worktrees', qa)] : []),
        ...(at('qa-findings') ? [
          task(at('qa-approved'), 'QA must: a partial refund can push the balance below zero', api),
          task(at('qa-approved'), 'QA should: format the balance with the shared money helper', app),
        ] : []),
      ],
      next: at('qa-approved') ? ['Open the PRs for orders-api and mobile-app'] : [],
    });
    if (at('qa-findings')) {
      files[`${s}/inbox/${qa}-1797402400.md`] = fm({ kind: 'review', from: qa, verdict: 'changes requested' }, `
Gift cards end to end: balances, redemption at checkout, refunds and the new balance screen. Clean and close to the repos' patterns; one real bug in refunds.

## orders-api
- must: src/giftcards/refund.ts:48 — a partial refund adds to the balance before the order total is checked, so it can go below zero — clamp against the captured amount first
- nit: src/giftcards/routes.ts:12 — unused import

## mobile-app
- should: src/account/GiftCardBalance.tsx:31 — formats kronor by hand — use formatMoney() from src/lib/money.ts like the cart does`);
    }
    if (at('qa-approved')) {
      files[`${s}/inbox/${qa}-1797403900.md`] = fm({ kind: 'review', from: qa, verdict: 'approved' }, `
Second round: the refund is clamped with a test for the partial case, and the balance screen uses formatMoney(). Nothing left that blocks the PRs.`);
    }
  }

  // ---- Checkout cache: ops watches a deploy, an alert, an investigation, a hotfix ----
  {
    const s = 'checkout-cache';
    const w = `${s}-orders-api`, ops = `${s}-ops`;
    set(`${s}/boss`, burst('alert') || burst('answers') || burst('recovered') ? 'working' : 'idle', ctx(39 + 2 * i));
    set(`${s}/orders-api`, now_('alert') || only('answers', 'recovered') ? 'working' : 'idle', ctx(44 + 2 * i));
    set(`${s}/ops`, 'working', ctx(14 + 4 * Math.max(0, i - indexOf('deploy'))), at('deploy'));
    const why = `5xx on POST /checkout since the deploy: roll back #229, or ship the one-line hotfix (zone version in the cache key) that is ready? (@${w})`;
    files[`${s}/BOARD.md`] = board('EKO-405 Checkout cache', updated(40, 'deploy', 'alert', 'investigate', 'answers', 'recovered'), {
      tasks: [
        task(true, 'orders-api: cache delivery zones in Redis for 10 minutes', w),
        task(true, 'PR #229 reviewed and merged'),
        task(at('recovered'), 'Deploy to prod and watch it for 30 minutes', at('deploy') ? ops : null),
        ...(at('answers') ? [task(at('recovered'), 'Hotfix: put the zone version in the cache key (PR #233)', w)] : []),
      ],
      blockers: only('alert', 'recovered') ? ['prod: 5xx on POST /checkout since the deploy (see the alert)'] : [],
      questions: only('investigate', 'answers') ? [why] : [],
      next: at('deploy') ? [] : ['Watch the deploy of #229 to prod (30 min)'],
    });
    if (at('alert')) {
      const opened = t('alert');
      files[`${s}/alerts/orders-api-1797401800.md`] = fm({
        status: at('recovered') ? 'resolved' : 'open', repo: 'orders-api', env: 'prod',
        title: `5xx on POST /checkout 3.8% since the ${hhmm(t('deploy'))} deploy (was 0.1%)`,
        link: 'https://grafana.ekorre.example/d/orders-api/checkout?from=now-1h',
        opened: iso(opened), from: ops,
      }, `5xx on POST /checkout went from 0.1% in the hour before the deploy to 3.8% on the last two checks.
Logs: "ZoneNotFound: zone 1148 not in cache" repeating since the deploy, only for postcodes moved to new zones last week.
Deploy run #1287, commit 9c41e7a.${at('recovered') ? `\n\nResolved ${hhmm(t('recovered'))}: back to 0.1% for five checks in a row after hotfix #233.` : ''}`);
      files[`${s}/inbox/done/${ops}-1797401801.md`] = fm({ kind: 'alert', from: ops }, 'Alert: 5xx on POST /checkout 3.8% since the deploy — details in alerts/orders-api-1797401800.md');
    }
    if (only('investigate', 'answers')) {
      files[`${s}/inbox/${w}-1797402000.md`] = fm({ kind: 'question', from: w }, `
Found it: the cache key is only the postcode. Postcodes that moved to a new zone last week get the old zone id from the cache, and checkout throws ZoneNotFound. Fix is one line: add the zone table version to the key. Roll back #229 instead, or hotfix?`);
    }
    prs[`${s}/orders-api`] = at('recovered')
      ? { number: 233, state: 'MERGED', url: 'https://github.com/ekorre/orders-api/pull/233' }
      : { number: 229, state: 'MERGED', url: 'https://github.com/ekorre/orders-api/pull/229' };
  }

  // ---- Search ranking (a Codex orchestrator): variants a and b side by side ----
  {
    const s = 'search-ranking';
    const a = `${s}-search-service-a`, b = `${s}-search-service-b`;
    set(`${s}/boss`, burst('variants', 8) ? 'working' : 'idle');
    set(`${s}/search-service-a`, at('variants') ? 'idle' : 'working');
    set(`${s}/search-service-b`, at('variants') ? 'idle' : 'working');
    files[`${s}/BOARD.md`] = board('EKO-377 Search ranking', updated(15, 'variants'), {
      tasks: [
        task(true, 'Offline eval set: 4,000 queries from November with their clicks'),
        task(at('variants'), 'Variant a: BM25 field boosts (title ×3, brand ×2)', a),
        task(at('variants'), 'Variant b: rerank the top 50 with embeddings', b),
        task(at('variants'), at('variants') ? 'Compare: a nDCG@10 +3.1%; b +9.4%, but 38 ms slower at p95' : 'Compare both on the eval set'),
        task(false, 'Keep one variant and open the PR'),
      ],
      next: at('variants') ? ['Keep variant b, close variant a and open the PR', 'Run variant b on the Black Friday queries too'] : [],
    });
    if (at('variants')) {
      files[`${s}/inbox/done/${a}-1797403000.md`] = fm({ kind: 'done', from: a }, 'Variant a: nDCG@10 0.412 (+3.1%), no latency change.');
      files[`${s}/inbox/done/${b}-1797403020.md`] = fm({ kind: 'done', from: b }, 'Variant b: nDCG@10 0.437 (+9.4%), p95 +38 ms (cached embeddings).');
    }
  }

  // ---- Plain agents on the Office tab ----
  set('plain-next', at('wrap') ? 'done' : 'working', ctx(22 + 2 * i));
  const ci = indexOf('compact');
  set('plain-flaky', 'working', at('compact') ? ctx(6 + 3 * (i - ci), t('compact')) : ctx(84 + i));
  set('plain-redis', at('compact') ? 'idle' : 'working');
  set('plain-icons', only('permission', 'qa-findings') ? 'working' : 'idle');

  return {
    beat: BEATS[i],
    index: i,
    agents,
    files,
    prs,
    usage: { claudeSession: 28 + 3 * i, claudeWeek: 41 + i, codexSession: 64 + 1.5 * i, codexWeek: 55 + i },
    assistant: { morning: i === 0 },
    reminderDue: at('wrap'),
  };
}

// The first-entered times after entering beat i at now. Earlier beats that
// were skipped get a time too, spread between the last earlier beat that has
// one and now (or BEAT_GAP apart when none has), so times never run backwards.
function stampBeats(firstAt, i, now) {
  const out = { ...firstAt };
  if (out[BEATS[i].id] !== undefined) return out;
  out[BEATS[i].id] = now;
  let j = i - 1;
  while (j >= 0 && out[BEATS[j].id] === undefined) j--;
  for (let k = j + 1; k < i; k++) {
    out[BEATS[k].id] = j >= 0 ? Math.round(out[BEATS[j].id] + (now - out[BEATS[j].id]) * (k - j) / (i - j)) : now - (i - k) * BEAT_GAP;
  }
  return out;
}

// Every file any beat writes, so moving to a beat can delete the ones it does not have.
function allFiles(opts) {
  const out = new Set();
  for (let i = 0; i < BEATS.length; i++) for (const f of Object.keys(sceneAt(i, opts).files)) out.add(f);
  return out;
}

module.exports = { BEATS, indexOf, clampBeat, nextBeat, prevBeat, parseBeat, keyAction, sceneAt, stampBeats, allFiles, BEAT_GAP };
