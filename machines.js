const { execFile } = require('node:child_process');
const { posix } = require('node:path');

const PROFILE_ID = /^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/;
const prefix = 'machine:';
const scopedId = (machineId, id) => machineId && id != null ? `${prefix}${machineId}:${id}` : id;
function splitId(id) {
  if (typeof id !== 'string' || !id.startsWith(prefix)) return { machineId: null, id };
  const match = /^machine:([a-zA-Z0-9_-]+):(.+)$/.exec(id);
  if (!match || !PROFILE_ID.test(match[1]) || /^-|\0/.test(match[2])) throw new Error('Invalid machine-scoped Herdr ID.');
  return { machineId: match[1], id: match[2] };
}

function shellQuote(value) {
  if (String(value).includes('\0')) throw new Error('Unexpected NUL in remote command.');
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function loginShellQuote(value) {
  const text = String(value);
  if (text.includes('\0')) throw new Error('Unexpected NUL in remote command.');
  // Fish interprets backslashes inside single quotes. Put each backslash or
  // apostrophe in its own double-quoted segment, which fish and sh agree on.
  return "'" + text.replace(/['\\]/g, (character) => character === "'" ? `'"'"'` : `'"\\\\"'`) + "'";
}

// Use a POSIX shell so the caller's shell and PATH do not affect the search
// syntax. This is also the prefix used by the commands in generated briefs.
function herdrShellPrefix(setup = '') {
  const script = setup + 'PATH="${PATH:+$PATH:}${HOME:+$HOME/.local/bin:$HOME/.nix-profile/bin:}/run/current-system/sw/bin:/opt/homebrew/bin:/usr/local/bin"; export PATH; exec herdr "$@"';
  return `/bin/sh -c ${loginShellQuote(script)} herdr`;
}

function run(file, args, { input, timeout = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        reject(err);
      } else resolve(stdout);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const option = (flag, value) => value == null ? [] : [flag, String(value)];
const focus = (value) => value ? '--focus' : '--no-focus';
const commands = {
  'session.snapshot': () => ['api', 'snapshot'],
  'workspace.create': (p) => ['workspace', 'create', '--cwd', p.cwd, ...option('--label', p.label), focus(p.focus)],
  'workspace.close': (p) => ['workspace', 'close', p.workspace_id],
  'worktree.list': (p) => ['worktree', 'list', '--workspace', p.workspace_id],
  'worktree.open': (p) => ['worktree', 'open', '--workspace', p.workspace_id, '--path', p.path, focus(p.focus)],
  'worktree.create': (p) => ['worktree', 'create', '--workspace', p.workspace_id, '--branch', p.branch, ...option('--base', p.base), focus(p.focus)],
  'worktree.remove': (p) => ['worktree', 'remove', '--workspace', p.workspace_id, ...(p.force ? ['--force'] : [])],
  'tab.create': (p) => ['tab', 'create', '--workspace', p.workspace_id, ...option('--cwd', p.cwd), ...option('--label', p.label), focus(p.focus)],
  'pane.close': (p) => ['pane', 'close', p.pane_id],
  'pane.rename': (p) => ['pane', 'rename', p.pane_id, p.label || '--clear'],
  'pane.read': (p) => ['pane', 'read', p.pane_id, ...option('--source', p.source), ...option('--lines', p.lines), '--format', 'text'],
  'pane.process_info': (p) => ['pane', 'process-info', '--pane', p.pane_id],
  'pane.send_text': (p) => ['pane', 'send-text', p.pane_id, p.text],
  'pane.send_keys': (p) => ['pane', 'send-keys', p.pane_id, ...p.keys],
  'agent.start': (p) => ['agent', 'start', p.name, '--kind', p.kind, '--pane', p.pane_id, '--timeout', String(p.timeout_ms), ...(p.args?.length ? ['--', ...p.args] : [])],
  'agent.prompt': (p) => ['agent', 'prompt', p.target, p.text],
};

function rpcError(method, err) {
  let failure;
  try { failure = JSON.parse(err.stderr)?.error; } catch { /* SSH and timeouts can also fail */ }
  if (failure?.code) {
    return Object.assign(new Error(`${method}: ${failure.message}`), { code: failure.code, answered: true });
  }
  return new Error(`${method}: ${err.stderr?.trim() || (err.killed ? 'timed out' : err.message)}`);
}

class Machines {
  constructor({ bin = 'herdr', ssh = 'ssh', runCommand = run } = {}) {
    this.bin = bin;
    this.ssh = ssh;
    this.runCommand = runCommand;
    this.listing = null;
  }

  list() {
    if (!this.listing) {
      this.listing = this.runCommand(this.bin, ['machine', 'list', '--json']).then((out) => {
        const profiles = JSON.parse(out);
        if (!Array.isArray(profiles)) throw new Error('Herdr did not return a machine list.');
        return profiles.filter((p) => p.enabled === true && typeof p.id === 'string' && PROFILE_ID.test(p.id));
      }).finally(() => { this.listing = null; });
    }
    return this.listing;
  }

  async get(id) {
    const profile = typeof id === 'string' && PROFILE_ID.test(id) && (await this.list()).find((p) => p.id === id);
    if (!profile) throw new Error(`Herdr machine ${id} is disabled or missing.`);
    return profile;
  }

  async request(id, method, params = {}, timeout = 8000, expectedSession) {
    if (!Object.hasOwn(commands, method)) throw new Error(`Unsupported remote Herdr request: ${method}`);
    // Use one transport for the whole request. Older Herdr builds can serve
    // these commands locally even when they lack saved-machine forwarding.
    const command = await this.herdrCommand(id, commands[method](params), expectedSession);
    try {
      const out = await this.runCommand(command.bin, command.args, { timeout });
      if (method === 'pane.read') return { read: { text: out } };
      const message = JSON.parse(out);
      if (message.error) throw Object.assign(new Error(), { stderr: out });
      return message.result ?? message;
    } catch (err) { throw rpcError(method, err); }
  }

  sshArgs(profile, command) {
    if (typeof profile.target !== 'string' || !profile.target || /^[\s-]|[\x00-\x20\x7f]/.test(profile.target)) {
      throw new Error('Invalid SSH target in the saved Herdr profile.');
    }
    return ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=5',
      '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', profile.target, command];
  }

  async shell(id, script, timeout) {
    const profile = await this.get(id);
    try {
      return await this.runCommand(this.ssh, this.sshArgs(profile, 'sh -se'), { input: script, timeout });
    } catch (err) {
      throw new Error(`${profile.label || id}: ${err.stderr?.trim() || (err.killed ? 'SSH timed out' : err.message)}`);
    }
  }

  async herdrCommand(id, args, expectedSession) {
    const profile = await this.get(id);
    if (typeof profile.session !== 'string' || !profile.session.trim()) throw new Error('Missing session in the saved Herdr profile.');
    if (expectedSession != null && profile.session !== expectedSession) {
      throw new Error('The saved machine points to a different Herdr session.');
    }
    const prefix = herdrShellPrefix('unset HERDR_SOCKET HERDR_SOCKET_PATH HERDR_ENV HERDR_WORKSPACE_ID HERDR_TAB_ID HERDR_PANE_ID; ');
    // Pass values as positional parameters to keep them out of the script and leave stdin open.
    const command = [prefix, '--session', ...[profile.session, ...args].map(loginShellQuote)].join(' ');
    return { bin: this.ssh, args: this.sshArgs(profile, command) };
  }
}

function scopeSnapshot(snapshot, machineId) {
  const scope = (id) => scopedId(machineId, id);
  return {
    workspaces: (snapshot.workspaces || []).map((w) => ({
      ...w, machineId, focused: false, workspace_id: scope(w.workspace_id),
      worktree: w.worktree && { ...w.worktree, repo_key: scope(w.worktree.repo_key) },
    })),
    panes: (snapshot.panes || []).map((p) => ({ ...p, machineId, pane_id: scope(p.pane_id), workspace_id: scope(p.workspace_id), tab_id: scope(p.tab_id) })),
    agents: (snapshot.agents || []).map((a) => ({ ...a, machineId, pane_id: scope(a.pane_id), workspace_id: scope(a.workspace_id), tab_id: scope(a.tab_id) })),
  };
}

function scopeWorktrees(worktrees, machineId) {
  return Object.fromEntries(Object.entries(worktrees).map(([key, value]) => [scopedId(machineId, key), {
    ...value, source: value.source && { ...value.source,
      source_workspace_id: scopedId(machineId, value.source.source_workspace_id), repo_key: scopedId(machineId, value.source.repo_key),
    },
    worktrees: value.worktrees.map((w) => ({ ...w, open_workspace_id: scopedId(machineId, w.open_workspace_id) })),
  }]));
}

function scopeOrchestrator(json) {
  if (!json.machine_id) return json;
  return { ...json, boss: { ...json.boss,
    workspace_id: scopedId(json.machine_id, json.boss.workspace_id), pane_id: scopedId(json.machine_id, json.boss.pane_id),
  } };
}

function remoteRoot(root) {
  if (typeof root !== 'string' || !/^(\/|~(?:\/|$))/.test(root) || /[\r\n\0]/.test(root)) {
    throw new Error('Enter an absolute path or a ~/ path on the selected machine.');
  }
  return root.startsWith('~') ? '"$HOME"' + shellQuote(root.slice(1)) : shellQuote(root);
}

const remoteGit = (cwd, args) => `GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND='ssh -o BatchMode=yes' git -C ${shellQuote(cwd)} ${args.map(shellQuote).join(' ')} </dev/null`;

const enterRoot = (root) => `CDPATH= cd ${remoteRoot(root)}
root=$(pwd -P)
`;
const reposLoop = `for dir in "${'${root%/}'}"/* "${'${root%/}'}"/.[!.]* "${'${root%/}'}"/..?*; do
  [ -d "$dir/.git" ] || [ -f "$dir/.git" ] || continue
`;
async function scanRemote(machines, id, root) {
  const out = await machines.shell(id, enterRoot(root) + `printf '%s\\0' "$root"
` + reposLoop + `  branch=$(git -C "$dir" symbolic-ref --short HEAD 2>/dev/null || git -C "$dir" rev-parse --short HEAD 2>/dev/null || :)
  printf '%s\\0%s\\0%s\\0' "${'${dir##*/}'}" "$dir" "$branch"
done`);
  const [absolute, ...fields] = out.split('\0');
  if (!absolute.startsWith('/') || fields.pop() !== '' || fields.length % 3) throw new Error('Invalid remote repository listing.');
  const repos = [];
  for (let i = 0; i < fields.length; i += 3) repos.push({ name: fields[i], path: fields[i + 1], branch: fields[i + 2] });
  return { root: absolute, repos: repos.sort((a, b) => a.name.localeCompare(b.name)) };
}

async function remoteBranches(machines, id, root) {
  const { repos } = await scanRemote(machines, id, root);
  const out = await machines.shell(id, repos.map((repo) =>
    `printf '%s\\0' ${shellQuote(repo.name)}; ${remoteGit(repo.path, ['worktree', 'list', '--porcelain'])}; printf '\\0'`).join('\n'));
  const fields = out.split('\0');
  fields.pop();
  if (fields.length !== repos.length * 2) throw new Error('Invalid remote worktree listing.');
  return Object.fromEntries(repos.map((repo, i) => [repo.name,
    [...fields[i * 2 + 1].split(/\n\n+/).slice(1).join('\n').matchAll(/^branch refs\/heads\/(.+)$/gm)].map((m) => m[1]),
  ]));
}

const stateDirs = ['inbox', 'inbox/done', 'alerts', 'qa', 'ops', 'slack', 'slack/waiting'];
const checkState = (folder) => `test ! -L ${shellQuote(folder)}
CDPATH= cd ${shellQuote(folder)}
`;

function writeFiles(files) {
  return Object.entries(files).map(([file, body]) => {
    const parents = posix.dirname(file).split('/');
    const prepare = parents.map((_part, i) => {
      const dir = shellQuote(parents.slice(0, i + 1).join('/'));
      return `test ! -L ${dir}\nmkdir -p ${dir}\n`;
    }).join('');
    return `${prepare}test ! -L ${shellQuote(file)}
tmp=$(mktemp ${shellQuote(posix.join(posix.dirname(file), '.herdquarters.XXXXXXXX'))})
printf '%s' ${shellQuote(body)} > "$tmp"
test ! -d ${shellQuote(file)}
mv -f "$tmp" ${shellQuote(file)}
`;
  }).join('');
}

async function provision(machines, id, key) {
  const out = await machines.shell(id, `umask 077
base="$HOME/.local/state/herdquarters/orchestrators"
mkdir -p "$base"
folder="$base/"${shellQuote(key)}
mkdir "$folder"
CDPATH= cd "$folder"
mkdir -p ${stateDirs.map(shellQuote).join(' ')}
pwd -P`);
  const folder = out.trimEnd();
  if (!folder.startsWith('/') || /[\r\n\0]/.test(folder)) throw new Error('Invalid remote orchestrator folder.');
  return folder;
}

async function exchangeFiles(machines, id, folder, files) {
  const out = await machines.shell(id, `umask 077
${checkState(folder)}${writeFiles(files)}
for dir in inbox inbox/done alerts slack slack/waiting; do
  test -d "$dir" && test ! -L "$dir" || exit 1
done
for file in BOARD.md inbox/*.md inbox/done/*.md alerts/*.md slack/WATCHES.md slack/state.json slack/waiting/*.md; do
  if [ -f "$file" ] && [ ! -L "$file" ]; then
    printf '%s\\0' "$file"
    cat "$file"
    printf '\\0'
  fi
done`);
  const parts = out.split('\0');
  if (parts.pop() !== '' || parts.length % 2) throw new Error('Invalid remote board data.');
  const filesByPath = new Map();
  for (let i = 0; i < parts.length; i += 2) {
    const file = parts[i];
    if (!/^(BOARD\.md|slack\/(WATCHES\.md|state\.json)|(inbox(\/done)?|alerts|slack\/waiting)\/[^/]+\.md)$/.test(file) || /[\\\r\n]/.test(file)) {
      throw new Error('Invalid filename in remote board data.');
    }
    filesByPath.set(file, parts[i + 1]);
  }
  if (!filesByPath.has('BOARD.md')) throw new Error('Remote board is missing.');
  return filesByPath;
}

module.exports = { Machines, herdrShellPrefix, loginShellQuote, splitId, scopeSnapshot, scopeWorktrees, scopeOrchestrator, scopedId, scanRemote, remoteBranches, remoteGit, provision, exchangeFiles };
