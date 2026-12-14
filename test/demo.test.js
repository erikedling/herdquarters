// The demo office (demo/, DEMO.md): the beat timeline is pure and can be
// entered in any order, every screen draws at any size, and the controller
// keeps its data in the scratch folder and fakes herdr well enough to Restore.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { BEATS, indexOf, nextBeat, prevBeat, parseBeat, keyAction, sceneAt, stampBeats, allFiles } = require('../demo/timeline');
const { screen, strip, SCRIPTS } = require('../demo/screens');
const { createWorld, personaFor } = require('../demo/world');
const { parseBoard, readInbox } = require('../orchestrators');

const persona = personaFor('Fredrik');
const T0 = new Date(2026, 11, 16, 12, 0).getTime();
const opts = { enteredAt: T0, now: T0 + 60_000, persona };
const scenes = BEATS.map((_, i) => sceneAt(i, opts));
const between = (id, from, until) => indexOf(id) >= indexOf(from) && (!until || indexOf(id) < indexOf(until));

test('beat ids are unique and navigation stays inside the timeline', () => {
  assert.strictEqual(new Set(BEATS.map((b) => b.id)).size, BEATS.length);
  assert.strictEqual(prevBeat(0), 0);
  assert.strictEqual(nextBeat(BEATS.length - 1), BEATS.length - 1);
  assert.strictEqual(nextBeat(3), 4);
  assert.strictEqual(parseBeat(''), 0);
  assert.strictEqual(parseBeat('3'), 2);
  assert.strictEqual(parseBeat('99'), BEATS.length - 1);
  assert.strictEqual(parseBeat('alert'), indexOf('alert'));
  assert.strictEqual(parseBeat('no-such-beat'), 0);
});

test('keys: Cmd+Shift+arrows, PageDown/PageUp, Cmd+Shift+0 and Cmd+Shift+B; nothing else', () => {
  const key = (key, mods = {}) => keyAction({ type: 'keyDown', key, code: mods.code || '', meta: false, shift: false, alt: false, control: false, ...mods });
  assert.strictEqual(key('ArrowRight', { meta: true, shift: true }), 'next');
  assert.strictEqual(key('ArrowLeft', { meta: true, shift: true }), 'prev');
  assert.strictEqual(key('PageDown'), 'next');
  assert.strictEqual(key('PageUp'), 'prev');
  assert.strictEqual(key(')', { meta: true, shift: true, code: 'Digit0' }), 'start');
  assert.strictEqual(key('B', { meta: true, shift: true, code: 'KeyB' }), 'indicator');
  assert.strictEqual(key('ArrowRight'), null, 'a plain arrow is the terminal\'s');
  assert.strictEqual(key('ArrowRight', { meta: true }), null, 'Cmd+→ is line end in the terminal');
  assert.strictEqual(key('ArrowRight', { alt: true }), null, 'Option+→ moves tabs');
  assert.strictEqual(key('PageDown', { shift: true }), null);
  assert.strictEqual(keyAction({ type: 'keyUp', key: 'PageDown' }), null);
});

test('a scene depends only on its beat and times, so any order gives the same office', () => {
  const forward = BEATS.map((_, i) => JSON.stringify(sceneAt(i, opts)));
  const backward = BEATS.map((_, i) => BEATS.length - 1 - i).map((i) => JSON.stringify(sceneAt(i, opts))).reverse();
  assert.deepStrictEqual(forward, backward);
});

test('times on screen stay put while the presenter steps back and forth', () => {
  const at = { morning: T0, deploy: T0 + 600_000, alert: T0 + 700_000, investigate: T0 + 800_000 };
  const title = (id, enteredAt) => {
    const files = sceneAt(indexOf(id), { enteredAt, persona, at }).files;
    return files[Object.keys(files).find((f) => f.includes('/alerts/'))].match(/^title: (.*)$/m)[1];
  };
  assert.strictEqual(title('alert', T0 + 700_000), title('wrap', T0 + 3_600_000));
  assert.strictEqual(title('alert', T0 + 700_000), title('alert', T0 + 7_200_000), 'coming back later');
  const updated = (id, enteredAt) => sceneAt(indexOf(id), { enteredAt, persona, at }).files['checkout-cache/BOARD.md'].match(/^Updated: (.*)$/m)[1];
  assert.strictEqual(updated('investigate', T0 + 800_000), updated('qa-review', T0 + 2_000_000), 'a board keeps the time it last changed');
});

