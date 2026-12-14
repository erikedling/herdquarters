// What each desk's terminal shows at each beat: a believable recent screen of
// Claude Code, Codex, Pi or a shell, drawn as ANSI at the panel's size. The
// transcript grows with the beats (an entry has the beat it appears at), and
// the bottom shows what the agent is doing now: a spinner, a finished line or
// a permission prompt. Text the presenter typed is added under it.
const { BEATS, indexOf, BEAT_GAP } = require('./timeline');

const E = '\x1b[';
const c = {
  reset: `${E}0m`, bold: `${E}1m`, dim: `${E}38;5;244m`, text: `${E}38;5;252m`, white: `${E}97m`,
  green: `${E}38;5;114m`, red: `${E}38;5;203m`, orange: `${E}38;5;209m`, blue: `${E}38;5;111m`, purple: `${E}38;5;141m`,
  cyan: `${E}38;5;80m`, yellow: `${E}38;5;222m`, userBg: `${E}48;5;237m${E}38;5;252m`,
};
const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

// Wraps one styled line at width, keeping escape codes out of the count.
// Continuation lines get indent spaces.
function wrap(line, width, indent = 0) {
  if (width < 10 || strip(line).length <= width) return [line];
  const out = [];
  let cur = '', vis = 0, lastSpace = -1, lastSpaceVis = 0, active = '', activeAtSpace = '';
  const pad = ' '.repeat(indent);
  for (let k = 0; k < line.length; k++) {
    const ch = line[k];
    if (ch === '\x1b') {
      const m = line.slice(k).match(/^\x1b\[[0-9;?]*[A-Za-z]/);
      if (m) { cur += m[0]; active = m[0] === `${E}0m` ? '' : active + m[0]; k += m[0].length - 1; continue; }
    }
    if (vis >= width) {
      if (lastSpace > 0 && vis - lastSpaceVis < width / 2) {
        out.push(cur.slice(0, lastSpace) + c.reset);
        cur = pad + activeAtSpace + cur.slice(lastSpace + 1); vis = indent + (vis - lastSpaceVis - 1);
      } else { out.push(cur + c.reset); cur = pad + active; vis = indent; }
      lastSpace = -1;
    }
    if (ch === ' ' && vis > indent) { lastSpace = cur.length; lastSpaceVis = vis; activeAtSpace = active; }
    cur += ch; vis++;
  }
  out.push(cur);
  return out;
}

// ---- transcript entries, drawn per agent kind ----
const user = (text) => ({ t: 'user', text });
const say = (text) => ({ t: 'say', text });
const tool = (name, arg, out = [], ok = true) => ({ t: 'tool', name, arg, out: [].concat(out), ok });
const note = (text) => ({ t: 'note', text });

function drawClaude(e) {
  if (e.t === 'user') return e.text.split('\n').map((l, k) => [`${c.userBg}${k ? '  ' : '> '}${l} ${c.reset}`, 2]);
  if (e.t === 'say') return e.text.split('\n').map((l, k) => [k ? `  ${c.text}${l}${c.reset}` : `${c.white}⏺${c.reset} ${c.text}${l}${c.reset}`, 2]);
  if (e.t === 'note') return [[`${c.dim}${e.text}${c.reset}`, 2]];
  const head = `${e.ok ? c.green : c.red}⏺${c.reset} ${c.bold}${e.name}${c.reset}${c.text}(${e.arg})${c.reset}`;
  return [[head, 2], ...e.out.map((o, k) => [`  ${c.dim}${k ? '   ' : '⎿  '}${o}${c.reset}`, 5])];
}
function drawCodex(e) {
  if (e.t === 'user') return e.text.split('\n').map((l, k) => [`${c.userBg}${k ? '  ' : '› '}${l} ${c.reset}`, 2]);
  if (e.t === 'say') return e.text.split('\n').map((l, k) => [`${k ? '  ' : `${c.text}• `}${c.text}${l}${c.reset}`, 2]);
  if (e.t === 'note') return [[`${c.dim}${e.text}${c.reset}`, 2]];
  return [[`${e.ok ? c.green : c.red}•${c.reset} ${c.bold}${e.name === 'Bash' ? 'Ran' : e.name}${c.reset} ${c.cyan}${e.arg}${c.reset}`, 2], ...e.out.map((o, k) => [`  ${c.dim}${k ? '  ' : '└ '}${o}${c.reset}`, 4])];
}
function drawPi(e) {
  if (e.t === 'user') return [['', 0], ...e.text.split('\n').map((l, k) => [`${c.userBg} ${k ? ' ' : ''}${l} ${c.reset}`, 1])];
  if (e.t === 'say') return [['', 0], ...e.text.split('\n').map((l) => [`${c.text}${l}${c.reset}`, 0])];
  if (e.t === 'note') return [[`${c.dim}${e.text}${c.reset}`, 0]];
  return [['', 0], [`${e.ok ? c.green : c.red}${e.ok ? '✓' : '✗'}${c.reset} ${c.purple}${e.name.toLowerCase()}${c.reset} ${c.text}${e.arg}${c.reset}`, 2], ...e.out.map((o) => [`  ${c.dim}${o}${c.reset}`, 2])];
}
const DRAW = { claude: drawClaude, codex: drawCodex, pi: drawPi };

// footer: { working: 'Verb', took } | { blocked: { cmd, why } } | { idle: true, took }
function claudeFooter(f, { cols, cwd, at, input }) {
  const rule = `${c.dim}${'─'.repeat(cols)}${c.reset}`;
  const lines = [];
  if (f.working) lines.push(`${c.orange}✶ ${f.working}…${c.reset} ${c.dim}(${f.took || '1m 12s'} · ↓ ${f.tokens || '4.1k'} tokens · esc to interrupt)${c.reset}`, '');
  else if (f.took) lines.push(`${c.dim}✻ Worked for ${f.took} · done ${hhmm(at)}${c.reset}`, '');
  if (f.blocked) {
    return [...lines, rule,
      ` ${c.bold}Bash command${c.reset}`, '',
      `   ${c.text}${f.blocked.cmd}${c.reset}`, `   ${c.dim}${f.blocked.why}${c.reset}`, '',
      ` ${c.text}Do you want to proceed?${c.reset}`,
      ` ${c.blue}❯ 1. Yes${c.reset}`,
      `   ${c.text}2. Yes, and don't ask again for ${f.blocked.cmd.split(' ').slice(0, 3).join(' ')} commands in ${cwd}${c.reset}`,
      `   ${c.text}3. No, and tell Claude what to do differently ${c.dim}(esc)${c.reset}`];
  }
  return [...lines, rule, `${c.text}❯ ${input}${c.reset}${E}7m ${c.reset}`, rule, `  ${c.dim}⏵⏵ accept edits on (shift+tab to cycle)${c.reset}`];
}
function codexFooter(f, { input, ctxLeft = 58 }) {
  const lines = [];
  if (f.working) lines.push(`${c.cyan}◦${c.reset} ${c.bold}${f.working}${c.reset} ${c.dim}(${f.took || '1m 03s'} • esc to interrupt)${c.reset}`, '');
  else if (f.took) lines.push(`${c.dim}─ Worked for ${f.took} ─${c.reset}`, '');
  return [...lines, `${c.bold}›${c.reset} ${input ? `${c.text}${input}` : `${c.dim}Ask Codex to do anything`}${c.reset}`, '', `  ${c.dim}${ctxLeft}% context left · ? for shortcuts${c.reset}`];
}
function piFooter(f, { cols, cwd, input, model = 'claude-sonnet-5-5' }) {
  const rule = `${c.dim}${'─'.repeat(cols)}${c.reset}`;
  const lines = [''];
  if (f.working) lines.push(`${c.purple}⠋${c.reset} ${c.text}${f.working}…${c.reset} ${c.dim}(esc to abort)${c.reset}`);
  return [...lines, rule, `${c.text}> ${input}${c.reset}`, rule, `${c.dim}${cwd}${' '.repeat(Math.max(2, cols - cwd.length - 34))}↑18k ↓4.2k $0.31  ${model}${c.reset}`];
}

function header(kind, { cwd, model, cols }) {
  if (kind === 'codex') {
    const w = Math.min(cols - 2, 56);
    const fit = (s) => (strip(s).length > w - 1 ? `${strip(s).slice(0, w - 2)}…` : s);
    const row = (s) => `${c.dim}│${c.reset} ${fit(s)}${' '.repeat(Math.max(0, w - 1 - strip(fit(s)).length))}${c.dim}│${c.reset}`;
    return [`${c.dim}╭${'─'.repeat(w)}╮${c.reset}`, row(`${c.bold}>_ OpenAI Codex${c.reset} ${c.dim}(v0.71.0)${c.reset}`), row(''), row(`${c.dim}model:${c.reset}     gpt-5.5-codex high`), row(`${c.dim}directory:${c.reset} ${cwd.replace(/^\/Users\/[^/]+/, '~')}`), `${c.dim}╰${'─'.repeat(w)}╯${c.reset}`, ''];
  }
  if (kind === 'pi') return [`${c.purple}${c.bold} π ${c.reset}${c.dim} pi v0.42.1 · ${model || 'claude-sonnet-5-5'} · ${cwd.replace(/^\/Users\/[^/]+/, '~')}${c.reset}`];
  return [];
}

// ---- the scripts ----
// Each script is (ctx) => { entries: [[beatId, entry]...], footer }. ctx:
// { at(id), now_(id), t(id), u: persona, status, cwd }.
const brief = (role, repo, what) => `You are the ${repo} worker for ${role}. ${what} Write a done or question message to the boss's inbox, then wait.`;

const SCRIPTS = {
  'express-delivery/boss': ({ at, t, status, u }) => ({
    entries: [
      ['morning', user('EKO-412: express delivery. Customers pick a 2-hour slot at checkout; orders-api reserves it per postcode. The design is in the ticket.')],
      ['morning', say('I\'ll split it in two: orders-api gets the slot reservation endpoint, shop-web the express option and the slot picker at checkout.')],
      ['morning', tool('Bash', `herdr worktree create --repo orders-api --branch ${u.handle}/eko-412-express-delivery`, ['Created worktree, opened workspace "orders-api"'])],
      ['morning', tool('Bash', 'herdr agent start --name express-delivery-orders-api', ['started (claude)'])],
      ['morning', tool('Bash', 'herdr agent start --name express-delivery-shop-web', ['started (claude)'])],
      ['morning', tool('Write', 'BOARD.md', ['Wrote 5 tasks'])],
      ['morning', say('Both workers are on it. I\'ll wait for them and keep the board current.')],
      ['api-done', tool('Read', 'inbox/express-delivery-orders-api-1797400310.md', ['Read 3 lines'])],
      ['api-done', say('orders-api is done: POST /v1/express-slots/reserve, 2-hour windows per postcode, 14 new tests. Opening the PR.')],
      ['api-done', tool('Bash', 'gh pr create --fill', ['https://github.com/ekorre/orders-api/pull/231'])],
      ['api-done', tool('Update', 'BOARD.md', ['Ticked 2 tasks'])],
      ['api-done', say('PR #231 is open. shop-web is still on the slot picker.')],
      ['boss-asks', tool('Bash', 'herdr agent read express-delivery-shop-web', ['…the design shows two fees for express'])],
      ['boss-asks', say(`The design shows two express fees: a flat 49 kr, or free over 600 kr like standard delivery. That is a product call, so it is on the board for you.\n\nQuestion: a flat 49 kr, or free over 600 kr?`)],
      ['answers', user('Free over 600 kr, otherwise 49 kr. I approved the Playwright run too.')],
      ['answers', say('Got it. Passing the fee rule to the shop-web worker.')],
      ['answers', tool('Bash', 'herdr agent prompt express-delivery-shop-web "Fee: free over 600 kr, else 49 kr"', ['sent'])],
      ['wrap', tool('Read', 'inbox/express-delivery-shop-web-1797404400.md', ['Read 4 lines'])],
      ['wrap', say('All five tasks are done. PR #231 (orders-api) and #232 (shop-web) are open.\nWant a QA review of both before you merge?')],
    ],
    footer: status === 'working' ? { working: at('wrap') ? 'Writing the summary' : at('answers') ? 'Relaying the answer' : 'Opening the PR', took: '24s', tokens: '1.8k' } : { took: at('wrap') ? '2m 05s' : '1m 31s', at: t(at('wrap') ? 'wrap' : at('answers') ? 'answers' : at('boss-asks') ? 'boss-asks' : at('api-done') ? 'api-done' : 'morning') },
  }),
  'express-delivery/orders-api': ({ at, t, status }) => ({
    entries: [
      ['morning', user(brief('EKO-412 Express delivery', 'orders-api', 'Add an endpoint that reserves 2-hour express slots per postcode.'))],
      ['morning', say('Starting with the slot model, then the endpoint and its tests.')],
      ['morning', tool('Read', 'src/slots/model.ts', ['Read 112 lines'])],
      ['morning', tool('Update', 'src/slots/model.ts', ['Updated with 9 additions'])],
      ['morning', tool('Write', 'src/express/reserve.ts', ['Wrote 86 lines'])],
      ['morning', tool('Bash', 'npm test -- express', ['Tests: 12 passed, 2 failed', 'overlapping windows across midnight'], false)],
      ['morning', say('Two failures: slots that cross midnight overlap. Fixing the window math.')],
      ['api-done', tool('Update', 'src/express/window.ts', ['Updated with 6 additions and 3 removals'])],
      ['api-done', tool('Bash', 'npm test', ['Tests: 214 passed, 214 total'])],
      ['api-done', tool('Bash', 'git push -u origin HEAD', ['branch set up to track origin'])],
      ['api-done', say('Done: POST /v1/express-slots/reserve, 2-hour windows per postcode, 14 new tests. Reported to the boss.')],
    ],
    footer: status === 'working' ? { working: 'Fixing the midnight edge case', took: '2m 41s', tokens: '6.2k' } : { took: '18m 40s', at: t('api-done') },
  }),
  'express-delivery/shop-web': ({ at, t, status }) => ({
    entries: [
      ['morning', user(brief('EKO-412 Express delivery', 'shop-web', 'Add the express option and a slot picker at checkout, on the new orders-api endpoint.'))],
      ['morning', say('Plan: an Express option under Delivery, a slot picker for the next 48 hours, then e2e tests.')],
      ['morning', tool('Write', 'src/checkout/ExpressOption.tsx', ['Wrote 64 lines'])],
      ['morning', tool('Write', 'src/checkout/SlotPicker.tsx', ['Wrote 141 lines'])],
      ['morning', tool('Bash', 'npm run typecheck', ['no errors'])],
      ['permission', say('The slot picker works against the new endpoint locally. Running the express checkout e2e tests.')],
      ['answers', tool('Bash', 'npx playwright test e2e/checkout-express.spec.ts', ['9 passed (41s)'])],
      ['answers', user('From the boss: fee is free over 600 kr, otherwise 49 kr.')],
      ['answers', say('Adding the fee rule to the express option.')],
      ['answers', tool('Update', 'src/checkout/expressFee.ts', ['Updated with 12 additions'])],
      ['wrap', tool('Bash', 'npx playwright test', ['62 passed (2m 10s)'])],
      ['wrap', tool('Bash', 'gh pr create --fill', ['https://github.com/ekorre/shop-web/pull/232'])],
      ['wrap', say('PR #232 is open: express option, slot picker, the fee rule; e2e green. Reported to the boss.')],
    ],
    footer: status === 'blocked' ? { blocked: { cmd: 'npx playwright test e2e/checkout-express.spec.ts', why: 'Run the express checkout e2e tests' } }
      : status === 'working' ? { working: at('answers') ? 'Adding the fee rule' : 'Wiring the slot picker to the API', took: '3m 02s', tokens: '7.4k' } : { took: '41m 12s', at: t('wrap') },
  }),
  'express-delivery/slack': ({ at, t, status, u }) => {
    const waiting = at('slack') && !at('answers');
    return {
      entries: [
        ['morning', user('Check Slack now')],
        ['morning', tool('slack - slack_read_channel (MCP)', 'channel: "#express-delivery"', ['14 messages since the last check'])],
        ['morning', tool('slack - slack_read_thread (MCP)', 'Slot sizes with ops', ['no new replies'])],
        ['morning', say(waiting ? `1 waiting on ${u.name}: Lina asks in #express-delivery whether express makes Friday's campaign.\nWrote slack/waiting/C0EXPRESS-1797401000.000100.md` : at('answers') ? `${u.name} answered Lina in the channel; marked it answered. Nothing else waiting.` : `Nothing waiting on ${u.name}.`)],
      ],
      footer: status === 'working' ? { working: 'Reading #express-delivery', took: '6s', tokens: '0.9k' } : { took: '14s', at: t(at('answers') ? 'answers' : at('slack') ? 'slack' : 'morning') },
    };
  },

  'gift-cards/boss': ({ at, t, status }) => ({
    entries: [
      ['morning', say('Gift cards: three of four tasks are done. The mobile-app worker is on the last one, the balance screen.')],
      ['qa-review', say('All tasks done and QA review is on. Starting the reviewer in qa/.')],
      ['qa-review', tool('Bash', 'herdr agent start --kind pi --name gift-cards-qa', ['started (pi)'])],
      ['qa-findings', say('QA: changes requested.\n- must (orders-api): a partial refund can push the balance below zero\n- should (mobile-app): use formatMoney() for the balance\nHanding both to the workers.')],
      ['qa-findings', tool('Bash', 'herdr agent prompt gift-cards-orders-api "Fix QA must: clamp partial refunds"', ['sent'])],
      ['qa-findings', tool('Bash', 'herdr agent prompt gift-cards-mobile-app "Fix QA should: formatMoney"', ['sent'])],
      ['qa-approved', say('Second review: approved. Every task is done. Shall I open the PRs?')],
    ],
    footer: status === 'working' ? { working: 'Reading the review' } : {},
  }),
  'gift-cards/orders-api': ({ at, status }) => ({
    entries: [
      ['morning', say('Refunds now go back to the gift card. 31 tests added, all green. Reported to the boss.')],
      ['qa-findings', user('Fix QA must: src/giftcards/refund.ts:48, a partial refund can push the balance below zero. Clamp against the captured amount.')],
      ['qa-findings', tool('Edit', 'src/giftcards/refund.ts', ['clamped against the captured amount'])],
      ['qa-approved', tool('Bash', 'npm test -- giftcards', ['33 passed'])],
      ['qa-approved', say('Fixed with a test for the partial refund case. Reported to the boss.')],
    ],
    footer: status === 'working' ? { working: 'Writing the partial refund test' } : {},
  }),
  'gift-cards/mobile-app': ({ at, status }) => ({
    entries: [
      ['morning', user(brief('EKO-398 Gift cards', 'mobile-app', 'Add a gift card balance screen under Account.'))],
      ['morning', tool('Write', 'src/account/GiftCardBalance.tsx', ['Wrote 88 lines'])],
      ['qa-review', tool('Bash', 'npm test -- account', ['17 passed'])],
      ['qa-review', say('Balance screen done, with a pull-to-refresh. Reported to the boss.')],
      ['qa-findings', user('Fix QA should: format the balance with formatMoney() from src/lib/money.ts.')],
      ['qa-findings', tool('Edit', 'src/account/GiftCardBalance.tsx', ['uses formatMoney()'])],
      ['qa-approved', say('Done. The balance now formats like the cart. Reported to the boss.')],
    ],
    footer: status === 'working' ? { working: at('qa-findings') ? 'Switching to formatMoney()' : 'Building the balance screen' } : {},
  }),
  'gift-cards/qa': ({ at, status }) => ({
    entries: [
      ['qa-review', user('Review all worktrees of Gift cards against main.')],
      ['qa-review', tool('Bash', 'git -C orders-api diff --stat origin/main...HEAD', ['14 files changed, 612 insertions(+), 40 deletions(-)'])],
      ['qa-review', tool('Bash', 'git -C mobile-app diff --stat origin/main...HEAD', ['9 files changed, 388 insertions(+), 12 deletions(-)'])],
      ['qa-findings', say('Review written: changes requested (1 must, 1 should, 1 nit). Sent to the boss\'s inbox.')],
      ['qa-approved', user('Second round: both fixes are in. Review again.')],
      ['qa-approved', tool('Bash', 'git -C orders-api diff origin/main...HEAD -- src/giftcards/refund.ts', ['+  const amount = Math.min(refund, captured)'])],
      ['qa-approved', say('Approved. Sent to the boss\'s inbox.')],
    ],
    footer: status === 'working' ? { working: at('qa-approved') ? 'Reading the fixes' : 'Reading the diffs' } : {},
  }),

  'checkout-cache/boss': ({ at, t, status }) => ({
    entries: [
      ['morning', say(`PR #229 is merged. The deploy to prod is next; say "watch the deploy" and the ops agent will follow it.`)],
      ['deploy', user('Watch the deploy of #229 to prod for 30 min')],
      ['deploy', tool('Bash', 'herdr agent start --name checkout-cache-ops', ['started (claude)'])],
      ['deploy', say('Ops is following run #1287 and comparing against the hour before.')],
      ['alert', tool('Read', 'alerts/orders-api-1797401800.md', ['5xx on POST /checkout 3.8% since the deploy'])],
      ['alert', say('Ops raised an alert. Asking the orders-api worker to find the cause, read-only, no changes.')],
      ['alert', tool('Bash', 'herdr agent prompt checkout-cache-orders-api "Find the cause of the 5xx on POST /checkout. Read only."', ['sent'])],
      ['investigate', tool('Read', 'inbox/checkout-cache-orders-api-1797402000.md', ['Read 4 lines'])],
      ['investigate', say('Cause found: the cache key is only the postcode, so postcodes moved to a new zone get a stale zone id.\nQuestion for you: roll back #229, or ship the one-line hotfix?')],
      ['answers', user('Hotfix. Keep ops watching.')],
      ['answers', tool('Bash', 'herdr agent prompt checkout-cache-orders-api "Ship the hotfix"', ['sent'])],
      ['recovered', say('Hotfix #233 is out. Ops reports 5xx back at 0.1% for five checks in a row; the alert is resolved.')],
    ],
    footer: status === 'working' ? { working: 'Reading the alert', took: '12s', tokens: '1.1k' } : { took: '1m 04s', at: t(at('recovered') ? 'recovered' : at('investigate') ? 'investigate' : at('deploy') ? 'deploy' : 'morning') },
  }),
  'checkout-cache/orders-api': ({ at, t, status }) => ({
    entries: [
      ['morning', say('PR #229 merged: delivery zones are cached in Redis for 10 minutes. Waiting for the boss.')],
      ['alert', user('Find the cause of the 5xx on POST /checkout since the deploy. Read only: change nothing.')],
      ['alert', tool('Bash', 'aws logs tail /ecs/orders-api --since 15m --filter ZoneNotFound', ['ZoneNotFound: zone 1148 not in cache  (x412)'])],
      ['investigate', tool('Read', 'src/zones/cache.ts', ['Read 58 lines'])],
      ['investigate', say('Found it: the key is `zone:${postcode}`. Postcodes moved to a new zone last week get the old id from the cache.\nOne-line fix: add the zone table version to the key. Asked the boss: roll back or hotfix?')],
      ['answers', user('Ship the hotfix.')],
      ['answers', tool('Update', 'src/zones/cache.ts', ['Updated with 1 addition and 1 removal'])],
      ['answers', tool('Bash', 'npm test -- zones', ['Tests: 22 passed'])],
      ['recovered', tool('Bash', 'gh pr merge 233 --squash', ['Merged #233; deploy run #1291 succeeded'])],
      ['recovered', say('Hotfix merged and deployed. Reported to the boss.')],
    ],
    footer: status === 'working' ? { working: at('answers') ? 'Opening the hotfix PR' : 'Reading the checkout logs', took: '1m 50s', tokens: '5.0k' } : { took: '6m 12s', at: t(at('recovered') ? 'recovered' : at('investigate') ? 'investigate' : 'morning') },
  }),
  'checkout-cache/ops': ({ at, t }) => {
    const check = (n, line, ok = true) => note(`  ${ok ? `${c.green}✓` : `${c.red}✗`}${c.dim} ${hhmm(t('deploy') + n * 15_000)} check ${n}/120 · ${line}`);
    return {
      entries: [
        ['deploy', user('Watch the deploy of #229 (orders-api) to prod for 30 minutes.')],
        ['deploy', tool('Bash', 'gh run watch 1287', ['✓ build  ✓ test  ✓ deploy-prod (4m 12s)'])],
        ['deploy', say('Deploy is out. Comparing errors, latency and task health with the hour before, every 15 s.')],
        ['deploy', check(1, '5xx 0.1% · p95 212 ms · tasks 6/6')],
        ['deploy', check(2, '5xx 0.1% · p95 209 ms · tasks 6/6')],
        ['deploy', check(3, '5xx 0.1% · p95 214 ms · tasks 6/6')],
        ['alert', check(4, '5xx 2.9% · p95 230 ms · tasks 6/6', false)],
        ['alert', check(5, '5xx 3.8% · p95 236 ms · tasks 6/6', false)],
        ['alert', tool('Write', 'alerts/orders-api-1797401800.md', ['5xx on POST /checkout 3.8% since the deploy (was 0.1%)'])],
        ['alert', say('Alert raised: ZoneNotFound since the deploy, only for postcodes that changed zone. Told the boss.')],
        ['answers', check(14, '5xx 3.7% · waiting for the hotfix', false)],
        ['recovered', check(27, '5xx 0.1% · p95 211 ms · deploy #1291')],
        ['recovered', check(31, '5xx 0.1% · five in a row')],
        ['recovered', say('Marked the alert resolved. Watching until the 30 minutes are up.')],
      ],
      footer: { working: at('recovered') ? 'Watching (31 of 120 checks)' : at('alert') ? 'Watching (alert open)' : 'Watching the deploy', took: '7m 30s', tokens: '3.3k' },
    };
  },

  'search-ranking/boss': ({ at, status }) => ({
    entries: [
      ['morning', user('EKO-377: better search ranking. Try two approaches side by side and tell me which wins.')],
      ['morning', say('Two variants on their own worktrees: a (--a) tunes BM25 field boosts, b (--b) reranks the top 50 with embeddings. Both run the same offline eval.')],
      ['morning', tool('Bash', 'herdr worktree create --repo search-service --branch …--a / …--b', ['2 worktrees, 2 workers started'])],
      ['variants', say('Both are done:\n  a: nDCG@10 +3.1%, no latency cost\n  b: nDCG@10 +9.4%, p95 +38 ms with cached embeddings\nI\'d keep b: the latency stays inside the 150 ms budget. Suggestions are on the board.')],
    ],
    footer: status === 'working' ? { working: 'Comparing the variants' } : { took: '2m 18s' },
  }),
  'search-ranking/search-service-a': ({ at, status }) => ({
    entries: [
      ['morning', user('Variant a: tune BM25 field boosts. Run the offline eval and report nDCG@10 and p95.')],
      ['morning', tool('Bash', 'cargo test -p ranking', ['test result: ok. 214 passed'])],
      ['morning', tool('Bash', 'cargo run --bin eval -- --set november', ['… 2,400 / 4,000 queries'])],
      ['variants', say('Variant a: nDCG@10 0.412 (+3.1%), p95 unchanged. Reported to the boss.')],
    ],
    footer: status === 'working' ? { working: 'Running the eval' } : { took: '22m 40s' },
  }),
  'search-ranking/search-service-b': ({ at, status }) => ({
    entries: [
      ['morning', user('Variant b: rerank the top 50 with embeddings. Run the offline eval and report nDCG@10 and p95.')],
      ['morning', tool('Bash', 'cargo test -p rerank', ['test result: ok. 98 passed'])],
      ['morning', tool('Bash', 'cargo run --bin eval -- --set november --rerank', ['… 1,900 / 4,000 queries'])],
      ['variants', say('Variant b: nDCG@10 0.437 (+9.4%), p95 +38 ms with cached embeddings. Reported to the boss.')],
    ],
    footer: status === 'working' ? { working: 'Running the eval' } : { took: '31m 05s' },
  }),

  'plain-next': ({ at, t, status }) => ({
    entries: [
      ['morning', user('Upgrade shop-web to Next.js 16.2 and fix whatever breaks.')],
      ['morning', tool('Bash', 'npm install next@16.2 eslint-config-next@16.2', ['added 3 packages, changed 41'])],
      ['morning', tool('Bash', 'npm run build', ['Type error: cookies() now returns a Promise (6 files)'], false)],
      ['morning', say('Six files call cookies() synchronously. Updating them to await it.')],
      ['wrap', tool('Bash', 'npm run build', ['✓ Compiled 38 pages'])],
      ['wrap', say('All 38 pages build on Next.js 16.2. The cookies() change touched 6 files; tests are green.')],
    ],
    footer: status === 'working' ? { working: 'Updating cookies() calls', took: '4m 50s', tokens: '9.8k' } : { took: '1h 12m', at: t('wrap') },
  }),
  'plain-flaky': ({ at, status }) => ({
    entries: [
      ['morning', user('The Android login e2e test fails about one run in five. Find out why and fix it.')],
      ['morning', tool('Bash', 'for i in $(seq 20); do npx detox test e2e/login.test.ts; done', ['16 passed, 4 failed'])],
      ['morning', tool('Read', 'e2e/login.test.ts', ['Read 140 lines'])],
      ['morning', tool('Read', 'android/app/build/outputs/logs/detox-run-17.log', ['Read 2,804 lines'])],
      ['morning', say('The failures all time out waiting for the keyboard to close. Checking the soft keyboard handling.')],
      ['compact', note('✻ Conversation compacted (ctrl+o for history)')],
      ['compact', say('Picking up from the summary: the test taps Log in while the keyboard is still animating away.')],
      ['compact', tool('Update', 'e2e/login.test.ts', ['waits for the keyboard to close before tapping'])],
    ],
    footer: { working: at('compact') ? 'Running the test 20 times' : 'Reading the Detox logs', took: '3m 20s', tokens: '12.2k' },
  }),
  'plain-redis': ({ at, status }) => ({
    entries: [
      ['morning', user('Plan the Redis 7 upgrade for staging. Plan only, do not apply.')],
      ['morning', tool('Bash', 'terraform -chdir=envs/staging init -upgrade', ['Terraform has been successfully initialized'])],
      ['compact', tool('Bash', 'terraform -chdir=envs/staging plan -out redis7.plan', ['Plan: 0 to add, 3 to change, 0 to destroy.'])],
      ['compact', say('Plan saved to envs/staging/redis7.plan: the engine version, the parameter group and the alarm thresholds change. Nothing is destroyed.')],
    ],
    footer: status === 'working' ? { working: 'Running terraform plan' } : { took: '9m 12s' },
  }),
  'plain-icons': ({ at, status }) => ({
    entries: [
      ['morning', user('Export the new icon set to SVG and React components.')],
      ['morning', tool('Bash', 'npm run icons:export', ['212 icons exported'])],
      ['morning', say('Exported 212 icons to src/icons. The dark variants need the new tokens first.')],
      ['permission', user('The tokens are in. Do the dark variants too.')],
      ['qa-findings', say('Dark variants exported: 212 more icons. Storybook is updated.')],
    ],
    footer: status === 'working' ? { working: 'Exporting the dark variants' } : {},
  }),
};

// A boss the presenter restored or created in the demo.
SCRIPTS['restored/boss'] = ({ status }) => ({
  entries: [['morning', say('Back at my desk. I read BOARD.md and the inbox; tell me what to pick up next.')]],
  footer: status === 'working' ? { working: 'Reading the board' } : {},
});

// Agents that are not in the script: an empty session.
const FRESH = () => ({ entries: [], footer: {} });

const SHELLS = {
  'npm run dev': ({ u }) => [
    `${c.dim}${u.handle}@ekorre-mbp shop-web %${c.reset} npm run dev`, '',
    `${c.white}  ▲ Next.js 16.1.4${c.reset}`, `  - Local:        http://localhost:3000`, `  - Environments: .env.local`, '',
    ` ${c.green}✓${c.reset} Starting...`, ` ${c.green}✓${c.reset} Ready in 1204ms`,
    ` ${c.dim}GET / 200 in 312ms${c.reset}`, ` ${c.dim}GET /checkout 200 in 188ms${c.reset}`, ` ${c.dim}GET /api/cart 200 in 41ms${c.reset}`, ` ${c.dim}GET /checkout 200 in 96ms${c.reset}`,
  ],
};
SHELLS['cargo watch'] = ({ u }) => [
  `${c.dim}${u.handle}@ekorre-mbp search-service %${c.reset} cargo watch -x check`,
  `${c.dim}[Running 'cargo check']${c.reset}`, `   ${c.green}Compiling${c.reset} ranking v0.14.2`, `    ${c.green}Finished${c.reset} dev profile in 3.41s`, `${c.dim}[Finished running. Exit status: 0]${c.reset}`,
];
const shellPrompt = (u, cwd) => `${c.dim}${u.handle}@ekorre-mbp ${cwd.split('/').pop()} %${c.reset} `;

// The whole screen for one pane. info: { role, kind, label, cwd, model, status,
// i, enteredAt, persona, typed: [text], input, cols, rows }.
function screen(info) {
  const { kind, cwd, cols, rows } = info;
  const u = info.persona;
  if (!kind) {
    const base = SHELLS[info.label]?.({ u }) || [`${c.dim}Last login: ${new Date(info.enteredAt - 3600_000).toDateString()} on ttys004${c.reset}`];
    const typed = (info.typed || []).flatMap((t) => [`${shellPrompt(u, cwd)}${t}`]);
    const lines = [...base, ...typed, `${shellPrompt(u, cwd)}${info.input || ''}${E}7m ${c.reset}`];
    return frame(lines.flatMap((l) => wrap(l, cols)), cols, rows);
  }
  const i = info.i;
  const at = (id) => i >= indexOf(id);
  const now_ = (id) => i === indexOf(id);
  const t = (id) => info.at?.[id] ?? info.enteredAt - (i - indexOf(id)) * BEAT_GAP;
  const script = (SCRIPTS[info.role] || FRESH)({ at, now_, t, u, status: info.status, cwd });
  const draw = DRAW[kind] || drawClaude;
  const groups = [];
  for (const [from, e] of script.entries) if (at(from)) groups.push(Object.assign(draw(e), { note: e.t === 'note' }));
  for (const text of info.typed || []) {
    groups.push(draw(user(text)));
    groups.push(draw(say(info.role?.endsWith('/boss') ? 'Noted. I\'ll take that into account and keep the board current.' : 'OK, on it.')));
  }
  // Claude Code and Codex leave a blank line between entries; pi's drawing brings its own.
  const lines = header(kind, { cwd, model: info.model, cols }).flatMap((l) => wrap(l, cols));
  groups.forEach((g, k) => {
    if (kind !== 'pi' && (k || kind === 'claude') && !(g.note && groups[k - 1]?.note)) lines.push('');
    for (const [l, ind] of g) lines.push(...(l === '' ? [''] : wrap(l, cols - 1, ind)));
  });
  const f = script.footer || {};
  const foot = kind === 'codex' ? codexFooter(f, { input: info.input || '' })
    : kind === 'pi' ? piFooter(f, { cols, cwd: cwd.replace(/^\/Users\/[^/]+/, '~'), input: info.input || '', model: info.model || undefined })
      : claudeFooter(f, { cols, cwd, at: f.at || info.enteredAt, input: info.input || '' });
  return frame([...lines, '', ...foot.flatMap((l) => wrap(l, cols))], cols, rows);
}

// Keeps the bottom of a screen that is taller than the panel, like a
// terminal that scrolled; a short one starts at the top.
function frame(lines, cols, rows) {
  const shown = lines.length > rows ? lines.slice(lines.length - rows) : lines;
  return `${E}?25l${E}2J${E}H${shown.join('\r\n')}${c.reset}`;
}

// The plain text of a screen, for the desk tooltip (main's read-pane).
const plain = (ansi) => strip(ansi).replace(/\r/g, '');

module.exports = { screen, plain, wrap, strip, SCRIPTS, BEATS };
