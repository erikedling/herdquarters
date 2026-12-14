// Demo mode (OFFICE_DEMO=1, see DEMO.md): fixture mode with a scripted office
// the presenter steps through. main.js uses this module in place of fixture.js
// and hands it the parts it fakes: the herdr client the orchestrator store
// talks to, the terminal streams, and a few IPC handlers. Nothing here talks
// to herdr, GitHub, Slack or a real agent.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWorld, personaFor } = require('./world');
const { BEATS, sceneAt, stampBeats, allFiles, nextBeat, prevBeat, parseBeat, keyAction, clampBeat } = require('./timeline');
const { screen, plain } = require('./screens');
const { seed, seedNotes, MARKER, MERGE_NOTE } = require('./seed');
const { setFrontmatter } = require('../orchestrators');

const env = process.env;
const persona = personaFor(env.OFFICE_DEMO_NAME);
const dataDir = path.resolve(env.OFFICE_DEMO_DATA || path.join(os.tmpdir(), 'herdquarters-demo', 'data'));
const orchDir = path.join(dataDir, 'orchestrators');
const world = createWorld({ persona, orchDir });

const state = {
  i: parseBeat(env.OFFICE_DEMO_BEAT),
  enteredAt: Date.now(),
  firstAt: {},           // beat id -> when it was first entered, until Start over
  focused: null,
  morningSeen: false,
  seq: 1000,
  last: new Map(),       // pane -> { status, seq }
  closed: new Set(),     // workspaces and panes the presenter closed
  extra: [],             // workspaces made in the demo (a restored boss): { ws, pane, agent }
  typed: new Map(),      // pane -> lines the presenter typed or the office prompted
  input: new Map(),      // pane -> what is being typed now
  busyUntil: new Map(),  // pane -> working until (after a prompt)
  quiet: new Set(),      // panes shown as unknown for a moment, see go()
  chat: [],
  mergeDue: null,
  showIndicator: !!env.OFFICE_DEMO_INDICATOR,
};
let hooks = null; // from install(): main's refresh, store, notes, usage, renderer access
let owned = null;

const scene = (now = Date.now()) => sceneAt(state.i, { enteredAt: state.enteredAt, now, persona, at: state.firstAt });

// ---- data on disk ----

function assertScratch() {
  const real = path.join(os.homedir(), 'Library', 'Application Support');
  if (dataDir.startsWith(path.join(real, 'agent-office')) || dataDir.startsWith(path.join(real, 'Herdquarters'))) throw new Error(`OFFICE_DEMO_DATA must not be an app data folder: ${dataDir}`);
  if (fs.existsSync(dataDir) && fs.readdirSync(dataDir).length && !fs.existsSync(path.join(dataDir, MARKER))) throw new Error(`OFFICE_DEMO_DATA is not empty and not a demo folder: ${dataDir}`);
}

// Writes the beat's files and deletes the ones it does not have. A file the
// presenter dismissed stays dismissed until the demo starts over.
function applyFiles(sc) {
  owned ||= allFiles({ enteredAt: state.enteredAt, persona });
  for (const rel of owned) {
    const slug = rel.split('/')[0];
    if (!fs.existsSync(path.join(orchDir, slug, 'orchestrator.json'))) continue; // closed in the demo: stays archived
    const file = path.join(orchDir, rel);
    let old = null;
    try { old = fs.readFileSync(file, 'utf8'); } catch { /* not there */ }
    let text = sc.files[rel] ?? null;
    if (text === null) { if (old !== null) fs.rmSync(file, { force: true }); continue; }
    if (old && /^dismissed:\s*true$/m.test(old)) text = setFrontmatter(text, 'dismissed', 'true');
    if (text === old) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, text);
    fs.renameSync(`${file}.tmp`, file);
  }
}

function resetData() {
  assertScratch();
  seed(dataDir, world);
  // Emptied rather than removed: the notes store watches the folder itself.
  fs.mkdirSync(notesDir(), { recursive: true });
  for (const n of fs.readdirSync(notesDir())) fs.rmSync(path.join(notesDir(), n), { recursive: true, force: true });
  Object.assign(state, { firstAt: {}, focused: null, morningSeen: false, closed: new Set(), extra: [], typed: new Map(), input: new Map(), busyUntil: new Map(), quiet: new Set(), chat: [], last: new Map() });
}

