// The demo's invented company: Ekorre, a grocery delivery service. Every
// person, repo, ticket and path here is made up. persona: the presenter, who
// is "you" in the office; orchDir: where the demo's orchestrator folders live.
const path = require('node:path');

function personaFor(name = 'Fredrik') {
  const clean = String(name || '').trim() || 'Fredrik';
  const handle = clean.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '') || 'you';
  return { name: clean, handle, home: `/Users/${handle}` };
}

const REPOS = ['shop-web', 'orders-api', 'mobile-app', 'search-service', 'infra', 'design-system'];

// The four running orchestrators. kind is the agent they run; workers are
// [repo, variant] pairs (variant: the --a/--b suffix of a second checkout).
const ORCHS = [
  { slug: 'express-delivery', name: 'EKO-412 Express delivery', ticket: 'eko-412-express-delivery', color: '#f2c531', kind: 'claude', created: '2026-12-15T08:41:00Z', repos: ['orders-api', 'shop-web'], workers: [['orders-api'], ['shop-web']] },
  { slug: 'gift-cards', name: 'EKO-398 Gift cards', ticket: 'eko-398-gift-cards', color: '#ff7ab6', kind: 'pi', created: '2026-12-14T09:12:00Z', repos: ['orders-api', 'mobile-app'], workers: [['orders-api'], ['mobile-app']] },
  { slug: 'checkout-cache', name: 'EKO-405 Checkout cache', ticket: 'eko-405-checkout-cache', color: '#2bb3a3', kind: 'claude', created: '2026-12-15T13:20:00Z', repos: ['orders-api'], workers: [['orders-api']] },
  { slug: 'search-ranking', name: 'EKO-377 Search ranking', ticket: 'eko-377-search-ranking', color: '#8a5cf6', kind: 'codex', created: '2026-12-16T07:55:00Z', repos: ['search-service'], workers: [['search-service', 'a'], ['search-service', 'b']] },
];

