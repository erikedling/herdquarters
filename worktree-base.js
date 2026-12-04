// The base for a new worktree: origin's default branch, fetched fresh, as a
// commit SHA. herdr branches from the repo's checked-out HEAD when no base is
// given, so a stale local main made stale worktrees. A SHA rather than a ref
// like origin/main, because git sets a remote-tracking start point as the new
// branch's upstream, and a plain `git push` could then target main.

const { execFile } = require('node:child_process');

const FETCH_TIMEOUT_MS = 20_000;
const GIT_TIMEOUT_MS = 10_000;

// There is no terminal to type a password or passphrase into.
function gitEnv(env = process.env) {
  return { ...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_SSH_COMMAND: `${env.GIT_SSH_COMMAND || 'ssh'} -o BatchMode=yes` };
}

function runGit(cwd, args, { timeout = GIT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', cwd, ...args], { timeout, env: gitEnv(), maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(new Error(String(stderr || err.message).trim().split('\n').pop()), { timedOut: !!err.killed }));
      else resolve(String(stdout).trim());
    });
  });
}

// repo: any checkout of the repo. base: what the user typed, or empty for the
// default. Resolves { base: sha | null, notice: string | null }; base null
// means create without --base (from HEAD), and notice says why.
async function resolveBase(repo, base = '', { git = runGit } = {}) {
  const sha = (ref) => git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => '');
  try { await git(repo, ['fetch', '--quiet', 'origin'], { timeout: FETCH_TIMEOUT_MS }); } catch (err) {
    // A base the user typed may be local, so it goes ahead even if the fetch fails.
    if (!base) return { base: null, notice: `Could not fetch origin (${err.timedOut ? 'timed out' : err.message || 'failed'}), so the worktree starts from the current HEAD.` };
  }
  if (base) {
    // Unknown to git: hand it to herdr as typed, which reports the error.
    return { base: (await sha(base)) || base, notice: null };
  }
  let commit = await sha('origin/HEAD');
  if (!commit) {
    await git(repo, ['remote', 'set-head', 'origin', '--auto'], { timeout: FETCH_TIMEOUT_MS }).catch(() => {});
    commit = await sha('origin/HEAD');
  }
  if (!commit) return { base: null, notice: 'origin has no default branch (origin/HEAD), so the worktree starts from the current HEAD.' };
  return { base: commit, notice: null };
}

module.exports = { resolveBase, runGit, gitEnv, FETCH_TIMEOUT_MS };
