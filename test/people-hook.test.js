// people-hook.js runs before every prompt of every Claude agent the office
// starts. It speaks only in a boss folder whose PEOPLE.md changed since the
// session last saw it, and never fails the prompt.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { OrchestratorStore } = require('../orchestrators');

const HOOK = path.join(__dirname, '..', 'people-hook.js');
const T0 = Date.UTC(2026, 11, 7, 10, 20);
const boss = { name: 'Anna', agent: 'hq', role: 'boss', repo: '' };
const mikael = { name: 'Mikael', agent: 'hq-nametest', role: 'worker', repo: 'web' };
const tove = { name: 'Tove', agent: 'hq-nametest', role: 'worker', repo: 'web' };

function office() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'people-hook-'));
  const orch = path.join(root, 'orchestrators');
  fs.mkdirSync(path.join(orch, 'hq'), { recursive: true });
  const s = new OrchestratorStore({ dir: orch, client: null, onChange: () => {}, briefTemplate: '', timeZone: 'Europe/Stockholm' });
  return { root, orch, seen: path.join(root, 'people-seen'), boss: path.join(orch, 'hq'), s };
}

function run(o, input) {
  const r = spawnSync(process.execPath, [HOOK, o.seen, o.orch], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', timeout: 10_000 });
  return { status: r.status, out: r.stdout, context: r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : null, event: r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.hookEventName : null };
}
const prompt = (cwd, session = 's1') => ({ session_id: session, cwd, hook_event_name: 'UserPromptSubmit', prompt: 'ask Mikael' });

test('silent outside a boss folder, even next to a PEOPLE.md', () => {
  const o = office();
  o.s.setPeople({ hq: [boss, mikael] }, T0);
  o.s.setPeople({ hq: [boss] }, T0 + 60_000);
  const worker = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-'));
  fs.copyFileSync(path.join(o.boss, 'PEOPLE.md'), path.join(worker, 'PEOPLE.md'));
  fs.mkdirSync(path.join(o.boss, 'qa'));
  for (const cwd of [worker, path.join(o.boss, 'qa'), o.orch]) {
    const r = run(o, prompt(cwd));
    assert.strictEqual(r.status, 0);
    assert.strictEqual(r.out, '', cwd);
  }
});

test('silent when nothing changed; the note when someone left and who took over', () => {
  const o = office();
  o.s.setPeople({ hq: [boss, mikael] }, T0);
  assert.strictEqual(run(o, prompt(o.boss)).out, ''); // no changes yet
  assert.strictEqual(run(o, prompt(o.boss)).out, '');

  o.s.setPeople({ hq: [boss] }, T0 + 5 * 60_000);
  o.s.setPeople({ hq: [boss, tove] }, T0 + 10 * 60_000);
  const r = run(o, prompt(o.boss));
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.event, 'UserPromptSubmit');
  assert.match(r.context, /Tove took over `hq-nametest` from Mikael\./);
  assert.match(r.context, /Mikael \(`hq-nametest`, worker\) left\./);
  assert.match(r.context, /\| Tove \| `hq-nametest` \| worker \| web \|/);

  assert.strictEqual(run(o, prompt(o.boss)).out, '', 'said once');
  assert.match(run(o, prompt(o.boss, 's2')).context, /Tove took over/, 'another session has not seen it');
});

test('a later change shows only what is new', () => {
  const o = office();
  o.s.setPeople({ hq: [boss, mikael] }, T0);
  o.s.setPeople({ hq: [boss] }, T0 + 60_000);
  assert.match(run(o, prompt(o.boss)).context, /Mikael/);
  o.s.setPeople({ hq: [boss, tove] }, T0 + 30 * 60_000);
  const { context } = run(o, prompt(o.boss));
  const lines = context.split('\n').filter((l) => l.startsWith('- '));
  assert.deepStrictEqual(lines, ['- 2026-12-07 11:50 CET: Tove took over `hq-nametest` from Mikael.']);
});

test('after a compaction or resume it repeats the recent changes; a fresh session hears nothing', () => {
  const o = office();
  o.s.setPeople({ hq: [boss, mikael] }, T0);
  o.s.setPeople({ hq: [boss, tove] }, T0 + 60_000);
  assert.strictEqual(run(o, { session_id: 'n', cwd: o.boss, hook_event_name: 'SessionStart', source: 'startup' }).out, '');
  assert.strictEqual(run(o, prompt(o.boss, 'n')).out, '', 'the startup marked it seen');
  const r = run(o, { session_id: 'n', cwd: o.boss, hook_event_name: 'SessionStart', source: 'compact' });
  assert.strictEqual(r.event, 'SessionStart');
  assert.match(r.context, /Tove took over/);
});

test('never a non-zero exit or output on bad input', () => {
  const o = office();
  fs.writeFileSync(path.join(o.boss, 'PEOPLE.md'), '# People\n');
  for (const input of ['', 'not json', 'null', '[]', '{}', JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit', cwd: 42 }),
    JSON.stringify({ session_id: '../../x', hook_event_name: 'UserPromptSubmit', cwd: '/nonexistent' })]) {
    const r = run(o, input);
    assert.strictEqual(r.status, 0, input);
    assert.strictEqual(r.out, '', input);
  }
  const noArgs = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(prompt(o.boss)), encoding: 'utf8' });
  assert.strictEqual(noArgs.status, 0);
  assert.strictEqual(noArgs.stdout, '');
  fs.writeFileSync(o.seen, 'a file where the folder should be');
  const r = run(o, prompt(o.boss));
  assert.strictEqual(r.status, 0);
});