const notesDir = () => path.join(dataDir, 'notes');

// ---- the snapshot ----

function roleOf(agent) { return agent.role || null; }

function snapshot(now = Date.now()) {
  const sc = scene(now);
  const live = (id) => !state.closed.has(id);
  const agents = [];
  for (const a of world.agents) {
    const s = sc.agents[roleOf(a)] || { status: 'idle', present: true };
    if (s.present === false || !live(a.pane_id) || !live(a.workspace_id)) continue;
    const status = state.quiet.has(a.pane_id) ? 'unknown' : (state.busyUntil.get(a.pane_id) || 0) > now ? 'working' : s.status;
    const { role, ...rest } = a;
    agents.push({ ...rest, agent_status: status, state_change_seq: seqFor(a.pane_id, status), ...(a.agent === 'claude' && s.context ? { context: s.context } : {}) });
  }
  for (const x of state.extra) if (x.agent && live(x.pane.pane_id)) {
    const status = (state.busyUntil.get(x.pane.pane_id) || 0) > now ? 'working' : 'idle';
    agents.push({ ...x.pane, ...x.agent, agent_status: status, state_change_seq: seqFor(x.pane.pane_id, status) });
  }
  const agentIds = new Set(world.agents.map((a) => a.pane_id));
  const panes = [
    ...agents,
    ...world.panes.filter((p) => !agentIds.has(p.pane_id) && live(p.pane_id) && live(p.workspace_id)),
    ...state.extra.filter((x) => !x.agent && live(x.pane.pane_id)).map((x) => x.pane),
  ];
  const workspaces = [...world.workspaces, ...state.extra.map((x) => x.ws)].filter((w) => live(w.workspace_id))
    .map((w) => ({ ...w, focused: !!state.focused && state.focused.startsWith(`${w.workspace_id}:`) }));
  const focusedWs = workspaces.find((w) => w.focused);
  streams?.redraw();
  return {
    version: '0.9.4', protocol: 20,
    focused_pane_id: state.focused, focused_tab_id: focusedWs ? `${focusedWs.workspace_id}:t1` : null, focused_workspace_id: focusedWs?.workspace_id || null,
    workspaces, tabs: [], layouts: [], agents, panes,
  };
}

// A new seq each time an agent's status changes, so the office sees a fresh
// "done" even after the presenter went back and forth over a beat.
function seqFor(paneId, status) {
  const last = state.last.get(paneId);
  if (last?.status === status) return last.seq;
  const seq = ++state.seq;
  state.last.set(paneId, { status, seq });
  return seq;
}

// Boss folders live in the scratch folder; on screen they read like the real app's.
const shownPath = (p) => (p.startsWith(orchDir) ? `${persona.home}/Library/Application Support/agent-office/orchestrators${p.slice(orchDir.length)}` : p);

// Everything the terminal and the tooltip need about one pane.
function paneInfo(paneId) {
  const a = world.agents.find((x) => x.pane_id === paneId);
  const p = a || world.panes.find((x) => x.pane_id === paneId) || state.extra.find((x) => x.pane.pane_id === paneId)?.pane;
  if (!p) return null;
  const extra = state.extra.find((x) => x.pane.pane_id === paneId);
  const sc = scene();
  const status = (state.busyUntil.get(paneId) || 0) > Date.now() ? 'working' : a ? (sc.agents[a.role]?.status || 'idle') : 'idle';
  const kind = a?.agent || extra?.agent?.agent || null;
  return {
    role: a?.role || (extra?.agent ? 'restored/boss' : null), kind, label: p.label || null, cwd: shownPath(p.cwd), model: a?.model || null, status,
    i: state.i, enteredAt: state.enteredAt, at: state.firstAt, persona, typed: state.typed.get(paneId) || [], input: state.input.get(paneId) || '',
  };
}

// ---- fake herdr, for the orchestrator store (restore, close, prompts) and the IPC overrides ----

