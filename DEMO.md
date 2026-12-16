# The Herdquarters demo

A scripted office for showing Herdquarters to an audience. It uses fixture mode with
its own made-up company, Ekorre (grocery delivery), and you step it through a
working day. Nothing in it is live: no herdr, no agents, no GitHub, Slack or
dashboards. The people, repos, tickets and numbers are all made up.

The presenter notes (what to say and show at each step) are in [DEMO-NOTES.md](DEMO-NOTES.md).

## Run it

```sh
scripts/demo.sh
```

That stops a demo that is already running, writes fresh data into a scratch
folder (`$TMPDIR/herdquarters-demo`) with a fresh app profile, and opens the
window. Run the same command again to start over from the beginning. Sound is
on by default; rehearse with `--muted`.

| Option | |
|---|---|
| `--muted` | No sound (the alert chime, reminders) |
| `--name NAME` | Who "you" are in the office: PiPi's greeting, Slack mentions, branch names. Default `Fredrik` |
| `--place office` | The plain office instead of the seasonal visit (North Pole until 26 Dec) |
| `--beat N` or `--beat alert` | Start at a beat (by number or id, see below) |
| `--size 1920x1080`, `--fullscreen` | Window size for the projector |
| `--settings '{"scale":1}'` | Any settings, e.g. a bigger office (`scale`) or another `style` |
| `--indicator` | Show the beat indicator from the start |
| `--autoplay 20` | Go to the next beat every 20 s (off unless you ask) |
| `--foreground` | Keep the terminal attached and show the log |
| `--stop` | Only stop the demo |

The demo never touches the installed app: not `~/Applications/Herdquarters.app`
and not `~/Library/Application Support/Herdquarters` or `agent-office`. It runs
this checkout's own Electron with its own profile (`OFFICE_USER_DATA`), so the
two windows don't share a lock, a port or settings. There are no global
hotkeys. The demo keys only work while the demo window has focus.

## Keys

| Key | |
|---|---|
| **Cmd+Shift+→** or **PageDown** | Next beat (a presenter clicker sends PageDown) |
| **Cmd+Shift+←** or **PageUp** | Previous beat |
| **Cmd+Shift+0** | Start over: fresh data and the window reloaded with nothing remembered, beat 1. The same as running the script again; press it after a rehearsal |
| **Cmd+Shift+B** | Show or hide the beat indicator (a small "3/16 · …" at the top right) |

You can jump around freely. Each beat is the whole office as it is at that
point, worked out from the beat alone, so going back or skipping ahead gives
the same picture as getting there step by step. Things you do in between are
kept until you start over: a dismissed alert, a seen Slack ticket, notes and
restored orchestrators. Times on screen are fixed the first time you reach a
beat, so they don't move while you step back and forth.

Going back doesn't replay sounds (the alert chime plays once per run) and
doesn't take away done tickets that already showed. Use Start over for a clean run.

Remote control from a terminal (one line per command):
`echo next >> "$TMPDIR/herdquarters-demo/control"`. Commands: `next`, `prev`,
`start`, `beat N`, `tab <slug|office>`, `open <pane>`, `close`, `chat`,
`slack <slug>`, `archived`, `escape`, `say <text>` (to PiPi), `type <text>` (into the open terminal, then Enter),
`press <key> [shift meta …]`, `probe` (logs reception, the alert banner and chimes made), `wait <ms>`,
`shot <file.png>`.

## What you can click

- Any desk or reception ticket opens a canned terminal for that agent (Claude
  Code, Codex, Pi or a shell) that follows the beats. You can type into it and
  press Enter: the line goes into the conversation and the agent replies briefly.
  Hovering a desk shows its last lines.
- Suggestion chips and free QA/Ops desks send their prompt to the boss; it
  shows in the boss's terminal and the boss works for a few seconds.
- PiPi: the chat has the morning brief. Ask "what's waiting on me?" for a
  summary of the current beat, or "remind me to … at 15" to pin a note.
- Corkboard, Slack dialog (Dismiss works), alert Dismiss, whiteboard tooltips,
  settings, themes and locations all work.
- **Restore…** (right-click **+**, or the link in the new-orchestrator
  dialog): 10 archived orchestrators with the name filter. Restore brings one
  back as a new tab with its boss.
- Links (PRs, dashboards, Slack) and "Open in editor" open nothing; a short
  notice says what would have opened.

## The beats

The four orchestrators are **EKO-412 Express delivery** (Claude, orders-api +
shop-web, with a Slack watcher), **EKO-398 Gift cards** (Pi, with QA),
**EKO-405 Checkout cache** (Claude, with ops) and **EKO-377 Search ranking**
(Codex, variants `--a` and `--b`). The Office tab has plain agents: a Claude
agent in mobile-app and one in shop-web, Codex in infra, Pi in design-system,
and a few shells.

1. **A calm morning** (`morning`). Every tab is working, nobody waits on you. PiPi
   comes down with "Good morning! Your brief is ready"; click it for the brief.
   Corkboard reminders on the wall, plan usage in the status bar, model and
   effort signs under the Claude desks. On the Office tab, the mobile-app agent's
   paper pile is spilling over with a "compact?" note.