test('skipped beats get times that never run backwards', () => {
  const ordered = (at) => BEATS.map((b) => at[b.id]).filter((x) => x !== undefined).every((x, k, a) => !k || a[k - 1] <= x);
  // Started with --beat 7, then stepped back: beat 6 already has a time before beat 7's.
  let at = stampBeats({}, indexOf('alert'), T0);
  assert.ok(at.deploy < at.alert && at.morning < at.deploy && ordered(at));
  const deploy = at.deploy;
  at = stampBeats(at, indexOf('deploy'), T0 + 60_000);
  assert.strictEqual(at.deploy, deploy, 'going back keeps the time');
  // Beat 1, then straight to the end: the skipped beats sit between the two.
  at = stampBeats(stampBeats({}, 0, T0), BEATS.length - 1, T0 + 120_000);
  assert.ok(ordered(at) && at.morning === T0 && at.wrap === T0 + 120_000);
  // What the banner shows: the alert opens after the deploy it names.
  const started = stampBeats({}, indexOf('alert'), T0);
  const files = sceneAt(indexOf('alert'), { enteredAt: T0, persona, at: started }).files;
  const alert = files[Object.keys(files).find((f) => f.includes('/alerts/'))];
  const hhmm = (ms) => new Date(ms).toTimeString().slice(0, 5);
  assert.ok(alert.includes(`since the ${hhmm(started.deploy)} deploy`));
  assert.ok(started.deploy < Date.parse(alert.match(/^opened: (.*)$/m)[1]) + 1000);
});

test('every beat sets every scripted agent, and every file any beat writes is listed for cleanup', () => {
  const world = createWorld({ persona, orchDir: '/tmp/demo-orchs' });
  const owned = allFiles(opts);
  for (const sc of scenes) {
    for (const a of world.agents) assert.ok(sc.agents[a.role], `${sc.beat.id}: no state for ${a.role}`);
    for (const f of Object.keys(sc.files)) assert.ok(owned.has(f));
  }
  for (const role of Object.keys(scenes[0].agents)) assert.ok(SCRIPTS[role], `no terminal script for ${role}`);
});

test('the boards parse, and each case shows up exactly in its beats', () => {
  for (const sc of scenes) {
    const id = sc.beat.id;
    const boards = Object.entries(sc.files).filter(([f]) => f.endsWith('/BOARD.md'));
    assert.strictEqual(boards.length, 4, id);
    for (const [, raw] of boards) assert.ok(parseBoard(raw).tasks.length >= 3, id);
    const board = (slug) => parseBoard(sc.files[`${slug}/BOARD.md`]);
    const status = (role) => sc.agents[role].status;

    assert.strictEqual(status('express-delivery/orders-api') === 'working', !between(id, 'api-done'), `api worker ${id}`);
    assert.strictEqual(status('express-delivery/shop-web') === 'blocked', between(id, 'permission', 'answers'), `permission ${id}`);
    assert.strictEqual(board('express-delivery').questions.length, between(id, 'boss-asks', 'answers') ? 1 : 0, `question ${id}`);
    assert.strictEqual(Object.keys(sc.files).some((f) => f.includes('/slack/waiting/')), between(id, 'slack', 'answers'), `slack ${id}`);
    assert.strictEqual(sc.agents['checkout-cache/ops'].present, between(id, 'deploy'), `ops ${id}`);
    const alert = Object.entries(sc.files).find(([f]) => f.includes('/alerts/'));
    assert.strictEqual(!!alert, between(id, 'alert'), `alert ${id}`);
    if (alert) assert.match(alert[1], between(id, 'recovered') ? /^status: resolved$/m : /^status: open$/m);
    assert.strictEqual(board('checkout-cache').questions.length, between(id, 'investigate', 'answers') ? 1 : 0, `ops question ${id}`);
    assert.strictEqual(sc.agents['gift-cards/qa'].present, between(id, 'qa-review'), `qa ${id}`);
    const gift = board('gift-cards').tasks;
    assert.strictEqual(gift.every((t) => t.done), between(id, 'qa-approved'), `gift cards done ${id}`);
    assert.strictEqual(board('search-ranking').next.length > 0, between(id, 'variants'), `variants ${id}`);
    assert.strictEqual(!!sc.prs['express-delivery/orders-api'], between(id, 'api-done'), `PR ${id}`);
    assert.strictEqual(sc.reminderDue, id === 'wrap');
  }
});