let wsCount = 0;
const client = {
  socketPath: null,
  subscribe: () => ({ close() {} }),
  async request(method, params = {}) {
    switch (method) {
      case 'session.snapshot': return { snapshot: snapshot() };
      case 'workspace.create': {
        const id = `wD${++wsCount}`;
        const pane = { pane_id: `${id}:p1`, workspace_id: id, tab_id: `${id}:t1`, cwd: params.cwd, foreground_cwd: params.cwd, focused: false, revision: 1, terminal_id: `term_${id}`, agent_status: 'unknown' };
        state.extra.push({ ws: { workspace_id: id, number: 50 + wsCount, label: params.label || 'workspace', focused: false, pane_count: 1, tab_count: 1, active_tab_id: `${id}:t1`, agent_status: 'idle' }, pane });
        return { workspace: { workspace_id: id }, root_pane: { pane_id: pane.pane_id } };
      }
      case 'agent.start': {
        const x = state.extra.find((e) => e.pane.pane_id === params.pane_id);
        if (!x) throw new Error('That desk is part of the demo script.');
        x.agent = { agent: params.kind || 'claude', name: params.name, terminal_title: params.name, terminal_title_stripped: params.name };
        return { agent: x.agent };
      }
      case 'agent.prompt': {
        const pane = paneFor(params.target);
        if (!pane) throw new Error(`no agent ${params.target}`);
        state.typed.set(pane, [...(state.typed.get(pane) || []), String(params.text || '')]);
        state.busyUntil.set(pane, Date.now() + 5000);
        setTimeout(() => hooks?.refresh(), 5100);
        return {};
      }
      case 'workspace.close': case 'worktree.remove': state.closed.add(params.workspace_id); return {};
      case 'pane.close': state.closed.add(params.pane_id); return {};
      case 'pane.focus': state.focused = params.pane_id; return {};
      default: throw new Error(`${method} is not part of the demo`);
    }
  },
};
function paneFor(target) {
  const all = [...world.agents, ...state.extra.filter((x) => x.agent).map((x) => ({ ...x.pane, name: x.agent.name }))];
  return all.find((a) => a.pane_id === target || a.name === target)?.pane_id || null;
}

// ---- fake terminal streams: the panel gets canned screens instead of herdr frames ----

class Streams {
  constructor(send) { this.send = send; this.open_ = new Map(); this.n = 0; }
  async open({ paneId, cols = 100, rows = 30 }) {
    for (const [id, s] of this.open_) if (s.paneId === paneId) this.open_.delete(id);
    const id = `d${++this.n}`;
    this.open_.set(id, { paneId, cols, rows, last: '' });
    setTimeout(() => this.draw(id), 30);
    if (!paneInfo(paneId)) setTimeout(() => this.send('term-exit', { id, reason: 'That pane is gone.' }), 60);
    return id;
  }
  draw(id) {
    const s = this.open_.get(id);
    const info = s && paneInfo(s.paneId);
    if (!info) return;
    const text = screen({ ...info, cols: s.cols, rows: s.rows });
    if (text === s.last) return;
    s.last = text;
    this.send('term-data', { id, data: text });
  }
  redraw() { for (const id of this.open_.keys()) this.draw(id); }
  input(id, data) {
    const s = this.open_.get(id); if (!s) return;
    let buf = state.input.get(s.paneId) || '';
    if (data === '\r') {
      if (buf.trim()) state.typed.set(s.paneId, [...(state.typed.get(s.paneId) || []), buf.trim()]);
      buf = '';
    } else if (data === '\x7f') buf = buf.slice(0, -1);
    else if (data === '\x03' || data === '\x15') buf = '';
    else if (!data.startsWith('\x1b')) buf += data.replace(/[\x00-\x1f]/g, '');
    state.input.set(s.paneId, buf);
    this.draw(id);
  }
  resize(id, cols, rows) { const s = this.open_.get(id); if (s) { Object.assign(s, { cols, rows, last: '' }); this.draw(id); } }
  scroll() {}
  async close(id) { this.open_.delete(id); }
  closeAll() { this.open_.clear(); }
}
let streams = null;
const terminals = (send) => (streams = new Streams(send));

// ---- what fixture.js gives main.js ----

const worktrees = () => world.worktrees;

function assistant(config = {}, due = []) {
  // Every day is a workday in the demo, so a weekend rehearsal still gets the morning brief.
  const work = true;
  return {
    enabled: true, workday: work, running: true, busy: !!state.chatBusy, dreaming: false,
    morning: scene().assistant.morning && !state.morningSeen && work,
    due: due.map((n) => ({ file: n.file, due: n.due, text: n.title, color: n.color })),
    upcoming: [], fixtureMood: 'wave',
  };
}

