// The demo's pristine data, written fresh into the scratch folder at every
// start and every "start over": the orchestrator folders the app reads, the
// archive, and a code folder of empty repos for the new-orchestrator wizard.
// The beat-by-beat files (boards, inbox, alerts, Slack) come from timeline.js.
const fs = require('node:fs');
const path = require('node:path');
const { REPOS } = require('./world');

const MARKER = '.herdquarters-demo';

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

// Archived orchestrators for the Restore dialog: [slug, name, days ago, reason, tasks done, tasks total].
const ARCHIVE = [
  ['eko-344-loyalty-points', 'EKO-344 Loyalty points', 2, 'closed', 6, 6],
  ['eko-361-apple-pay', 'EKO-361 Apple Pay', 4, 'closed', 5, 5],
  ['eko-366-substitutions', 'EKO-366 Substitutions', 6, 'boss workspace gone', 3, 7],
  ['eko-370-delivery-map', 'EKO-370 Delivery map', 9, 'closed', 4, 4],
  ['node-24-upgrade', 'Node 24 upgrade', 12, 'closed', 8, 8],
  ['eko-381-cart-sync', 'EKO-381 Cart sync', 15, 'interrupted', 2, 5],
  ['flaky-e2e-tests', 'Flaky e2e tests', 19, 'closed', 3, 3],
  ['eko-333-recipe-pages', 'EKO-333 Recipe pages', 26, 'closed', 9, 9],
  ['eko-389-login-rate-limit', 'EKO-389 Login rate limit', 33, 'closed', 4, 4],
  ['eko-352-receipts-pdf', 'EKO-352 Receipts as PDF', 41, 'closed', 5, 5],
];

const COLORS = ['#38c172', '#4f7cff', '#e4573d', '#f0862e'];

function seed(dataDir, world, now = Date.now()) {
  const P = world.persona;
  const orchDir = path.join(dataDir, 'orchestrators');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, MARKER), 'Scratch data for the Herdquarters demo. Deleted and written again at every start.\n');
  fs.rmSync(orchDir, { recursive: true, force: true });
  for (const o of world.orchestrators) {
    const f = path.join(orchDir, o.slug);
    write(path.join(f, 'orchestrator.json'), JSON.stringify({
      version: 2, name: o.name, slug: o.slug, color: o.color, status: 'running', created_at: o.created,
      boss: { workspace_id: o.boss, pane_id: `${o.boss}:p1`, agent: `${o.slug}-boss`, status: 'started' },
      root: world.code, branch: o.branch, base: null, agent: o.kind, qa: o.slug === 'gift-cards',
      repos: o.repos.map((r) => ({ name: r, path: `${world.code}/${r}`, branch: 'main' })),
    }, null, 2) + '\n');
    write(path.join(f, o.kind === 'claude' ? 'CLAUDE.md' : 'AGENTS.md'), `# You are the boss of the "${o.name}" orchestrator\n\n(Demo data: no agent reads this.)\n`);
    fs.mkdirSync(path.join(f, 'inbox', 'done'), { recursive: true });
    fs.mkdirSync(path.join(f, 'alerts'), { recursive: true });
    fs.mkdirSync(path.join(f, 'slack', 'waiting'), { recursive: true });
  }
  write(path.join(orchDir, 'express-delivery', 'slack', 'WATCHES.md'), [
    '# Slack watches', '', 'One per line: `- thread|channel|dm <Slack link, #channel or @name> — <why>`.', '',
    '- channel #express-delivery — the express delivery work',
    '- thread https://ekorre.slack.com/archives/C0EXPRESS/p1797300000123456 — slot sizes with ops', '',
  ].join('\n'));

  ARCHIVE.forEach(([slug, name, days, reason, done, total], k) => {
    const ended = new Date(now - days * 86400_000 - k * 3_700_000);
    const id = `${slug}-${ended.toISOString().replace(/[:.]/g, '-')}`;
    const f = path.join(orchDir, 'archive', id);
    write(path.join(f, 'orchestrator.json'), JSON.stringify({
      version: 2, name, slug, color: COLORS[k % COLORS.length], status: 'ended', created_at: new Date(ended - 2 * 86400_000).toISOString(),
      boss: { workspace_id: null, pane_id: null, agent: `${slug}-boss`, status: 'not_started' },
      root: world.code, branch: `${P.handle}/${slug}`, base: null, agent: 'claude',
      repos: [{ name: 'shop-web', path: `${world.code}/shop-web`, branch: 'main' }],
      ended_at: ended.toISOString(), ended_reason: reason,
    }, null, 2) + '\n');
    const tasks = Array.from({ length: total }, (_, n) => `- [${n < done ? 'x' : ' '}] Step ${n + 1} of ${name}`);
    write(path.join(f, 'BOARD.md'), `# ${name}\nUpdated: ${ended.toISOString().slice(0, 16).replace('T', ' ')}\n\n## Tasks\n${tasks.join('\n')}\n`);
    write(path.join(f, 'CLAUDE.md'), `# You are the boss of the "${name}" orchestrator\n`);
  });

  // Empty repos for the new-orchestrator wizard, which lists the git repos under a folder.
  const code = path.join(dataDir, 'code');
  for (const r of REPOS) write(path.join(code, r, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  for (const name of ['claude-projects', 'pi-sessions']) fs.mkdirSync(path.join(dataDir, name), { recursive: true });
}

// The corkboard: reminders and todos for the day, times counted from now so
// nothing fires during the demo except the reminder the timeline sets due.
const MERGE_NOTE = 'Merge the EKO-412 PRs';
function seedNotes(store, now = Date.now()) {
  const at = (days, h, m = 0) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d.getTime(); };
  const later = (hours) => Math.ceil((now + hours * 3600_000) / 900_000) * 900_000;
  const notes = [
    { title: MERGE_NOTE, due: later(4), color: 'mint', details: 'After QA. orders-api first, then shop-web.' },
    { title: 'Reply to Lina about the campaign date', color: 'orange', details: 'She needs it before the newsletter goes out on Thursday.' },
    { title: 'Pair with Tove on the slot picker', due: at(1, 14), color: 'pink' },
    { title: 'Book the Gift cards retro', due: at(1, 10), color: 'sky' },
    { title: 'Read the Redis 7 upgrade notes', color: 'lilac' },
    { title: 'Renew the staging certificate', due: at(4, 9), color: 'red' },
    { title: 'Write the gift cards release note', color: 'yellow', details: 'Balances, refunds to the card, the new Account screen.' },
    { title: 'Try the search eval on Black Friday queries', color: 'teal' },
    { title: 'Order a new keyboard', color: 'lime' },
    { title: 'Fika on Friday', color: 'paper' },
  ];
  notes.forEach((n, k) => store.create(n, now - (notes.length - k) * 60_000));
}

module.exports = { seed, seedNotes, MARKER, MERGE_NOTE, ARCHIVE };