2. **A worker finishes** (`api-done`). Express delivery: the orders-api worker sits back,
   two board lines tick off (3/5), the boss opens PR #231 (its terminal shows
   `gh pr create`), and a PR icon appears on the room in the sidebar.
3. **Stuck on a permission prompt** (`permission`). Express delivery: the shop-web worker raises its hand
   with a red ?, a "needs you" ticket in reception, "1 waiting on you" on the
   tab. Its terminal shows Claude Code's "Do you want to proceed?" for the Playwright suite.
4. **The boss needs you** (`boss-asks`). Express delivery: the boss asks about the
   express fee, so the question goes on the board. The boss raises its hand,
   reception gets the boss's "needs you" ticket and the tab says "2 waiting on you".
5. **Someone in Slack waits on you** (`slack`). Lina asks in #express-delivery whether express makes
   Friday's campaign. The watcher picks up the phone for a short check, hangs up,
   then the red phone rings and a Slack ticket appears. Open it (or the Slack
   sign) for the message; the ringing stops.
6. **Ops watches a deploy** (`deploy`). Checkout cache: the ops agent sits down at
   the Ops desk. Its terminal shows `gh run watch` and green checks every 15 s.
7. **An alert fires** (`alert`). A red banner on every tab with "Open dashboard",
   **Go to tab** and **Dismiss**, a chime, an "⚠ deploy alert" flag on the tab,
   the ops agent on its feet with a red !, and an alert ticket first in reception.
8. **The investigation lands as a question** (`investigate`). The orders-api worker found the cause and walks over to the boss
   with a ?. The boss puts "roll back #229 or hotfix?" on the board, so you get a
   "needs you" ticket.
9. **QA review starts** (`qa-review`). Gift cards: the last task ticks off and the QA reviewer
   sits down in the boss room (a Pi agent) and reads the diffs.
10. **QA has findings** (`qa-findings`). Changes requested (one must, one should). The board gets
    the two fixes as tasks (4/7), both workers start working, and the boss's terminal lists them.
11. **Context fills up and compacts** (`compact`). Office tab: the mobile-app agent compacts. Its pile
    flies off and the battery refills; its terminal says "Conversation compacted".
    The infra Codex agent finishes its Terraform plan and waves (a done ticket).
12. **Two variants side by side** (`variants`). Search ranking: variants a and b report
    nDCG and latency. The boss suggests keeping b, and the suggestions show as
    chips under the tabs (click one to send it, ✕ to decline).
13. **You answered** (`answers`). The fee question and the hotfix question are gone, the
    permission was approved, Lina got her answer (the Slack ticket goes), and
    the workers are back at work on the fee rule and the hotfix.
14. **QA approves** (`qa-approved`). Gift cards: the second review approves and every task is done
    (7/7). PiPi flies to the card and celebrates with confetti.
15. **The alert recovers** (`recovered`). Hotfix #233 is out, and the banner goes with a "Recovered" notice.
16. **Wrapping up** (`wrap`). Express delivery: shop-web finishes, PR #232 opens, 5/5 with
    suggestions for QA and watching the deploy. The Next.js upgrade on the
    Office tab finishes and waves. PiPi's reminder fires: "Merge the EKO-412 PRs".

Good to know:
- PiPi flies to a tab that has something waiting on you and says so for 45 s,
  as it does in the real office. The bubble can cover the alert banner meanwhile.
- Bosses that finish a turn wave for a moment like any agent.
- At beats 15 and 16 the "Recovered: …" notice sits in the top bar for 12 s
  and squeezes the tabs into two rows, hiding Search ranking and **+** until it goes.
- The morning brief shows on any day, weekends included, so you can rehearse
  whenever you like.

## Not in the demo

- **Creating an orchestrator** with **+** works (the wizard lists the made-up repos)
  and gives you an idle boss, but nothing happens after that: there is no real
  agent to take the task.
- **Closing a tab** archives it so it shows up in Restore, but the dialog can't
  read uncommitted files or unpushed commits for the made-up folders. Use
  discard, never push. Start over (Cmd+Shift+0) to get the tab back.
- **New worktree, new terminal, starting an agent at a shell desk** and **renaming**
  say that they are not part of the demo.
- Real terminal behaviour (scrollback, Cmd+click paths, pasting images) isn't
  faked. Typing is echoed and answered in one line.

## How it works

`OFFICE_DEMO=1` (set by `scripts/demo.sh`) turns on fixture mode and swaps in `demo/`.
- `demo/world.js` is the company and its desks.
- `demo/timeline.js` holds the beats. `sceneAt()` is a pure function from beat
  to office: agent states, board, inbox, alert and Slack files, and PRs.
- `demo/screens.js` holds the canned terminals.
- `demo/seed.js` writes the data that is the same at every start.
- `demo/index.js` connects it all to `main.js`. It writes each beat's files into
  the scratch folder, fakes herdr for the orchestrator store (so Restore works),
  feeds the terminal panel, and handles the keys.

Tests: `test/demo.test.js`.