function createWorld({ persona = personaFor(), orchDir }) {
  const P = persona;
  const code = `${P.home}/code`;
  const wtRoot = `${P.home}/.herdr/worktrees`;
  const repo = (name) => ({ key: `${code}/${name}/.git`, name, root: `${code}/${name}` });
  const R = Object.fromEntries(REPOS.map((n) => [n, repo(n)]));
  const branchOf = (o, variant) => `${P.handle}/${o.ticket}${variant ? `--${variant}` : ''}`;
  const folderOf = (slug) => path.join(orchDir, slug);

  const workspaces = [];
  const panes = [];
  const agents = [];
  const worktreeEntries = Object.fromEntries(REPOS.map((n) => [n, []]));

  const wtInfo = (r, checkout, linked) => ({ checkout_path: checkout, is_linked_worktree: linked, repo_key: r.key, repo_name: r.name, repo_root: r.root });
  function addWs(id, label, worktree) {
    workspaces.push({ workspace_id: id, number: workspaces.length + 1, label, focused: false, pane_count: 1, tab_count: 1, active_tab_id: `${id}:t1`, agent_status: 'idle', worktree });
  }
  function addPane(id, wsId, cwd, extra = {}) {
    const p = { pane_id: id, workspace_id: wsId, tab_id: `${wsId}:t1`, cwd, foreground_cwd: cwd, focused: false, revision: 1, terminal_id: `term_${id.replace(':', '_')}`, agent_status: 'unknown', ...extra };
    panes.push(p);
    return p;
  }
  // role: what the screens and the timeline call this agent.
  function addAgent(id, wsId, cwd, { kind = 'claude', title, name = null, model = null, effort = null, role, label }) {
    const p = addPane(id, wsId, cwd, label ? { label } : {});
    agents.push({ ...p, agent: kind, terminal_title: title, terminal_title_stripped: title, name, model, effort, role, agent_status: 'idle', state_change_seq: 0 });
  }
  const entry = (p, branch, linked, open) => ({ path: p, branch, is_linked_worktree: linked, is_bare: false, is_detached: false, is_prunable: false, label: p.split('/').pop(), open_workspace_id: open });

  // Main checkouts, for the plain agents on the Office tab.
  // The office stacks floors bottom-up in this order, so the busiest ones come last and show on top.
  const MAIN = { 'search-service': 'wSearch', 'orders-api': 'wOrders', 'design-system': 'wDesign', infra: 'wInfra', 'shop-web': 'wShop', 'mobile-app': 'wMobile' };
  for (const [name, id] of Object.entries(MAIN)) {
    addWs(id, name, wtInfo(R[name], R[name].root, false));
    worktreeEntries[name].push(entry(R[name].root, 'main', false, id));
  }
  addPane('wSearch:p1', 'wSearch', R['search-service'].root, { label: 'cargo watch' });
  addPane('wShop:p1', 'wShop', R['shop-web'].root, { label: 'npm run dev' });
  addAgent('wShop:p2', 'wShop', R['shop-web'].root, { title: 'Upgrade to Next.js 16.2', model: 'claude-sonnet-5-5', effort: 'medium', role: 'plain-next' });
  addPane('wOrders:p1', 'wOrders', R['orders-api'].root);
  addAgent('wMobile:p1', 'wMobile', R['mobile-app'].root, { title: 'Flaky login test on Android', model: 'claude-opus-5-5', effort: 'high', role: 'plain-flaky' });
  addAgent('wInfra:p1', 'wInfra', R.infra.root, { kind: 'codex', title: 'Terraform plan: Redis 7 upgrade', role: 'plain-redis' });
  addAgent('wDesign:p1', 'wDesign', R['design-system'].root, { kind: 'pi', title: 'π - Export the new icon set', role: 'plain-icons' });
  addPane('wDesign:p2', 'wDesign', R['design-system'].root);
  // A worktree on disk that is not open: the floor's "1 closed".
  worktreeEntries['shop-web'].push(entry(`${wtRoot}/shop-web/old-cart-experiment`, `${P.handle}/old-cart-experiment`, true, null));

  // Orchestrators: worker rooms, then the boss room with its helpers.
  const MODELS = {
    'express-delivery': { boss: ['claude-opus-5-5', 'high'], 'orders-api': ['claude-opus-5-5', 'xhigh'], 'shop-web': ['claude-sonnet-5-5', 'high'], slack: ['claude-haiku-5-5', null] },
    'checkout-cache': { boss: ['claude-fable-5-1', 'max'], 'orders-api': ['claude-opus-5-5', 'high'], ops: ['claude-sonnet-5-5', 'low'] },
  };
  const orchestrators = ORCHS.map((o, oi) => {
    const boss = `wB${oi}`;
    const folder = folderOf(o.slug);
    const workerNames = [];
    o.workers.forEach(([repoName, variant], wi) => {
      const wsId = `wW${oi}${wi}`;
      const branch = branchOf(o, variant);
      const checkout = `${wtRoot}/${repoName}/${branch.replace(/\//g, '-')}`;
      addWs(wsId, checkout.split('/').pop(), wtInfo(R[repoName], checkout, true));
      worktreeEntries[repoName].push(entry(checkout, branch, true, wsId));
      const agentName = `${o.slug}-${repoName}${variant ? `-${variant}` : ''}`;
      const [model, effort] = MODELS[o.slug]?.[repoName] || [null, null];
      addAgent(`${wsId}:p1`, wsId, checkout, { kind: o.kind, title: `${repoName}${variant ? ` (${variant})` : ''}`, name: agentName, model, effort, role: `${o.slug}/${repoName}${variant ? `-${variant}` : ''}` });
      workerNames.push(agentName);
    });
    addWs(boss, `boss: ${o.name}`, undefined);
    const [bm, be] = MODELS[o.slug]?.boss || [null, null];
    addAgent(`${boss}:p1`, boss, folder, { kind: o.kind, title: `${o.name} boss`, name: `${o.slug}-boss`, model: bm, effort: be, role: `${o.slug}/boss` });
    return { ...o, boss, folder, branch: branchOf(o), workerNames };
  });
  // Helpers in boss rooms: they sit down when the timeline says so (see timeline.js present()).
  const helper = (slug, sub, opts) => {
    const o = orchestrators.find((x) => x.slug === slug);
    const [model, effort] = MODELS[slug]?.[sub] || [null, null];
    addAgent(`${o.boss}:p${sub}`, o.boss, `${o.folder}/${sub}`, { kind: sub === 'slack' ? 'claude' : o.kind, name: `${slug}-${sub}`, model, effort, role: `${slug}/${sub}`, ...opts });
  };
  helper('express-delivery', 'slack', { title: 'Slack watcher' });
  helper('gift-cards', 'qa', { title: 'QA review' });
  helper('checkout-cache', 'ops', { title: 'Watching the orders-api deploy' });

  const worktrees = {};
  for (const name of REPOS) {
    const r = R[name];
    const source = workspaces.find((w) => w.worktree?.repo_key === r.key);
    if (!source) continue;
    worktrees[r.key] = {
      source: { repo_key: r.key, repo_name: name, repo_root: r.root, source_checkout_path: source.worktree.checkout_path, source_workspace_id: source.workspace_id },
      worktrees: worktreeEntries[name],
    };
  }
  return { persona: P, code, wtRoot, repos: R, workspaces, panes, agents, orchestrators, worktrees, folderOf };
}

module.exports = { createWorld, personaFor, ORCHS, REPOS };
