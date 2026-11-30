const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');
const { Machines, scopedId, scopeSnapshot, scopeWorktrees, scopeOrchestrator } = require('../machines');
const { targetRequest } = require('../herdr-client');
const { OrchestratorStore } = require('../orchestrators');
const { StreamManager } = require('../streams');
const view = require('../renderer/view');

const work = { id: 'work-id', label: 'Work', target: 'ssh://user@work:2222', session: 'teams', enabled: true };
const home = { id: 'home-id', label: 'Home', target: 'other-host', session: 'default', enabled: true };
const disabled = { id: 'disabled-id', label: 'Disabled', enabled: false };
const envelope = (result) => JSON.stringify({ id: 'fixture', result });
const failure = (code, message) => Object.assign(new Error(message), { stderr: JSON.stringify({ error: { code, message } }) });

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-machines-')));
  const remoteHome = path.join(dir, "remote's home");
  const root = path.join(remoteHome, "code; echo 'not a command'");
  fs.mkdirSync(path.join(root, 'repo one', '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'repo one', '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const remoteBin = path.join(remoteHome, '.local', 'bin');
  fs.mkdirSync(remoteBin, { recursive: true });
  fs.writeFileSync(path.join(remoteBin, 'herdr'), `#!/bin/sh
printf '%s\\0' "$@"
if [ "$3" = terminal ]; then cat; fi
`, { mode: 0o755 });
  const calls = [];
  let profile = work;
  let available = true, workspace = null, agent = null, lostStart = false, worker = null;
  const shell = (args, input, bin = 'sh', stripped = false) => new Promise((resolve, reject) => {
    const env = stripped
      ? { HOME: remoteHome, PATH: path.join(dir, 'empty-path') }
      : { ...process.env, HOME: remoteHome, PATH: `${remoteBin}:${process.env.PATH}` };
    const child = execFile(bin, args, { cwd: remoteHome, env, timeout: 3000 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr }));
      else resolve(stdout);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
  const snapshot = () => ({
    workspaces: [...(workspace ? [{ workspace_id: 'w1' }] : []), ...(worker ? [{ workspace_id: worker.workspace_id }] : [])],
    panes: [...(workspace ? [{ pane_id: 'w1:p1', workspace_id: 'w1', cwd: workspace }] : []),
      ...(worker ? [{ pane_id: 'w2:p1', workspace_id: worker.workspace_id, cwd: worker.path }] : [])],
    agents: agent ? [{ ...agent, pane_id: 'w1:p1', agent_session: { value: 'remote-session-id' } }] : [],
  });
  const machines = new Machines({ bin: 'fixture-herdr', ssh: 'fixture-ssh',
    runCommand: async (bin, argv, options) => {
      const call = { bin, argv, options };
      calls.push(call);
      if (bin === 'fixture-herdr') {
        assert.deepEqual(argv, ['machine', 'list', '--json'], 'local CLI only discovers profiles');
        return JSON.stringify([profile, home, disabled]);
      }
      if (!available) throw Object.assign(new Error('SSH disconnected'), { stderr: 'SSH disconnected' });
      assert.equal(bin, 'fixture-ssh');
      assert.equal(argv.at(-2), work.target);
      if (argv.at(-1) === 'sh -se') return shell(['-se'], options.input);
      const args = (await shell(['-c', argv.at(-1)])).split('\0').slice(0, -1);
      call.args = args;
      assert.deepEqual(args.slice(0, 2), ['--session', work.session]);
      if (args[2] === 'api') return envelope({ snapshot: snapshot() });
      switch (args.slice(2, 4).join(' ')) {
        case 'workspace create':
          workspace = args[args.indexOf('--cwd') + 1];
          assert.equal(fs.existsSync(path.join(workspace, 'BOARD.md')), true);
          assert.equal(fs.existsSync(path.join(workspace, 'AGENTS.md')), true);
          return envelope({ workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'w1:p1' } });
        case 'workspace close':
          workspace = null;
          agent = null;
          return envelope({});
        case 'agent start':
          call.brief = fs.readFileSync(path.join(workspace, 'AGENTS.md'), 'utf8');
          agent = { name: args[4], agent: args[6] };
          if (lostStart) throw new Error('SSH disconnected after starting');
          return envelope({});
        case 'agent prompt': return envelope({ submitted: true });
        case 'pane read': return 'remote output\n❯ ';
        case 'worktree list':
          assert.equal(args.at(-1), worker.workspace_id);
          return envelope({ source: { source_checkout_path: worker.path },
            worktrees: [{ path: worker.path, is_linked_worktree: true, branch: worker.branch }] });
        case 'worktree remove':
          assert.deepEqual(args.slice(4), ['--workspace', worker.workspace_id, '--force']);
          worker = null;
          throw new Error('SSH disconnected after removing the worktree');
        default: throw new Error(`Unexpected command ${args.join(' ')}`);
      }
    },
  });
  const localCalls = [];
  const client = { request: async (method, params) => {
    localCalls.push({ method, params });
    if (method === 'session.snapshot') return { snapshot: { workspaces: [], panes: [] } };
    if (method === 'workspace.create') return { workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'w1:p1' } };
    return {};
  } };
  const stores = [];
  const makeStore = () => {
    const store = new OrchestratorStore({
      dir: path.join(dir, 'local app state'), client, machines,
      briefTemplate: '{{root}}\n{{board_path}}\n{{herdr_context}}\n',
      skillTemplate: 'Inbox: {{inbox}}', qaTemplate: 'QA: {{qa_folder}}',
      claudeConfig: path.join(dir, 'claude.json'),
    });
    stores.push(store);
    return store;
  };
  t.after(() => {
    for (const store of stores) store.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const spec = { name: 'Test ticket', root: "~/" + path.basename(root), branch: 'work/branch', agent: 'codex', machineId: work.id };
  return {
    makeStore, machines, calls, client, localCalls, spec, root, snapshot,
    loginShell: (bin, command, input) => shell(bin === 'fish' ? ['--no-config', '-c', command] : ['-c', command], input, bin),
    strippedShell: (command) => shell(['-c', command], undefined, '/bin/sh', true),
    setSession: (session) => { profile = { ...work, session }; },
    setAvailable: (value) => { available = value; },
    loseStartResponse: () => { lostStart = true; },
    workerFor: (branch) => {
      worker = { workspace_id: 'w2', path: path.join(dir, 'remote worktree'), repo: 'repo one', branch };
      return worker;
    },
  };
}

test('default Local creation and scoped remote RPCs use different transports', async (t) => {
  const f = fixture(t);
  const store = f.makeStore();
  const local = await store.create({ ...f.spec, name: 'Local ticket', root: f.root, machineId: undefined });
  assert.equal(local.machine_id, undefined);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.localCalls.map((c) => c.method), ['session.snapshot', 'workspace.create', 'agent.start']);
  assert.deepEqual((await f.machines.list()).map((machine) => machine.id), [work.id, home.id]);
  await assert.rejects(f.machines.request(disabled.id, 'session.snapshot'), /disabled or missing/);
  await assert.rejects(f.machines.request(work.label, 'session.snapshot'), /disabled or missing/);
  const pane_id = scopedId(work.id, local.boss.pane_id);
  const remote = await targetRequest(f.client, f.machines, 'pane.read', { pane_id }, 'pane_id');
  assert.equal(remote.read.text, 'remote output\n❯ ');
  assert.deepEqual(f.calls.at(-1).args, ['--session', work.session, 'pane', 'read', local.boss.pane_id, '--format', 'text']);
  f.setAvailable(false);
  await assert.rejects(targetRequest(f.client, f.machines, 'pane.read', { pane_id }, 'pane_id'), /disconnected/);
  assert.equal(f.localCalls.length, 3);
});

test('a saved machine without forwarding can be refreshed through its named SSH session', async (t) => {
  const f = fixture(t);
  const result = await f.machines.request(work.id, 'session.snapshot', {}, 3400);
  assert.deepEqual(result, { snapshot: { workspaces: [], panes: [], agents: [] } });
  const [discovery, rpc] = f.calls;
  assert.deepEqual(discovery.argv, ['machine', 'list', '--json']);
  assert.equal(rpc.bin, 'fixture-ssh');
  assert.ok(rpc.argv.includes('BatchMode=yes'));
  assert.deepEqual(rpc.args, ['--session', work.session, 'api', 'snapshot']);
  assert.equal(rpc.options.timeout, 3400);
  assert.equal(f.calls.length, 2);
});

test('remote create provisions context before launch and close and restore stay on that machine', async (t) => {
  const f = fixture(t);
  const store = f.makeStore();
  const created = await store.create({ ...f.spec, name: "let's see" });
  const create = f.calls.find((call) => call.args?.slice(2, 4).join(' ') === 'workspace create');
  assert.deepEqual(create.args.slice(4), ['--cwd', created.remote_folder, '--label', "boss: let's see", '--no-focus']);
  assert.equal(created.machine_id, work.id);
  assert.deepEqual(created.herdr, { session: work.session });
  assert.equal(created.root, f.root);
  assert.deepEqual(created.repos.map((repo) => repo.name), ['repo one']);
  const folder = created.remote_folder;
  assert.match(fs.readFileSync(path.join(folder, 'AGENTS.md'), 'utf8'), /BOARD\.md/);
  assert.equal(fs.readFileSync(path.join(folder, '.agents/skills/orchestrate/SKILL.md'), 'utf8'), `Inbox: ${folder}/inbox`);
  assert.equal(fs.readFileSync(path.join(folder, 'qa/AGENTS.md'), 'utf8'), `QA: ${folder}/qa`);
  const launch = f.calls.find((call) => call.args?.[2] === 'agent');
  const lookup = launch.brief.split('\n').find((line) => line.startsWith('/bin/sh -c') && line.includes(' pane get '));
  assert.ok(lookup);
  await assert.rejects(f.strippedShell("herdr --session 'teams' pane get 'w1:p1'"), { code: 127 });
  const output = await f.strippedShell(lookup);
  assert.deepEqual(output.split('\0'), ['--session', 'teams', 'pane', 'get', 'w1:p1', '']);
  await assert.rejects(f.machines.request(work.id, 'session.snapshot', {}, 3000, 'other'), /different Herdr session/);
  assert.deepEqual(launch.args.slice(-4), ['--sandbox', 'workspace-write', '--add-dir', f.root]);
  assert.equal(scopeOrchestrator(created).boss.pane_id, scopedId(work.id, 'w1:p1'));

  fs.writeFileSync(path.join(folder, 'BOARD.md'), '# Remote status\n## Tasks\n- [x] Checked\n');
  fs.writeFileSync(path.join(folder, 'inbox/worker-1761540000.md'), '---\nkind: done\nfrom: worker\n---\nRemote work');
  await store.refreshRemote(work.id);
  assert.equal(store.list()[0].board.title, 'Remote status');
  assert.match(store.list()[0].inbox[0].text, /Remote work/);
  assert.deepEqual(await store.promptBoss(created.slug, "Review '\$HOME'"), { submitted: true });
  assert.deepEqual(f.calls.at(-1).args.slice(-2), ['w1:p1', "Review '\$HOME'"]);

  f.setAvailable(false);
  await store.refreshRemote(work.id);
  assert.match(store.list()[0].remote_error, /disconnected/);
  assert.equal(store.list()[0].board.title, 'Remote status');
  assert.deepEqual(await store.reconcile({ workspaces: [] }, Infinity), [], 'a Local snapshot cannot archive a remote boss');
  assert.deepEqual(await store.reconcile({ workspaces: [] }, Infinity, work.id), [], 'state is unavailable');
  await assert.rejects(store.close(created.slug, {}, null), /disconnected/);
  assert.equal(store.listArchived().length, 0);

  f.setAvailable(true);
  await store.refreshRemote(work.id);
  await store.reconcile(f.snapshot(), Infinity, work.id);
  assert.equal(store.list()[0].remote_error, undefined);
  await store.close(created.slug, {}, null);
  const [archived] = store.listArchived();
  assert.equal(archived.machine_id, work.id);
  f.setAvailable(false);
  await assert.rejects(store.restore(archived.id), /disconnected/);
  assert.equal(store.listArchived()[0].id, archived.id);
  f.setAvailable(true);
  f.setSession('other');
  await assert.rejects(store.restore(archived.id), /differs from the one recorded/);
  assert.equal(store.listArchived()[0].id, archived.id);
  f.setSession(work.session);
  const restored = await store.restore(archived.id);
  assert.match(f.calls.findLast((call) => call.brief).brief, /herdr --session 'teams' pane get 'w1:p1'/);
  assert.equal(restored.remote_folder, folder);
  assert.equal(store.list()[0].board.title, 'Remote status');
  assert.ok(f.calls.some((c) => c.args?.includes('resume') && c.args.includes('remote-session-id')));
  assert.deepEqual(f.localCalls, []);
});

test('a legacy remote brief records the verified session from a live boss snapshot', async (t) => {
  const f = fixture(t);
  const store = f.makeStore();
  const created = await store.create(f.spec);
  const json = store.read(created.slug);
  delete json.herdr;
  store.write(json.slug, json);
  store.refreshBriefs();
  assert.match(fs.readFileSync(path.join(store.folder(json.slug), 'AGENTS.md'), 'utf8'), /not verified yet/);

  const snapshot = f.snapshot();
  const wrongPane = { ...snapshot, panes: [{ ...snapshot.panes[0], pane_id: 'w1:p2' }] };
  await store.reconcile(wrongPane, Infinity, work.id, work.session);
  assert.equal(store.read(json.slug).herdr, undefined);
  await store.reconcile(snapshot, Infinity, work.id, work.session);
  assert.deepEqual(store.read(json.slug).herdr, { session: work.session });
  assert.match(fs.readFileSync(path.join(created.remote_folder, 'AGENTS.md'), 'utf8'), /herdr --session 'teams' pane get 'w1:p1'/);
});

test('refresh uploads the executable search prefix for an existing named-session boss', async (t) => {
  const f = fixture(t);
  const store = f.makeStore();
  const created = await store.create(f.spec);
  const filename = 'AGENTS.md';
  const oldBrief = "herdr --session 'teams' pane get 'w1:p1'\n";
  fs.writeFileSync(path.join(store.folder(created.slug), filename), oldBrief);
  fs.writeFileSync(path.join(created.remote_folder, filename), oldBrief);

  store.dispose();
  const reopened = f.makeStore();
  reopened.refreshBriefs();
  await reopened.refreshRemote(work.id);
  assert.deepEqual(reopened.read(created.slug).herdr, { session: work.session });
  const remoteBrief = fs.readFileSync(path.join(created.remote_folder, filename), 'utf8');
  const lookup = remoteBrief.split('\n').find((line) => line.startsWith('/bin/sh -c') && line.includes(' pane get '));
  const output = await f.strippedShell(lookup);
  assert.deepEqual(output.split('\0'), ['--session', 'teams', 'pane', 'get', 'w1:p1', '']);
});

test('an ambiguous remote start is adopted on reconnect without replay', async (t) => {
  const f = fixture(t);
  const store = f.makeStore();
  f.loseStartResponse();
  await assert.rejects(store.create(f.spec), /disconnected after starting/);
  assert.equal(store.list()[0].status, 'creating');
  assert.equal(store.list()[0].run, null);
  f.setAvailable(false);
  await store.refreshRemote(work.id);
  assert.deepEqual(await store.reconcile({ workspaces: [] }, Infinity, work.id), []);
  f.setAvailable(true);
  await store.refreshRemote(work.id);
  assert.deepEqual(await store.reconcile(f.snapshot(), Infinity, work.id), []);
  assert.equal(store.list()[0].boss.status, 'started');
  assert.equal(f.calls.filter((c) => c.args?.[2] === 'agent' && c.args[3] === 'start').length, 1);
  assert.deepEqual(f.localCalls, []);
});

test('retrying a remote close inspects the worker before more mutations', async (t) => {
  const f = fixture(t);
  const store = f.makeStore();
  const created = await store.create(f.spec);
  const worker = f.workerFor(created.branch);
  const closeArgs = { worktrees: [worker], workerPanes: ['w2:p1'] };
  await assert.rejects(store.close(created.slug, closeArgs, null), /disconnected after removing/);
  assert.equal(store.list()[0].status, 'running');
  assert.equal(store.listArchived().length, 0);
  await store.close(created.slug, closeArgs, null);
  assert.equal(store.listArchived().length, 1);
  assert.equal(f.calls.filter((c) => c.args?.slice(2, 4).join(' ') === 'worktree remove').length, 1);
  assert.deepEqual(f.localCalls, []);
});

test('snapshot, worktree and board ownership keep overlapping IDs and branches apart', () => {
  const snapshot = {
    workspaces: [{ workspace_id: 'w1', worktree: { repo_key: 'repo' } }],
    panes: [{ pane_id: 'w1:p1', workspace_id: 'w1' }],
    agents: [{ pane_id: 'w1:p1' }],
  };
  const left = scopeSnapshot(snapshot, work.id);
  const right = scopeSnapshot(snapshot, home.id);
  assert.notEqual(left.panes[0].pane_id, right.panes[0].pane_id);
  assert.equal(left.agents[0].pane_id, left.panes[0].pane_id);
  assert.equal(snapshot.panes[0].pane_id, 'w1:p1');
  const worktrees = scopeWorktrees({ repo: { worktrees: [{ open_workspace_id: 'w1', path: '/same/path' }] } }, work.id);
  assert.equal(worktrees[left.workspaces[0].worktree.repo_key].worktrees[0].open_workspace_id, left.workspaces[0].workspace_id);
  const room = { branch: 'same', machineId: home.id, desks: [] };
  const tickets = [{ slug: 'local', branch: 'same' }, { slug: 'work', branch: 'same', machine_id: work.id }, { slug: 'home', branch: 'same', machine_id: home.id }];
  assert.equal(view.orchestratorForRoom(room, tickets).o.slug, 'home');
  assert.equal(view.orchestratorFloors([], 'home', tickets[2])[0].orchestrator.slug, 'home');
});

const fishMissing = spawnSync('fish', ['--no-config', '--version']).error?.code === 'ENOENT';
for (const shell of ['sh', 'fish']) {
  test(`remote Herdr argv and terminal stdin survive the ${shell} login shell`, { skip: shell === 'fish' && fishMissing && 'fish is unavailable' }, async (t) => {
    const f = fixture(t);
    const session = "work's session \\ $HOME";
    const machines = new Machines({ runCommand: async () => JSON.stringify([{ ...work, session }]) });
    const argv = ['workspace', 'create', '--cwd', f.root, '--label', "boss: let's see", '--no-focus'];
    const prompt = ['agent', 'prompt', 'w1:p1', "\\\\backslash\\'\"; $HOME $(printf expanded) `printf expanded`\nsecond line 🐟\n\\", ''];
    for (const args of [argv, prompt]) {
      const ssh = await machines.herdrCommand(work.id, args);
      const result = await f.loginShell(shell, ssh.args.at(-1));
      assert.equal(result, ['--session', session, ...args].join('\0') + '\0');
    }
    await assert.rejects(machines.herdrCommand(work.id, ['bad\0arg']), /Unexpected NUL/);

    const terminal = ['terminal', 'session', 'control', 'w1:p1', '--cols', '80', '--rows', '24'];
    const ssh = await machines.herdrCommand(work.id, terminal);
    const input = '{"type":"terminal.input","bytes":"YWJjCg=="}\n{"type":"terminal.release"}\n';
    const result = await f.loginShell(shell, ssh.args.at(-1), input);
    assert.equal(result, ['--session', session, ...terminal, input].join('\0'));
  });
}

test('remote terminal control uses the configured SSH destination and session', async (t) => {
  const f = fixture(t);
  const argv = ['terminal', 'session', 'control', 'w1:p1', '--cols', '80', '--rows', '24'];
  const ssh = await f.machines.herdrCommand(work.id, argv);
  assert.equal(ssh.bin, 'fixture-ssh');
  assert.equal(ssh.args.at(-2), work.target);
  assert.equal(await f.loginShell('sh', ssh.args.at(-1)), ['--session', work.session, ...argv, ''].join('\0'));
  assert.ok(ssh.args.includes('BatchMode=yes'));
  assert.ok(ssh.args.includes('ConnectTimeout=5'));

  const routed = [];
  const fake = path.join(__dirname, 'fixtures', 'fake-herdr.js');
  const terminals = new StreamManager(() => {}, { bin: fake, machines: { herdrCommand: async (id, args) => {
    routed.push({ id, args });
    return { bin: fake, args };
  } } });
  t.after(() => terminals.closeAll());
  const local = await terminals.open({ paneId: 'w1:p1' });
  const remote = await terminals.open({ paneId: scopedId(work.id, 'w1:p1'), cols: 80, rows: 24 });
  assert.deepEqual(routed, [{ id: work.id, args: argv }]);
  assert.deepEqual([...terminals.streams.keys()], [local, remote]);
  await Promise.all([terminals.close(remote), terminals.close(local)]);
});

test('a confirmed server rejection is distinct from an ambiguous transport error', async () => {
  const machines = new Machines({ runCommand: async (_bin, args) => {
    if (args[0] === 'machine') return JSON.stringify([work]);
    throw failure('not_git_worktree', 'No checkout');
  } });
  await assert.rejects(machines.request(work.id, 'worktree.list', { workspace_id: 'w1' }), { answered: true, code: 'not_git_worktree' });
});
