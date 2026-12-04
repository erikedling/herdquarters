// New worktrees start from origin's default branch, fetched fresh, as a
// commit: the New worktree dialog through resolveBase(), the boss through the
// commands in its brief. Only temp repos (a bare origin and clones) are used.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { resolveBase, gitEnv } = require('../worktree-base');
const { OrchestratorStore } = require('../orchestrators');
const { repos, git } = require('./helpers/git-repos');

// The checkout's origin/main is one commit behind origin, as after a night away.
function behind() {
  const r = repos({ 'a.txt': 'one\n' });
  const fresh = r.commit({ 'a.txt': 'two\n' }, 'pushed by someone else');
  assert.notStrictEqual(git(r.checkout, 'rev-parse', 'origin/main'), fresh);
  return { ...r, fresh };
}

test('no base: fetches, then the commit of origin/HEAD', async () => {
  const r = behind();
  assert.deepStrictEqual(await resolveBase(r.checkout), { base: r.fresh, notice: null });
  assert.strictEqual(git(r.checkout, 'rev-parse', 'origin/main'), r.fresh);
});

test('no origin/HEAD: set-head --auto finds it', async () => {
  const r = behind();
  git(r.checkout, 'remote', 'set-head', 'origin', '-d');
  assert.deepStrictEqual(await resolveBase(r.checkout), { base: r.fresh, notice: null });
  assert.strictEqual(git(r.checkout, 'symbolic-ref', 'refs/remotes/origin/HEAD'), 'refs/remotes/origin/main');
});

test('offline or no remote: no base, and a notice that says why', async () => {
  const r = behind();
  git(r.checkout, 'remote', 'set-url', 'origin', path.join(r.dir, 'gone.git'));
  const offline = await resolveBase(r.checkout);
  assert.strictEqual(offline.base, null);
  assert.match(offline.notice, /Could not fetch origin.*current HEAD/);

  const lone = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-base-'));
  execFileSync('git', ['init', '-q', '-b', 'main', lone]);
  git(lone, 'commit', '-q', '--allow-empty', '-m', 'only');
  const none = await resolveBase(lone);
  assert.strictEqual(none.base, null);
  assert.match(none.notice, /current HEAD/);
});

test('a fetch that hangs is a timeout notice, not an error', async () => {
  const hang = async (_cwd, args) => { if (args[0] === 'fetch') throw Object.assign(new Error('killed'), { timedOut: true }); return ''; };
  assert.deepStrictEqual(await resolveBase('/nowhere', '', { git: hang }), { base: null, notice: 'Could not fetch origin (timed out), so the worktree starts from the current HEAD.' });
});

test('a base the user typed becomes its commit; one git does not know goes through as typed', async () => {
  const r = behind();
  assert.deepStrictEqual(await resolveBase(r.checkout, 'origin/main'), { base: r.fresh, notice: null });
  assert.deepStrictEqual(await resolveBase(r.checkout, 'main'), { base: r.first, notice: null });
  assert.deepStrictEqual(await resolveBase(r.checkout, 'no-such-branch'), { base: 'no-such-branch', notice: null });
});

test('a branch started from the commit tracks nothing; one from origin/main tracks main', async () => {
  const r = behind();
  const { base } = await resolveBase(r.checkout);
  git(r.checkout, 'worktree', 'add', '-q', '-b', 'from-sha', path.join(r.dir, 'wt-sha'), base);
  git(r.checkout, 'worktree', 'add', '-q', '-b', 'from-ref', path.join(r.dir, 'wt-ref'), 'origin/main');
  assert.throws(() => git(r.checkout, 'config', 'branch.from-sha.merge'));
  assert.strictEqual(git(r.checkout, 'config', 'branch.from-ref.merge'), 'refs/heads/main');
});