function briefText() {
  const u = persona.name;
  return `Good morning ${u}! Four orchestrators are at work and nothing waits on you yet.\n\n`
    + '1. **Express delivery** (EKO-412): both [workers](hq://tab/express-delivery) are coding; orders-api should be done before lunch.\n'
    + '2. **Gift cards**: the last task, the balance screen, is in progress. QA reviews it after.\n'
    + '3. **Checkout cache**: PR #229 is merged and goes to prod next. Ask the [boss](hq://tab/checkout-cache) to watch the deploy.\n'
    + '4. **Search ranking**: variants a and b are running the eval side by side.\n\n'
    + `Today: your show and tell. You also have a reminder to merge the EKO-412 PRs this afternoon.`;
}
function assistantChat() {
  const t = state.enteredAt - 20 * 60_000;
  return [
    { role: 'note', text: '☀️ Morning brief', at: t },
    { role: 'assistant', text: briefText(), at: t + 4000 },
    ...state.chat,
  ];
}

// A canned answer, streamed like the real one. "Remind me … at 15" pins a note.
async function chatSend(text) {
  const now = Date.now();
  state.chat.push({ role: 'user', text, at: now });
  let answer = 'On it. I\'ll keep an eye on it and tell you when something needs you.';
  const remind = text.match(/remind me (?:to )?(.+?)(?: at (\d{1,2})(?:[:.](\d{2}))?)?\s*$/i);
  if (remind && hooks?.notes) {
    const d = new Date(now);
    if (remind[2]) d.setHours(Number(remind[2]), Number(remind[3] || 0), 0, 0); else d.setTime(now + 3600_000);
    if (d.getTime() < now) d.setDate(d.getDate() + 1);
    const title = remind[1].replace(/^\w/, (ch) => ch.toUpperCase());
    hooks.notes().create({ title, due: d.getTime(), color: 'yellow' }, now);
    answer = `Done. It's on the corkboard and I'll remind you at **${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}**.`;
  } else if (/waiting|needs? me|status|what'?s up/i.test(text)) {
    const waits = waitingSummary();
    answer = waits.length ? `Right now:\n\n${waits.map((w, k) => `${k + 1}. ${w}`).join('\n')}` : 'Nothing waits on you right now. Everyone is busy or done.';
  }
  state.chatBusy = true;
  hooks?.sendAssistant();
  await sleep(900);
  let sent = '';
  for (const word of answer.split(/(?<= )/)) { sent += word; hooks?.toRenderer('assistant-chat', { type: 'delta', text: word }); await sleep(35); }
  state.chat.push({ role: 'assistant', text: answer, at: Date.now() });
  hooks?.toRenderer('assistant-chat', { type: 'message', text: answer });
  hooks?.toRenderer('assistant-chat', { type: 'idle' });
  state.chatBusy = false;
  hooks?.sendAssistant();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitingSummary() {
  const out = [];
  for (const o of hooks?.store().list() || []) {
    for (const q of o.board.questions) out.push(`**${o.name}**: ${q.text}`);
    for (const a of o.alerts || []) if (a.status === 'open' && a.dismissed !== 'true') out.push(`**${o.name}**: deploy alert, ${a.title}`);
    for (const m of o.slack?.waiting || []) if (m.dismissed !== 'true') out.push(`**Slack**: ${m.author} asks "${m.title}"`);
  }
  const sc = scene();
  if (sc.agents['express-delivery/shop-web']?.status === 'blocked') out.push('**Express delivery**: the shop-web worker waits for you to approve the Playwright run.');
  return out;
}

function usage(now = Date.now()) {
  const u = scene(now).usage;
  const h = 3600_000;
  return {
    claude: {
      status: 'ok',
      windows: [
        { id: 'session', label: 'Session', short: '5h', usedPercent: u.claudeSession, resetsAt: now + 2 * h + 40 * 60_000 },
        { id: 'week', label: 'Week', short: 'wk', usedPercent: u.claudeWeek, resetsAt: now + 4 * 24 * h + 6 * h },
        { id: 'week:opus', label: 'Week Opus', short: 'wk Opus', usedPercent: Math.round(u.claudeWeek / 2), resetsAt: now + 4 * 24 * h + 6 * h },
      ],
      signInEndsAt: now + 21 * 24 * h,
    },
    codex: {
      status: 'ok', plan: 'Plus',
      windows: [
        { id: 'primary', label: '5 hours', short: '5h', usedPercent: Math.round(u.codexSession), resetsAt: now + 3 * h + 10 * 60_000 },
        { id: 'secondary', label: 'Week', short: 'wk', usedPercent: u.codexWeek, resetsAt: now + 2 * 24 * h + 4 * h },
      ],
    },
  };
}

// ---- beats ----

// The merge reminder fires in the last beat and goes back to the afternoon before it.
function applyReminder(sc) {
  const notes = hooks?.notes?.();
  if (!notes) return;
  const note = notes.all().find((n) => n.title === MERGE_NOTE);
  if (!note) return;
  state.mergeDue ??= note.due;
  if (sc.reminderDue) notes.update(note.file, { due: Date.now() - 1000, status: 'open' });
  else if (note.due !== state.mergeDue) notes.update(note.file, { due: state.mergeDue });
}

function go(i) {
  const before = scene();
  const back = clampBeat(i) < state.i;
  state.i = clampBeat(i);
  state.enteredAt = Date.now();
  state.firstAt = stampBeats(state.firstAt, state.i, state.enteredAt);
  const sc = scene();
  // The office takes working → idle for a finish and waves; going back a beat
  // is not one, so those agents pass through "unknown" first.
  if (back) for (const a of world.agents) if (before.agents[a.role]?.status === 'working' && sc.agents[a.role]?.status !== 'working') state.quiet.add(a.pane_id);
  applyFiles(sc);
  applyReminder(sc);
  console.log(`[demo] beat ${state.i + 1}/${BEATS.length} ${sc.beat.id}: ${sc.beat.title}`);
  if (!hooks) return;
  hooks.refresh();
  if (state.quiet.size) setTimeout(() => { state.quiet.clear(); hooks.refresh(); }, 700);
  hooks.sendNotes();
  hooks.sendAssistant();
  hooks.usage()?.refresh({ force: true });
  streams?.redraw();
  // A PR the timeline just opened should show now, not when the sidebar's cache runs out.
  hooks.exec('window.officeSidebar?.forgetPullRequests?.()');
  indicator();
  // The Slack watcher's call and a boss's few busy seconds end on their own.
  clearTimeout(state.settle);
  state.settle = setTimeout(() => hooks.refresh(), 9000);
}

// Start over is a fresh run: new data, and the window reloaded with empty
// storage, since the renderer remembers done tickets, played chimes and
// PiPi's visits. The blank page in between keeps it from writing meanwhile.
// A double tap runs it once: a second blank page would abort the first's load.
let restarting = false;
async function startOver() {
  if (restarting) return;
  restarting = true;
  try { await startOverNow(); } finally { restarting = false; }
}
async function startOverNow() {
  state.i = 0;
  resetData();
  owned = null;
  state.mergeDue = null;
  const notes = hooks?.notes?.();
  if (notes) { notes.prepare(); seedNotes(notes); }
  const store = hooks?.store?.();
  if (store) for (const o of world.orchestrators) { store.unwatch(o.slug); store.watch(o.slug); }
  streams?.closeAll();
  const win = hooks?.win;
  if (!win || win.isDestroyed()) return go(0);
  console.log('[demo] start over: clearing the window and reloading');
  const home = homeURL || win.webContents.getURL();
  await win.webContents.loadURL(BLANK);
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.webContents.loadURL(home);
}
let homeURL = null;
const BLANK = `data:text/html,${encodeURIComponent('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">')}`;

function indicator() {
  const b = BEATS[state.i];
  const text = `${state.i + 1}/${BEATS.length} · ${b.title}`;
  hooks?.exec(`(() => {
    let el = document.getElementById('demo-beat');
    if (!el) { el = document.createElement('div'); el.id = 'demo-beat';
      el.style.cssText = 'position:fixed;right:10px;top:3px;z-index:99999;font:11px/1.2 -apple-system,system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.35);padding:2px 7px;border-radius:8px;pointer-events:none;opacity:.55';
      document.body.append(el); }
    el.textContent = ${JSON.stringify(text)};
    el.hidden = ${!state.showIndicator};
  })()`);
}

function toast(what) { hooks?.exec(`window.officeNotice?.(${JSON.stringify(`Demo: this would open ${what}`)})`); }

// ---- wiring into main.js ----

// main.js calls this once the window exists. h: { ipcMain, win, refresh, store,
// notes, usage, sendAssistant, sendNotes, toRenderer }.
function install(h) {
  const { ipcMain, win } = h;
  hooks = { ...h, exec: (js) => { if (!win.isDestroyed()) win.webContents.executeJavaScript(js).catch(() => {}); } };
  const handle = (channel, fn) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, fn); };
  const notHere = (what) => () => ({ ok: false, error: `${what} is not part of the demo.` });

  handle('focus-pane', (_e, paneId) => { state.focused = paneId; h.refresh(); return {}; });
  handle('read-pane', (_e, paneId) => {
    const info = paneInfo(paneId);
    return info ? { ok: true, text: plain(screen({ ...info, cols: 100, rows: 60 })) } : { ok: false, error: 'pane is gone' };
  });
  handle('pr-find', (_e, { folder }) => {
    const a = world.agents.find((x) => x.cwd === folder && x.role?.includes('/'));
    return { ok: true, pr: (a && scene().prs[a.role]) || null };
  });
  handle('open-external', (_e, url) => { toast(String(url).replace(/^https?:\/\//, '').split('?')[0]); return { ok: true }; });
  handle('open-in-editor', (_e, { folder }) => { toast(`${folder} in the editor`); return { ok: true }; });
  handle('open-path', (_e, { text }) => { toast(text); return { ok: true, how: 'demo' }; });
  handle('slack-seen', (_e, { slug }) => { try { h.store().markSlackSeen(slug); } catch { /* a closed one */ } return { ok: true }; });
  handle('assistant-seen', () => { state.morningSeen = true; h.sendAssistant(); return { ok: true }; });
  handle('assistant-history', () => assistantChat());
  handle('assistant-send', (_e, text) => { const t = String(text || '').trim(); if (t) chatSend(t); return { ok: true }; });
  handle('pane-process-info', () => ({ ok: true, info: { foreground: [] } }));
  handle('pane-close', (_e, { pane_id }) => { state.closed.add(pane_id); h.refresh(); return { ok: true }; });
  handle('workspace-close', (_e, { workspace_id }) => { state.closed.add(workspace_id); h.refresh(); return { ok: true }; });
  for (const ch of ['pane-create', 'pane-rename', 'agent-start', 'workspace-create', 'worktree-open', 'worktree-create', 'worktree-remove', 'worktree-remove-path']) handle(ch, notHere('That'));
  // The welcome tour waits in Settings > General; a fresh demo should open on the office.
  handle('dev-triggers-get', () => ({ modal: null, open: null, tooltip: null, settingsOpen: null, chatOpen: false, welcome: null, screenshot: true, corkboard: null, usageOpen: false }));

  win.webContents.on('before-input-event', (event, input) => {
    const act = keyAction(input);
    if (!act) return;
    event.preventDefault();
    if (act === 'next') go(nextBeat(state.i));
    else if (act === 'prev') go(prevBeat(state.i));
    else if (act === 'start') startOver().catch((err) => console.warn(`[demo] start over: ${err.message}`));
    else { state.showIndicator = !state.showIndicator; indicator(); }
  });
  if (env.OFFICE_DEMO_MUTED) win.webContents.setAudioMuted(true);
  const size = String(env.OFFICE_DEMO_SIZE || '').match(/^(\d+)x(\d+)$/);
  if (size) { win.setSize(Number(size[1]), Number(size[2])); win.center(); }
  if (env.OFFICE_DEMO_FULLSCREEN) win.setFullScreen(true);
  // The blank page Start over passes through is not the office.
  win.webContents.on('did-finish-load', () => {
    const url = win.webContents.getURL();
    if (!url.startsWith('file:')) return;
    homeURL = url;
    go(state.i);
    setTimeout(indicator, 500);
  });

  if (env.OFFICE_DEMO_CONTROL) control(env.OFFICE_DEMO_CONTROL, win);
  const auto = Number(env.OFFICE_DEMO_AUTOPLAY);
  if (auto > 0) setInterval(() => { if (state.i < BEATS.length - 1) go(state.i + 1); }, auto * 1000);
}

// A remote control: lines appended to a file (scripts/demo.sh makes it), for
// stepping and screenshots from a terminal. See DEMO.md.
function control(file, win) {
  fs.writeFileSync(file, '');
  let offset = 0;
  let queue = Promise.resolve();
  const run = async (line) => {
    const [cmd, ...rest] = line.trim().split(/\s+/);
    const arg = rest.join(' ');
    if (cmd === 'next') go(nextBeat(state.i));
    else if (cmd === 'prev') go(prevBeat(state.i));
    else if (cmd === 'start') await startOver();
    else if (cmd === 'beat') go(parseBeat(arg));
    else if (cmd === 'tab') hooks.exec(`window.officeTabs?.setActive(${JSON.stringify(arg || 'office')})`);
    else if (cmd === 'open') hooks.exec(`openDesk(${JSON.stringify(arg)})`);
    else if (cmd === 'close') hooks.exec('window.officeTerminal?.close()');
    else if (cmd === 'chat') hooks.exec('window.officeAssistant?.openChat()');
    else if (cmd === 'probe') {
      // Counts the oscillators the chimes make, which still run with the sound muted.
      const r = await win.webContents.executeJavaScript(`(() => {
        if (!window.__demoSounds) { window.__demoSounds = 0; const make = AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator = function () { window.__demoSounds++; return make.apply(this, arguments); }; }
        return JSON.stringify({ reception: (document.getElementById('reception')?.innerText || '').replace(/\\s+/g, ' ').slice(0, 200), alertBanner: !document.getElementById('alertbar')?.hidden, oscillators: window.__demoSounds });
      })()`);
      console.log(`[demo] probe beat ${state.i + 1}: ${r}`);
    }
    else if (cmd === 'say') { hooks.toRenderer('assistant-chat', { type: 'history', chat: [...assistantChat(), { role: 'user', text: arg, at: Date.now() }] }); await chatSend(arg); }
    else if (cmd === 'slack') hooks.exec(`window.officeSlack?.open(${JSON.stringify(arg)})`);
    else if (cmd === 'archived') hooks.exec('window.officeTabs?.archivedDialog()');
    else if (cmd === 'escape') hooks.exec("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    else if (cmd === 'press') win.webContents.sendInputEvent({ type: 'keyDown', keyCode: rest[0], modifiers: rest.slice(1) });
    else if (cmd === 'type') {
      for (const ch of arg) { win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await sleep(30); }
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
      win.webContents.sendInputEvent({ type: 'char', keyCode: 'Return' });
    } else if (cmd === 'wait') await sleep(Number(arg) || 1000);
    else if (cmd === 'shot' && arg) {
      // Right after a reload the compositor can refuse a capture for a moment.
      for (let n = 0; ; n++) {
        try { fs.writeFileSync(arg, (await win.webContents.capturePage()).toPNG()); break; } catch (err) { if (n === 4) throw err; await sleep(500); }
      }
    }
    else if (cmd) console.warn(`[demo] unknown control command: ${line}`);
  };
  setInterval(() => {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
    if (text.length <= offset) return;
    const fresh = text.slice(offset);
    const done = fresh.lastIndexOf('\n') + 1;
    offset += done;
    for (const line of fresh.slice(0, done).split('\n').filter((l) => l.trim())) queue = queue.then(() => run(line)).catch((err) => console.warn(`[demo] ${line}: ${err.message}`));
  }, 250);
}

// Before main.js reads any data: a fresh seed for this run.
resetData();

module.exports = {
  // fixture.js's interface
  snapshot, worktrees, assistant, assistantChat, usage, seedNotes: (store) => seedNotes(store),
  // the demo's own
  client, terminals, install, orchestratorsDir: () => orchDir, notesDir,
  storeOptions: () => ({ claudeConfig: path.join(dataDir, 'claude.json'), claudeProjects: path.join(dataDir, 'claude-projects'), piTrust: path.join(dataDir, 'pi-trust.json'), piSessions: path.join(dataDir, 'pi-sessions') }),
  go, startOver, state, dataDir, world,
};
