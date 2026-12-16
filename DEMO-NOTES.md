# Herdquarters demo: presenter notes

Show'n'tell (date to be set)

## Before you start

- **Start:** tell your boss desk "Run the demo". Starting it again begins from scratch.
- **Keys** (the demo window needs focus):
  - Next step: PageDown or Cmd+Shift+→. A presenter clicker sends PageDown.
  - Back: PageUp or Cmd+Shift+←.
  - Start over: Cmd+Shift+0.
  - Step indicator: Cmd+Shift+B. It's hidden by default and shows a small "3/16" at the top right.
- **Going back** doesn't replay sounds or remove "done" tickets. Use Start over before the real run.
- **Avoid on stage:** new worktree, new terminal, starting an agent on a shell, renaming. They only say "not part of the demo". Links (PRs, dashboards, Slack) open nothing.
- **Everything is made up:** Ekorre is an invented grocery-delivery company. No real code, agents or data.

## The setup: what you're looking at (step 1)

- **Say:** every coloured tab is one *orchestrator*, a boss agent I gave one ticket to. The boss opens workers in the repos the ticket needs, one git worktree each, coordinates them and keeps a board. The Office tab holds agents I started by hand.
- **Say:** every agent is a person at a desk. Typing means working, a raised hand means it needs me, a wave means it's done. I can tell at a glance who needs me without reading ten terminals.
- **Show:**
  - Click a desk to open its terminal.
  - Hover a desk to see its last lines.
  - The model and effort sign under each Claude desk.
  - Claude, Codex and pi agents side by side.
  - Plan usage in the status bar.
- **PiPi** (the bird): "Good morning! Your brief is ready". Click it. It's a small assistant that reads every board and tells me what needs me today. The corkboard holds my reminders.

## The four sample orchestrators

### EKO-412 Express delivery: a normal ticket across two repos (steps 2–5, 13, 16)
- **Step 2, a worker finishes:** the orders-api worker sits back, two board lines tick off and the boss opens PR #231.
  - **Say:** workers report to the boss through small inbox files, not by chatting. The boss checks the result against what it asked for before ticking anything off.
- **Step 3, permission prompt:** the shop-web worker raises its hand: Claude Code wants to run the Playwright suite.
  - **Say:** an agent waiting on a permission is the classic "it's been stuck for an hour and I didn't notice". Here it becomes a ticket in reception.
- **Step 4, the boss asks:** a product question about the express fee.
  - **Say:** the boss only asks what it can't find out by reading the code. Everything else it decides and reports.
- **Step 5, Slack:** Lina waits on me in #express-delivery and the red phone rings.
  - **Say:** a Slack watcher follows the threads that belong to my tickets. It never answers for me; it tells me someone is waiting.
- **Step 13:** I answered, and everyone is back at work.
- **Step 16:** the second PR opens and the board is 5/5. The **Next** chips suggest QA and watching the deploy.

### EKO-405 Checkout cache: deploy watch and an alert (steps 6–8, 15)
- **Step 6:** an ops agent sits down at the Ops desk and watches the deploy: `gh run watch`, green checks.
  - **Say:** ops only reads. It never changes anything in prod.
- **Step 7, alert:** red banner, chime, ⚠ on the tab, the ops agent jumps up.
- **Step 8:** a worker investigates without changing anything, finds the cause, and the boss asks "roll back #229 or hotfix?".
  - **Say:** I make the decision, and the agents get me there in minutes.
- **Step 15:** the hotfix is out and the banner turns into "Recovered". The tab row squeezes for about 12 seconds; that's expected.

### EKO-398 Gift cards: the QA reviewer (steps 9, 10, 14)
- **Step 9:** all tasks done, so a separate QA reviewer sits down in the boss room and reads the diffs.
- **Step 10:** "changes requested", one must and one should. They become tasks on the board and the workers fix them.
  - **Say:** QA is a second agent with a fresh brief that never edits code. It catches what the worker is too close to see. In real use it has run the app and clicked through it, not just read the diff.
- **Step 14:** the second round approves, 7/7, and PiPi brings confetti.

### EKO-377 Search ranking: two variants side by side (step 12)
- **Step 12:** variants a and b, in two worktrees on the same repo, report quality and speed. The boss recommends b, and the suggestions show as chips under the tabs.
  - **Say:** when I don't know which approach is best, I let two agents try both and compare real numbers instead of arguing about it.

## Office tab (step 11)
- **Step 11:** the mobile-app agent's paper pile overflows ("compact?"), then it compacts: the pile flies off and the battery refills.
  - **Say:** the pile is how full the agent's context window is. I can see who's about to lose the thread.
- The infra Codex agent finishes its Terraform plan and waves.

## Anywhere: archived orchestrators
- Right-click **+**, then **Restore…**: earlier tickets with a name filter. Restore brings one back with its board and its last conversation.

## A true story to close on (optional)
- The name filter in that Restore dialog was built this way last week:
  - I described it in one sentence to my boss agent.
  - A worker built it, including before and after screenshots.
  - QA reviewed it in two rounds.
  - The boss opened the PR with the images.
- About half an hour from asking to a PR ready for review. My part was the request and the review.
- **Say:** Herdquarters is open source, and many of its features were built this way, by agents in the office you just saw.