test('inbox files read as the office expects: a question from the worker, QA reviews with a verdict', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-inbox-'));
  const write = (sc) => { for (const [f, text] of Object.entries(sc.files)) { if (!f.includes('/inbox/') || f.includes('/done/')) continue; fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
  write(scenes[indexOf('investigate')]);
  const [q] = readInbox(path.join(dir, 'checkout-cache', 'inbox'));
  assert.strictEqual(q.kind, 'question');
  assert.strictEqual(q.from, 'checkout-cache-orders-api');
  write(scenes[indexOf('qa-findings')]);
  const [review] = readInbox(path.join(dir, 'gift-cards', 'inbox'));
  assert.strictEqual(review.verdict, 'changes requested');
});

test('the compaction beat drops the context and stamps when it happened', () => {
  const before = scenes[indexOf('compact') - 1].agents['plain-flaky'].context;
  const after = scenes[indexOf('compact')].agents['plain-flaky'].context;
  assert.ok(before.pct >= 65 && !before.compactedAt);
  assert.ok(after.pct < 30 && after.compactedAt);
});

test('every screen draws at a small and a large size without spilling over', () => {
  const world = createWorld({ persona, orchDir: '/tmp/demo-orchs' });
  const panes = [...world.agents, ...world.panes.filter((p) => !world.agents.some((a) => a.pane_id === p.pane_id))];
  for (const [cols, rows] of [[48, 16], [140, 50]]) {
    for (let i = 0; i < BEATS.length; i++) {
      for (const p of panes) {
        for (const status of ['working', 'idle', 'blocked']) {
          const text = screen({ role: p.role || null, kind: p.agent || null, label: p.label || null, cwd: p.cwd, model: p.model, status, i, enteredAt: T0, persona, typed: ['hello'], input: 'hi', cols, rows });
          const lines = text.replace(/^\x1b\[\?25l\x1b\[2J\x1b\[H/, '').split('\r\n');
          assert.ok(lines.length <= rows, `${p.pane_id} beat ${i}: ${lines.length} rows`);
          for (const l of lines) assert.ok(strip(l).length <= cols, `${p.pane_id} beat ${i} ${status}: "${strip(l)}" is wider than ${cols}`);
        }
      }
    }
  }
});

test('demo controller: seeds the scratch folder, writes a beat, and Restore works against the fake herdr', async () => {
  const data = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'demo-ctl-')), 'data');
  process.env.OFFICE_DEMO_DATA = data;
  const demo = require('../demo');
  const { OrchestratorStore } = require('../orchestrators');
  assert.ok(fs.existsSync(path.join(data, '.herdquarters-demo')));
  const store = new OrchestratorStore({ dir: demo.orchestratorsDir(), client: demo.client, briefTemplate: '# {{name}}\n', ...demo.storeOptions() });
  try {
    assert.strictEqual(store.list().length, 4);
    assert.ok(store.listArchived().length >= 8);

    demo.go(indexOf('alert'));
    assert.strictEqual(store.list().find((o) => o.slug === 'checkout-cache').alerts[0].status, 'open');
    store.dismissAlert('checkout-cache', store.list().find((o) => o.slug === 'checkout-cache').alerts[0].file);
    demo.go(indexOf('investigate'));
    assert.strictEqual(store.list().find((o) => o.slug === 'checkout-cache').alerts[0].dismissed, 'true', 'a dismissal survives the next beat');
    demo.go(0);
    assert.strictEqual(store.list().find((o) => o.slug === 'checkout-cache').alerts.length, 0, 'beat 1 has no alert file');

    const snap = demo.snapshot();
    assert.ok(snap.agents.some((a) => a.agent === 'codex') && snap.agents.some((a) => a.agent === 'pi') && snap.agents.some((a) => a.agent === 'claude'));
    assert.ok(!snap.agents.some((a) => a.name === 'checkout-cache-ops'), 'ops sits down at the deploy beat');

    const archived = store.listArchived()[0];
    await store.restore(archived.id, { qa: false, instructions: '' });
    const back = store.list().find((o) => o.slug === archived.slug);
    assert.strictEqual(back.boss.status, 'started');
    assert.ok(demo.snapshot().agents.some((a) => a.pane_id === back.boss.pane_id), 'the restored boss has a desk');
    assert.ok(!fs.existsSync(path.join(os.homedir(), '.claude.json')) || !fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8').includes(data), 'folder trust went to the scratch config');
    assert.ok(fs.readFileSync(path.join(data, 'claude.json'), 'utf8').includes(back.folder));

    await demo.startOver();
    assert.strictEqual(store.list().length, 4, 'starting over brings back the four orchestrators');
    assert.ok(!demo.snapshot().agents.some((a) => a.pane_id === back.boss.pane_id));

    // In the window: Cmd+Shift+0 blanks the page, empties its storage and loads the office again.
    const calls = [];
    const listeners = {};
    const win = {
      isDestroyed: () => false, setSize() {}, center() {}, setFullScreen() {},
      webContents: {
        on: (ev, fn) => { listeners[ev] = fn; }, executeJavaScript: async () => {}, setAudioMuted() {}, sendInputEvent() {},
        getURL: () => 'file:///demo/renderer/index.html',
        loadURL: async (url) => { calls.push(['load', url]); await new Promise((r) => setTimeout(r, 10)); },
        session: { clearStorageData: async (o) => { calls.push(['clear', o.storages.join()]); } },
      },
    };
    const { NotesStore } = require('../notes');
    const notes = new NotesStore({ dir: demo.notesDir() });
    demo.install({
      ipcMain: { handle() {}, removeHandler() {} }, win, refresh() {}, store: () => store, notes: () => notes,
      usage: () => null, sendAssistant() {}, sendNotes() {}, toRenderer() {},
    });
    listeners['did-finish-load']();
    demo.go(indexOf('wrap'));
    let prevented = false;
    const startKey = { type: 'keyDown', key: ')', code: 'Digit0', meta: true, shift: true, alt: false, control: false };
    // A nervous double tap: one reload, not two racing each other.
    listeners['before-input-event']({ preventDefault: () => { prevented = true; } }, startKey);
    listeners['before-input-event']({ preventDefault() {} }, startKey);
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(prevented);
    assert.match(calls[0][1], /^data:text\/html,/);
    assert.deepStrictEqual(calls.slice(1), [['clear', 'localstorage'], ['load', 'file:///demo/renderer/index.html']]);
    assert.strictEqual(demo.state.i, 0);
    assert.deepStrictEqual(Object.keys(demo.state.firstAt), [], 'shown times start again too');
    assert.ok(notes.list().some((n) => n.title === 'Merge the EKO-412 PRs'), 'the corkboard is seeded again');
  } finally {
    store.dispose();
  }
});

test('the demo refuses a scratch folder that holds something else', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-busy-'));
  fs.writeFileSync(path.join(dir, 'precious.txt'), 'keep me');
  assert.throws(() => execFileSync(process.execPath, ['-e', 'require("./demo")'], { cwd: path.join(__dirname, '..'), env: { ...process.env, OFFICE_DEMO_DATA: dir }, stdio: 'pipe' }));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'precious.txt'), 'utf8'), 'keep me');
});