test('git never waits on a prompt', () => {
  const env = gitEnv({ PATH: '/bin' });
  assert.strictEqual(env.GIT_TERMINAL_PROMPT, '0');
  assert.strictEqual(env.GIT_SSH_COMMAND, 'ssh -o BatchMode=yes');
  assert.strictEqual(gitEnv({ GIT_SSH_COMMAND: 'ssh -i k' }).GIT_SSH_COMMAND, 'ssh -i k -o BatchMode=yes');
});

// ---- the boss's brief ----

const template = fs.readFileSync(path.join(__dirname, '..', 'orchestrator-brief.md'), 'utf8');
function brief(json) {
  const s = new OrchestratorStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'orch-')), client: null, onChange: () => {}, briefTemplate: template });
  return s.brief({ name: 'Dark mode', slug: 'dark-mode', branch: 'mia/dark', repos: [], agent: 'claude', ...json });
}

test('the brief: fetch and origin/HEAD by default, the orchestrator base when it has one', () => {
  const plain = brief({ root: '/code', base: null });
  assert.match(plain, /Base for new worktrees: origin's default branch, fetched fresh/);
  assert.match(plain, /fetch --quiet origin &&/);
  assert.match(plain, /remote set-head origin --auto/);
  assert.match(plain, /--branch mia\/dark --base "\$base"/);
  assert.match(plain, /--branch mia\/dark--<variant> --base "\$base"/);
  assert.match(plain, /run the create without `--base`/);
  assert.match(plain, /git push -u origin HEAD/);
  assert.ok(!/\{\{/.test(plain), 'no placeholder left');

  const based = brief({ root: '/code', base: 'origin/release' });
  assert.match(based, /Base for new worktrees: `origin\/release`, after a fetch/);
  assert.match(based, /rev-parse --verify --quiet 'origin\/release\^\{commit\}'/);
  assert.ok(!/set-head/.test(based), 'set-head is only for origin/HEAD');
  assert.match(based, /does not resolve in a repo, ask the user/);
  assert.ok(!/\{\{/.test(based), 'no placeholder left');
});

// The first ```bash block of "Opening a worker", run for repo `app` up to
// `worktree create`, with a herdr on PATH that only records its arguments.
function runCreateBlock(text, root, shell) {
  const from = text.indexOf('1. Create the worktree');
  const block = text.slice(text.indexOf('```bash', from) + 7, text.indexOf('```', text.indexOf('```bash', from) + 7));
  const script = block.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('herdr worktree open')).join('\n').replace(/<repo>/g, 'app');
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-bin-'));
  const out = path.join(bin, 'args');
  fs.writeFileSync(path.join(bin, 'herdr'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${out}'\n`, { mode: 0o755 });
  const r = spawnSync(shell, ['-c', script], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  return { status: r.status, args: fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim().split('\n') : null };
}

for (const shell of ['/bin/bash', '/bin/zsh'].filter((s) => fs.existsSync(s))) {
  test(`the brief's create block in ${path.basename(shell)}: fresh base, set-head, offline`, () => {
    const r = behind();
    const plain = brief({ root: r.root, base: null });
    assert.deepStrictEqual(runCreateBlock(plain, r.root, shell).args, ['worktree', 'create', '--cwd', r.checkout, '--branch', 'mia/dark', '--base', r.fresh, '--no-focus']);

    const r2 = behind();
    git(r2.checkout, 'remote', 'set-head', 'origin', '-d');
    assert.deepStrictEqual(runCreateBlock(brief({ root: r2.root, base: null }), r2.root, shell).args?.[7], r2.fresh);

    const r3 = behind();
    git(r3.checkout, 'remote', 'set-url', 'origin', path.join(r3.dir, 'gone.git'));
    const offline = runCreateBlock(brief({ root: r3.root, base: null }), r3.root, shell);
    assert.notStrictEqual(offline.status, 0);
    assert.strictEqual(offline.args, null, 'herdr is not called with an empty base');

    const r4 = behind();
    assert.deepStrictEqual(runCreateBlock(brief({ root: r4.root, base: 'origin/main' }), r4.root, shell).args?.[7], r4.fresh);
  });
}
