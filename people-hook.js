// Claude Code hook (UserPromptSubmit and SessionStart) for every Claude agent
// the office starts: `people-hook.js <seen dir> <orchestrators dir>`. Only in a
// boss folder (a direct child of the orchestrators dir with a PEOPLE.md) does
// it speak: when PEOPLE.md changed since this session last saw it, it adds a
// note with who left, who took over whose agent name, and the current table,
// so the boss does not act on a name it remembers from before. One marker per
// session in the seen dir. It never blocks the prompt: it always exits 0 and
// says nothing when anything goes wrong.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MARK_KEEP_MS = 14 * 24 * 60 * 60 * 1000;

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const safeId = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);

function bossFolder(cwd, orchestratorsDir) {
  if (typeof cwd !== 'string' || !cwd || !orchestratorsDir) return null;
  const dir = real(cwd);
  if (path.dirname(dir) !== real(orchestratorsDir)) return null;
  return fs.existsSync(path.join(dir, 'PEOPLE.md')) ? dir : null;
}

// The table (or the "nobody" line) and the change lines of a PEOPLE.md.
function parsePeopleFile(text) {
  const [top, recent = ''] = String(text).split(/^## Recent changes\s*$/m);
  const table = top.split('\n').filter((l) => l.startsWith('|') || l.startsWith('_Nobody'));
  const changes = recent.split('\n').filter((l) => l.startsWith('- '));
  return { table, changes };
}

function readMark(file) {
  try {
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    return m && typeof m.hash === 'string' && Array.isArray(m.seen) ? m : null;
  } catch { return null; }
}

function writeMark(dir, file, mark, now) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(mark));
  fs.renameSync(tmp, file);
  for (const name of fs.readdirSync(dir)) {
    const f = path.join(dir, name);
    try { if (now - fs.statSync(f).mtimeMs > MARK_KEEP_MS) fs.unlinkSync(f); } catch { /* gone */ }
  }
}

function note(file, changes, table, sinceLastSeen) {
  return [
    sinceLastSeen
      ? `Herdquarters: the people in this office changed since you last looked (${file}).`
      : `Herdquarters: the people in this office (${file}) changed recently; names in your earlier context or summary may be out of date.`,
    ...(changes.length
      ? ['Changes, newest first:', ...changes]
      : ['Nobody left or took over an agent name; the table changed.']),
    'A name the user uses may belong to someone who left. Before acting on a name, check it against this table; if that person left, tell the user who has the agent name now and ask before acting on them.',
    'Current people:',
    ...table,
  ].join('\n');
}

// The additionalContext for this hook input, or null to stay silent. Updates the session's marker.
function peopleNote(input, { seenDir, orchestratorsDir, now = Date.now() } = {}) {
  if (!input || typeof input !== 'object' || !input.session_id || !seenDir) return null;
  const event = input.hook_event_name;
  if (event !== 'UserPromptSubmit' && event !== 'SessionStart') return null;
  const folder = bossFolder(input.cwd, orchestratorsDir);
  if (!folder) return null;
  const file = path.join(folder, 'PEOPLE.md');
  const text = fs.readFileSync(file, 'utf8');
  const { table, changes } = parsePeopleFile(text);
  const hash = crypto.createHash('sha1').update(text).digest('hex');
  const markFile = path.join(seenDir, `${safeId(input.session_id)}.json`);
  const mark = readMark(markFile);
  try { writeMark(seenDir, markFile, { hash, seen: changes }, now); } catch { /* says it again next time */ }

  if (event === 'SessionStart') {
    // A new or cleared session reads PEOPLE.md from its brief; a resumed or compacted one may carry old names.
    if (input.source === 'startup' || input.source === 'clear') return null;
    return changes.length ? note(file, changes, table, false) : null;
  }
  if (mark && mark.hash === hash) return null;
  const fresh = mark ? changes.filter((c) => !mark.seen.includes(c)) : changes;
  if (!mark && !fresh.length) return null;
  return note(file, fresh, table, !!mark);
}

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

async function main([seenDir, orchestratorsDir] = process.argv.slice(2)) {
  let input = null;
  try { input = JSON.parse(await readStdin()); } catch { return; }
  let context = null;
  try { context = peopleNote(input, { seenDir, orchestratorsDir }); } catch { return; }
  if (context) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: context } }));
}

if (require.main === module) {
  main().then(() => { process.exitCode = 0; }, () => { process.exitCode = 0; });
}

module.exports = { bossFolder, parsePeopleFile, peopleNote, main };
