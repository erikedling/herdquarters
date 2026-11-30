// On launch the tab saved in settings is already active, so its terminal must
// open from the first render, not only when the user clicks to another tab.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'tabs.js'), 'utf8');

function el() {
  return { innerHTML: '', hidden: false, dataset: {}, style: { setProperty() {} }, addEventListener() {} };
}

function load({ activeTab, desks, tabPanes = {} }) {
  let settings = { activeTab };
  const opened = [];
  const window = {
    officeSettings: { get: () => settings, set: (p) => { settings = { ...settings, ...p }; } },
    officeActions: { find: (id) => desks.find((d) => d.id === id) },
    officeTerminal: { isOpenFor: () => false },
    officeOpenDesk: (id) => opened.push(id),
    officeView: { activeAlerts: () => [], ticketCard: () => ({ state: 'idle', done: 0, total: 0, flag: null }) },
    tabOrder: require('../renderer/tab-order'),
  };
  const elements = { tabs: el(), taskbar: el() };
  const store = { 'agent-office.tabPanes': JSON.stringify(tabPanes) };
  vm.runInNewContext(src, {
    window,
    document: { getElementById: (id) => elements[id] || null },
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
  });
  return { tabs: window.officeTabs, opened };
}

const boss = { id: 'p_boss', orch: { slug: 'fix' } };
const orchestrators = [{ slug: 'fix', name: 'Fix', color: '#fc3', boss: { pane_id: 'p_boss' } }];
const floors = [{ rooms: [{ desks: [boss] }] }];

test('the saved orchestrator tab opens its boss terminal on the first render', () => {
  const { tabs, opened } = load({ activeTab: 'fix', desks: [boss] });
  tabs.render(orchestrators, floors);
  tabs.render(orchestrators, floors);
  assert.deepStrictEqual(opened, ['p_boss']);
});

test('a boss desk that shows up after the first render still opens', () => {
  const desks = [];
  const { tabs, opened } = load({ activeTab: 'fix', desks });
  tabs.render(orchestrators, []);
  assert.deepStrictEqual(opened, []);
  desks.push(boss);
  tabs.render(orchestrators, floors);
  assert.deepStrictEqual(opened, ['p_boss']);
});

test('a saved Office tab opens nothing on restart', () => {
  const shell = { id: 'p_shell' };
  const { tabs, opened } = load({ activeTab: 'office', desks: [boss, shell], tabPanes: { office: 'p_shell' } });
  tabs.render(orchestrators, [{ rooms: [{ desks: [boss, shell] }] }]);
  assert.deepStrictEqual(opened, []);
});

test('switching to an orchestrator tab opens its boss', () => {
  const { tabs, opened } = load({ activeTab: 'office', desks: [boss] });
  tabs.render(orchestrators, floors);
  tabs.setActive('fix');
  tabs.render(orchestrators, floors);
  assert.deepStrictEqual(opened, ['p_boss']);
});

test('switching tabs before the saved boss shows up cancels the restore', () => {
  const other = { id: 'p_other', orch: { slug: 'other' } };
  const two = [...orchestrators, { slug: 'other', name: 'Other', color: '#3cf', boss: { pane_id: 'p_other' } }];
  const desks = [];
  const { tabs, opened } = load({ activeTab: 'fix', desks });
  tabs.render(two, []);
  tabs.setActive('other');
  desks.push(boss, other);
  tabs.render(two, [{ rooms: [{ desks: [boss, other] }] }]);
  assert.deepStrictEqual(opened, []);
});

test('new orchestrator defaults to Local and scans the selected machine root', async () => {
  let settings = { activeTab: 'office', orchRoot: '/local/repos' };
  let modal;
  const scans = [], creates = [];
  const elements = {};
  for (const id of ['tabs', 'taskbar', 'wz-name', 'wz-root', 'wz-machine', 'wz-browse', 'wz-machine-error', 'wz-list', 'wz-progress', 'wz-branch', 'wz-base', 'wz-branch-warn']) {
    const listeners = {};
    elements[id] = { ...el(), value: '', isConnected: true, addEventListener: (event, fn) => { listeners[event] = fn; },
      fire: (event) => listeners[event](), options: [], add(option) { this.options.push(option); } };
  }
  const window = {
    officeSettings: { get: () => settings, set: (p) => { settings = { ...settings, ...p }; } },
    officeActions: { showModal: (opts) => { modal = opts; elements['wz-root'].value = settings.orchRoot; } },
    office: { orchestrator: {
      machines: async () => ({ ok: true, profiles: [{ id: 'work-id', label: 'Work' }] }),
      scanRepos: async (root, id) => { scans.push([root, id]); return { ok: true, repos: [] }; },
      worktreeBranches: async () => ({ ok: true, branches: {} }),
      onProgress: () => () => {},
      create: async (spec) => { creates.push(spec); return { ok: true, orchestrator: { slug: 'test', boss: { status: 'started' } } }; },
    } },
    tabOrder: require('../renderer/tab-order'),
  };
  vm.runInNewContext(src, {
    window, setTimeout, clearTimeout,
    document: { getElementById: (id) => elements[id], querySelector: () => ({ value: 'codex' }) },
    Option: function (text, value) { Object.assign(this, { text, value }); },
  });
  window.officeTabs.wizard();
  await Promise.resolve();
  assert.match(modal.body, /<option value="">Local<\/option>/);
  assert.deepEqual(elements['wz-machine'].options.map((o) => [o.text, o.value]), [['Work', 'work-id']]);
  elements['wz-name'].value = 'Test';
  elements['wz-branch'].value = 'work/test';
  await modal.onOk();
  assert.equal(creates[0].machineId, null);
  assert.deepEqual(scans[0], ['/local/repos', null]);

  const selector = elements['wz-machine'], root = elements['wz-root'];
  selector.value = 'work-id';
  selector.fire('change');
  assert.equal(root.value, '');
  assert.equal(elements['wz-browse'].hidden, true);
  root.value = '~/remote repos';
  root.fire('input');
  await new Promise((resolve) => setTimeout(resolve, 375));
  assert.deepEqual(scans.at(-1), ['~/remote repos', 'work-id']);
  await modal.onOk();
  assert.equal(creates[1].machineId, 'work-id');
  assert.equal(creates[1].root, '~/remote repos');
  assert.equal(settings.orchRoot, '/local/repos');
  selector.value = '';
  selector.fire('change');
  assert.equal(root.value, '/local/repos');
});
