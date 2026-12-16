# Herdquarters on Windows: investigation report

From herdquarters-improv-hq-windows, 2026-12-04 18:15 CET. Research only: no tracked files changed, nothing installed, no commits.

## TL;DR

- **The gate is open. herdr runs natively on Windows.** Windows has been generally available since herdr v0.8.2, and v0.9.5 ships `herdr-windows-x86_64.zip`. herdr uses ConPTY for panes and a named pipe instead of the Unix socket. (confidence: 10/10, read from the release pages)
- **So a real Windows app (option A) is possible, without WSL.** Herdquarters itself is the work: about 20 small Unix and macOS assumptions in the runtime, plus the whole macOS-only Dock-app packaging, which would be replaced rather than ported. My estimate is about **13–20 days** for an installable, self-updating Windows app. (confidence: 6/10)
- **Install and uninstall: electron-builder with an NSIS one-click per-user installer.** It gives Start menu and desktop shortcuts, an entry in Apps > Installed apps with Uninstall, and no admin prompt. Unsigned builds work, but SmartScreen warns, and Smart App Control can block them outright. (confidence: 8/10)
- **Updates: keep the git-checkout model for the app's code on Windows** (a "hybrid"): the installer installs only the Electron shell, which manages a checkout as the Dock app does. This keeps Ask/Automatic, reloads, restarts and rollback. Electron upgrades come from a new installer. A full release-based updater (electron-updater + GitHub Releases) is cleaner for non-developers, but it needs versioning and a release pipeline the project does not have today. (confidence: 6/10)
- **Upstream vs fork.** Small portability fixes are probably acceptable upstream after an issue: the pipe path, `path.delimiter`, and BSD-only `date` commands in the briefs, which also break on Linux. An installer, a Windows CI job, signing and releases add maintenance work for Erik, so they belong in a fork unless he opts in. (confidence: 5/10, a judgement about one person)
- **First experiment (about 1 hour, see §6):** run today's unmodified Herdquarters on the Windows 11 box against native herdr, with two environment variables pointing at herdr's pipe and herdr.exe. It tests the riskiest assumption: that the socket API and `herdr terminal session control` streaming behave on Windows as they do on macOS.

## Options

| | Option | Effort | What changes in the repo | Risk to macOS users | Maintainer burden | Fits upstream? |
|---|---|---|---|---|---|---|
| **A** | Native Windows app + native herdr.exe | **13–20 days** | Runtime portability fixes (~20 places, §2); `build` config for electron-builder; Windows shell/bootstrap; Windows CI job; brief commands made portable | Low if done behind `process.platform` checks and covered by existing macOS CI; medium for the brief edits, which every agent reads | High: a second OS in CI, a Windows box to test agents on, installer and signing support | Portability fixes yes; packaging and releases only if Erik wants them |
| **B** | Windows app + herdr inside WSL2 | 18–28 days | Everything in A, plus a stdio relay (`wsl.exe herdr remote-api-bridge`) and path translation between `C:\…` and `/mnt/c/…` everywhere herdr reports or receives a path | As A | Highest: two worlds of paths, shells and git | Unlikely; it is strictly worse than A now that herdr is native |
| **C** | Everything inside WSL2, shown with WSLg | 3–6 days | A Linux port: BSD `date` in the briefs, `$SHELL`/PATH discovery, minor fixes; no packaging | Low | Low–medium (Linux is "untested" today) | Yes, Linux fixes are generic |
| **D** | Not now | 0 | Nothing | None | None | — |

C gives the least "Windows app" experience. It needs no installer, but it gets no entry in Installed apps, and the app, the agents and the repos all live in Linux. D is no longer forced by upstream: herdr is not the blocker. The reasons to choose D now would be the maintainer's appetite and the user's time.

---

## 1. herdr on Windows: the gate

**Native Windows: yes.** (confidence: 10/10 for the assets and notes; 8/10 for the source details)

- **Release assets:**
  - v0.9.5 (latest, 2026-10-14) ships `herdr-linux-{aarch64,x86_64}`, `herdr-macos-{aarch64,x86_64}` and `herdr-windows-x86_64.zip`.
  - v0.8.2 through v0.9.4 all have the Windows zip; v0.8.0 and older do not.
  - There is no Windows ARM64 build; ARM64 machines run the x64 build under emulation.
  - https://github.com/herdrdev/herdr/releases/tag/v0.9.5
- **v0.8.2 release notes:** "Windows support is now generally available through stable releases" and "Windows clients can now use `herdr --remote`…" https://github.com/herdrdev/herdr/releases/tag/v0.8.2
- **Docs:** https://herdr.dev/docs/windows-beta/ says "Native Windows support is generally available. Herdr on Windows uses ConPTY". It lists these as **not supported on Windows**:
  - `herdr terminal attach`
  - live server handoff
  - Unix fd handoff
  - foreground process groups
  - code signing
- **PTYs:** a vendored `portable-pty` (`vendor/portable-pty/src/win/conpty.rs`); Unix-only code is behind `#[cfg(unix)]`.
- **API socket:** herdr's `src/ipc.rs`, using the `interprocess` crate.
  - On Unix it is a socket file.
  - On Windows the same path string becomes a named pipe `\\.\pipe\<socket path>` (`GenericNamespaced`), with a DACL limited to the same user.
  - Docs: "On Unix, that socket is a Unix domain socket. On Windows, it is a named pipe." https://herdr.dev/docs/socket-api/
  - The config dir on Windows is `%APPDATA%\herdr\`.
  - There is no TCP listener option. (confidence: 7/10)
- **Default shell:** `pwsh.exe`, falling back to `powershell.exe`. It can be changed with `[terminal] default_shell`, for example to Git Bash. https://herdr.dev/docs/configuration/
- **Worktrees:** `[worktrees] directory = "~/.herdr/worktrees"`, as on macOS.
- **Install on Windows:** `irm https://herdr.dev/install.ps1 | iex`, or `install.cmd` where PowerShell is blocked.

**How Herdquarters connects today:**

- **Socket API:** `herdr-client.js:10` defaults to `~/.config/herdr/herdr.sock`, overridable by `HERDR_SOCKET` (`herdr-client.js:13`), and uses `net.createConnection(path)` (`:21`, `:52`). The wire format is newline-delimited JSON.
  - On Windows, Node treats a `net` path as a named pipe, and it must start with `\\.\pipe\` or `\\?\pipe\`. https://nodejs.org/api/net.html#identifying-paths-for-ipc-connections
  - The fix is a few lines: `\\.\pipe\` + herdr's socket path on `win32`. (confidence: 7/10; the exact pipe name is inferred from the source, not seen. Step 3 of the experiment confirms it.)
  - Small mismatch: Herdquarters reads `HERDR_SOCKET`, but herdr itself exports `HERDR_SOCKET_PATH` (as seen in this pane's environment). Worth aligning in any port.
- **CLI:** the terminal panel spawns `herdr terminal session control <pane> --cols --rows` and speaks JSON over its stdio (`streams.js:45-47`, `stream-protocol.js`). herdr's own docs list `herdr terminal attach` as unsupported on Windows. Whether `session control` (a different command) works there is **the riskiest unknown in option A**. (confidence: 4/10 that it works unchanged)
- **Binary lookup:** `streams.js:11-19` looks in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`, then falls back to `herdr` on PATH. `HERDR_BIN` overrides it.

**WSL2 (only relevant for B and C):**

- **AF_UNIX:** interop between Windows and Linux sockets does not work under WSL2. microsoft/WSL#5961 is still open (https://github.com/microsoft/WSL/issues/5961). `\\wsl$` paths do not help for sockets. (confidence: 8/10)
- **Ready-made relay:** herdr already ships a stdio relay, the hidden command `herdr remote-api-bridge`. It is what `herdr --machine` runs over SSH, and it is present in 0.9.3. `wsl.exe -- herdr remote-api-bridge` would let a Windows app speak the socket API through the child's stdio. It is undocumented and internal, so it may change. (confidence: 7/10)
- **SSH route:** `herdr.exe --machine <wsl> …` can drive a WSL herdr, but only with sshd running in WSL, and there is a reported hang with Windows OpenSSH 9.5 (herdrdev/herdr#5487).
- **Paths would differ on each side:**
  - herdr in WSL reports `/home/u/.herdr/worktrees/...`.
  - The app's orchestrator folders are `C:\Users\…\AppData\Roaming\agent-office\...`, which is `/mnt/c/Users/...` from Linux.
  - Every `cwd` herdr gets (`orchestrators.js:461` `workspace.create`), every pane `cwd` comparison (`orchestrators.js:872`, `:1071`) and every path in a brief would need translating.
  - herdr has open WSL bugs around `/mnt/c` cwds and configs (#5925, #4781).
  - That is why B is the most expensive option.

## 2. The app's Unix and macOS assumptions, by file

Sizes are rough: **S** is under ½ day, **M** is ½–2 days, **L** is more. All of it was read in this worktree at 0b65ff6. (confidence: 8/10 for the inventory; 5/10 for the sizes)

### Runtime (needed for any Windows build)

| File | Assumption | Size |
|---|---|---|
| `herdr-client.js:10,13,21,52` | Unix socket path; needs the `\\.\pipe\` form on win32 | S |
| `autostart.js:28` | `lsof` to see if the socket is held. On Windows `lsof` is missing, so it counts as "held" and autostart quietly never starts herdr: safe, but dead | S |
| `autostart.js:43` | PATH split on `:` | S |
| `autostart.js:67,89` | `detached` spawn, then `kill(-pid, 'SIGTERM')` on a process group, which does not exist on Windows | S |
| `streams.js:11-19` | herdr candidates in Homebrew and `~/.local/bin`; needs `herdr.exe` locations | S |
| `editor.js:8` | `EXTRA_PATH` is `/opt/homebrew/bin`, `/usr/local/bin` | M |
| `editor.js:16` | `parseEditor` accepts only `/…` absolute paths, so `C:\…\Code.exe` is refused | M |
| `editor.js:22` | `:` PATH split | M |
| `editor.js:76` | Spawning `code`/`cursor`, which are `.cmd` shims on Windows. Since Node's CVE-2024-27980 fix, spawning `.cmd`/`.bat` without `shell: true` throws EINVAL, and the setting's safety argument relies on not using a shell. (confidence: 7/10) | M |
| `editor.js:59-65` | AppleScript raise; already gated to darwin | — |
| `pr.js:16,22` | `gh` works as `gh.exe`; the error text says `brew install gh` | S |
| `assistant-session.js:17` | Finds `claude` by splitting PATH on `:` plus Homebrew dirs. Windows needs `;` and `claude.exe` | S |
| `usage.js:179` | PATH joined with `:` plus Homebrew dirs | M |
| `usage.js:186-188` | SIGTERM/SIGKILL become TerminateProcess on Windows: acceptable | — |
| `usage.js:204,246` | Spawns `claude`/`codex`; an npm-installed `codex` is `codex.cmd` (the EINVAL issue again) | M |
| `context.js:17-29` | `findNode` looks for `node`, not `node.exe`, and checks X_OK | M |
| `context.js` (`tapCommand`) | Builds `ELECTRON_RUN_AS_NODE=1 '<electron>' …`, a POSIX env prefix with POSIX quoting, as Claude Code's status line command | M |
| `context-tap.js:81` | `pkill -P` to kill the tree | M |
| `context-tap.js:89` | Runs the user's own status line through `/bin/sh -c` | M |
| `context-tap.js:75` | Forwards SIGHUP | M |
| `orchestrators.js:127` | `shellQuote` is POSIX single-quoting, used for `{{agent_args}}` in the briefs (`:590-592`) | M |
| `orchestrators.js:872,1071` | Pane `cwd`/`foreground_cwd` compared to folders with `===`. On Windows, case and `/` vs `\` can differ, and herdr says foreground process groups are unsupported there, so `foreground_cwd` may be missing | M |
| `orchestrators.js` (`trustFolder`) | Trust entries keyed by path in Claude's config; how Claude Code keys Windows paths was not checked | M |
| `worktrees.js` | Parses `git worktree list --porcelain`; Git for Windows prints `C:/…` with forward slashes, which must be normalised before comparing | S |
| `shell/login-path.js` | `$SHELL -ilc` to import the login PATH. Not needed on Windows, where GUI apps get the user PATH from the registry; skip on win32 | S |
| `clipboard-peek.js:8,11` | Files copied in Finder arrive as `text/uri-list`; Explorer's CF_HDROP probably does not map to that. It degrades gracefully: the paste falls back to text. (confidence: 5/10) | S |
| `main.js:296,310` | `assets/icon.png` as the window icon is fine on Windows; the installer wants an `.ico`, which electron-builder can make from a 256 px PNG | S |
| `main.js:603,614` | Dock icon and quit-on-close are already platform-gated | — |
| `renderer/term-keys.js`, `terminal.js`, `tabs.js` | `metaKey`/Cmd shortcuts (copy, paste, tab moves), and #29's Option-character handling. On Windows, Ctrl+C must stay SIGINT in the terminal, so copy and paste need Ctrl+Shift+C/V or a selection rule | M |
| `renderer/style.css`, `office.css` and others | Font stacks start with `Menlo` and `-apple-system`; add `Consolas`, `Cascadia Mono` and `Segoe UI` | S |
| `package.json:15` | `node --test 'test/**/*.test.js'`: npm runs scripts with cmd.exe on Windows, where single quotes are literal, so `npm test` would find nothing. (confidence: 7/10) | S |

### Briefs that agents read and paste

| File | Problem | Size |
|---|---|---|
| `orchestrator-brief.md:205-224` | `date -ju -f …` and `date -r <secs>` are **BSD date only**. They fail in Git Bash and on Linux, where GNU `date -r` means "a file's mtime" | M |
| `qa-brief.md:80-86` | Same BSD `date` commands | M |
| `ops-brief.md:108-115` | Same BSD `date` commands | M |
| `slack-brief.md:36,114-117` | Same BSD `date` commands | M |
| All briefs (34 fenced blocks; `herdr` appears 32 times in the boss brief) | POSIX shell commands. On Windows, Claude Code runs them through Git Bash when Git for Windows is installed, and otherwise through its PowerShell tool, where they break. So the Windows requirement is **Git for Windows**, and paths filled into briefs (`{{inbox}}`, `{{folder}}`) will contain backslashes and usually a space-free but long `AppData\Roaming` path. Codex on Windows runs PowerShell by default | M (text changes are small; testing with real agents is the work) |

### macOS-only packaging (replaced, not ported)

| File | Why it does not port | Size |
|---|---|---|
| `scripts/make-app.js` | `ditto`, `/usr/libexec/PlistBuddy`, `codesign`; builds a `.app` | — |
| `scripts/install-app.js:48-49` | `~/Library/Application Support/Herdquarters`, `~/Applications/…app` | — |
| `scripts/brand.js` | Exits on non-darwin, so it is harmless | — |
| `scripts/make-icon.js` | `sips`, `iconutil`, `.icns` | — |
| `shell/rebuild.js:85` | `codesign` | — |
| `shell/loader.js:20` | `codesign` | — |
| `shell/bootstrap.js:12` | Derives the bundle from `process.execPath` + `../../..`, the `.app` layout | — |

All of these are replaced by electron-builder config plus a Windows branch in `shell/`. The sizes are in the options table.

**Tests:** 15 of 59 test files mention POSIX paths or tools (`/tmp`, `/Users`, `darwin`, `codesign`, `lsof`, `/bin/sh`, `zsh`), and CI runs on `macos-latest` only (`.github/workflows/ci.yml`). A `windows-latest` job means fixing those first. **M–L**

### Already cross-platform

- **Electron itself:** `app.getPath('appData')` gives `%APPDATA%\agent-office` (`main.js:25`), and the single-instance lock works there too.
- **xterm.js and the whole renderer office:** the art, scenes, settings and corkboard.
- **`data-folder.js`:** already folds case for win32 (`data-folder.js:18`).
- **`folder-picker.js`:** `createDirectory` is simply ignored off macOS.
- **The rest:** `notes.js`, the orchestrator store's file I/O, the NDJSON protocols, and most `path.join` use.
- **`shell/launch.js` and `updater.js`:** pure git + fs, so they port almost as they are (§4).

**Agent CLIs on Windows:**

- **Claude Code:** native on Windows 10 1809+, installed with `winget install Anthropic.ClaudeCode` or `irm https://claude.ai/install.ps1 | iex`. Git for Windows is optional; without it, the Bash tool becomes a PowerShell tool. https://code.claude.com/docs/en/setup (confidence: 9/10)
- **Codex CLI:** native with a Windows sandbox; WSL is suggested only for Linux tooling. https://learn.chatgpt.com/docs/codex/cli (confidence: 8/10)
- **Herdquarters requirement:** Git for Windows, so the briefs' shell commands work.

## 3. Install, shortcuts and uninstall

**Recommendation: electron-builder 26 with an NSIS one-click per-user installer.** (confidence: 8/10)

**What it gives:**

- With `oneClick: true` and `perMachine: false` (the defaults), it installs to `%LOCALAPPDATA%\Programs\Herdquarters` with no admin prompt.
- `createDesktopShortcut` and `createStartMenuShortcut` default to true.
- The uninstall entry goes under HKCU `…\CurrentVersion\Uninstall\<GUID>` with `DisplayName`, `UninstallString` and `DisplayIcon`, so it shows in Apps > Installed apps with **Uninstall**.
- `deleteAppDataOnUninstall` (one-click only, default false) would also remove the data folder. Leave it **off**, because `%APPDATA%\agent-office` holds orchestrators, notes and PiPi's memory.
- Sources: https://www.electron.build/docs/nsis and the v26 `multiUser.nsh` template; also checked with ctx7 (`/electron-userland/electron-builder`, v26.18.0).
- **Version trap:** electron.build now shows docs for **v27 (unreleased)**. npm `latest` is electron-builder 26.18.0 and electron-updater 6.8.11.

**Alternatives:**

- **MSIX/AppX:** v26 has only `appx`; `msix` arrives in v27. It must be signed, with the publisher matching the certificate, and electron-updater cannot update it. Not worth it for this project. (confidence: 8/10)
- **Electron Forge:**
  - Its Windows recommendation is still Squirrel.Windows. That installs to `%LOCALAPPDATA%\<App>`, creates shortcuts via `Update.exe --createShortcut`, needs `electron-squirrel-startup` handling, and has quirks (names with spaces, taskbar AppUserModelID).
  - Squirrel.Windows upstream has had no commit since January 2024.
  - WiX MSI needs WiX v3.
  - The MSIX maker is experimental.
  - Sources: https://www.electronforge.io/config/makers/squirrel.windows and https://www.electronforge.io/config/makers/msix (confidence: 8/10)
- **Hand-rolling it like `make-app.js`:** copy `electron.exe`, rename it, `rcedit` the icon, then write shortcuts and an HKCU uninstall key by hand. That rebuilds NSIS badly. No.

**Code signing and SmartScreen:**

- **What an unsigned app gets:**
  - "Windows protected your PC", then *More info* → *Run anyway*. Reputation starts over with every unsigned version.
  - **Smart App Control** on Windows 11 "will block execution of unsigned files unless the file has a positive reputation", for every executable, not just downloads. It is on only where it was left on after a clean install, but on those machines an unsigned Herdquarters **will not run at all**. (confidence: 8/10 for the block; 6/10 for how common it is)
  - **EV no longer bypasses SmartScreen.** Microsoft: paying extra for EV for that reason "is no longer justified". https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation (confidence: 9/10)
- **Realistic signing options and costs:**
  - **Azure Artifact Signing** (formerly Trusted Signing): **$9.99/month** Basic.
    - Organizations qualify in the EU and elsewhere; **individual developers must be in the US or Canada**. So neither Erik nor Fredrik qualifies personally from Sweden; a registered organization would.
    - electron-builder 26 supports it via `win.azureSignOptions` (beta).
    - https://azure.microsoft.com/en-us/products/artifact-signing and https://learn.microsoft.com/en-us/azure/artifact-signing/faq (confidence: 8/10)
  - **SignPath Foundation:** **free for OSS**, but needs CI-built releases from source, defined roles and MFA, and the certificate names *SignPath Foundation* as publisher. Only the maintainer can apply for the project. https://signpath.org/terms (confidence: 8/10)
  - **OV certificate:** since June 2023 the key must live in an HSM, a token or a cloud HSM. Price not verified (roughly USD 200–400/yr from memory; confidence: 4/10).
  - **Unsigned, with a README note:** fine for Fredrik's own test box and for a fork's early users; not acceptable as the upstream default for strangers.

## 4. Updates: does the git-checkout model port?

**What the Dock app does today** (read in `shell/bootstrap.js`, `shell/launch.js`, `shell/rebuild.js`, `shell/loader.js`, `updater.js`, `scripts/install-app.js`, `docs/GUIDE.md` "The Dock app and updates"):

- **Install:** `install-app` clones the public repo into `~/Library/Application Support/Herdquarters/app` and runs `npm ci --omit=dev`. It builds `~/Applications/Herdquarters.app` from Electron's own bundle (ditto, PlistBuddy, ad hoc codesign), with `shell/*.js` and a `shell.json` inside it.
- **Checking:** `updater.js` fetches `origin/<branch>` 30 s after launch and then hourly, and sorts the change (`classify`, `updater.js:14-19`) into one of:
  - `live`: renderer only; checked out and the window reloaded.
  - `restart`: main process files.
  - `bootstrap`: `shell/` changed.
  - `deps`: the lockfile changed.
  - `shell`: a new Electron major.
- **Modes:** *Ask* shows a bar; *Automatic* applies `live` updates when idle (`renderer/updates.js`); anything that needs a restart always asks.
- **Safety net:** `state.json` holds `lastGood`, `booting`, `pending` and `bad`.
  - A boot that never reaches `renderer-ready` within 30 s rolls back to `lastGood` (`bootstrap.js:85-93`, `launch.js:146-158`).
  - A live reload that does not come back is reverted (`updater.js:164-190`).
  - `loader.js` restores the previous `shell/` set after 6 failed launches.
  - A new Electron major triggers a self-rebuild (`rebuild.js:39-48`), which runs `make-app.js` again and swaps the bundle by rename (`make-app.js:61-63`).

**What ports to Windows** (confidence: 6/10; reasoned from the code, nothing run on Windows):

| Piece | Ports? | Why |
|---|---|---|
| `updater.js` (fetch, classify, Ask/Automatic, live reload, revert) | **Yes, nearly unchanged** | Only `git` via `execFile` and file I/O. Git for Windows' CRLF conversion does not matter for JS. |
| `shell/launch.js` (state.json, prepareLaunch, rollBack, markGood) | **Yes** | git + fs. Renames of `state.json` are atomic enough on NTFS. |
| `installModules` (moving `node_modules` aside, `npm ci`) | **Mostly** | Spawning `npm` on Windows is `npm.cmd`, so it needs `shell: true` or `npm-cli.js` via node (the CVE-2024-27980 EINVAL again). Renaming `node_modules` while the window has xterm loaded should work, since Chromium does not keep those files open, but Defender scanning causes intermittent EBUSY/EPERM on big renames, so it needs retries. (confidence: 5/10) |
| `syncShell` (swap `shell/*.js` in the installed app, re-sign) | **Yes, minus codesign** | Copying JS files into `resources\app` works: they are not locked after `require`. Drop the `codesign` call on win32. One catch: an installer in `%LOCALAPPDATA%\Programs` is user-writable, so this works; a per-machine install in Program Files would not. |
| `rebuild` (new Electron major: download Electron, run `make-app`, swap the bundle by rename) | **No** | A running `electron.exe` and its DLLs are locked, so the install folder cannot be renamed or replaced from inside the app. `make-app.js` is macOS-only anyway. On Windows, an Electron major should come as **a new installer**. |
| `install-app.js` + `make-app.js` | **No** | Replaced by the NSIS installer, which would install the shell (loader/bootstrap) and let first launch clone the checkout into `%LOCALAPPDATA%\Herdquarters\app`. |
| `login-path.js` | **Not needed** | Skip on win32. |

**What the git model requires on the machine:**

- `git`: Herdquarters users already need it, because herdr creates worktrees.
- `npm`/Node: only when `package-lock.json` changes; the packaged Electron could run `npm-cli.js` itself if Node is bundled. Note that today's macOS Dock app requires Node and npm too.
- So for this project's audience (developers running coding agents), the requirement is not a barrier. (confidence: 7/10)

**The release-based alternative** (electron-updater + GitHub Releases):

- **How it works:** NSIS builds publish `latest.yml` plus a `.blockmap` for differential downloads, and the app calls `checkForUpdatesAndNotify()` / `quitAndInstall()`.
  - It works **unsigned** on electron-updater 6: with no `publisherName`, signature verification is skipped (read in `NsisUpdater.verifySignature`).
  - v27 makes you opt out explicitly with `win.verifyUpdateCodeSignature: false`.
  - Sources: https://www.electron.build/docs/features/auto-update and https://www.electron.build/docs/features/github-actions (confidence: 8/10)
- **What it means for the repo:**
  - **Versioning:** `package.json` is `0.0.1`, and upstream has **no releases or tags** (`gh release list`: empty). Every shipped change would need a version bump and a tag.
  - **CI:** a release workflow on `windows-latest` running `electron-builder --publish always` with `GH_TOKEN`, ideally as draft releases promoted by hand. Cross-building NSIS from macOS via wine is possible but not recommended.
  - **Granularity:** updates become per release, not per commit. The Ask/Automatic UI and the live/restart classification would be rewritten around "download, then restart to install". Live reloads and rollback to a known-good commit would be lost, unless kept alongside.
  - **macOS does not have to move.** electron-updater and Squirrel.Mac both **require a signed macOS app** (https://www.electronjs.org/docs/latest/api/auto-updater), and the Dock app is ad-hoc signed. Moving macOS would mean an Apple Developer ID at $99/yr plus notarization. So the realistic outcome is **two update models**, one per OS: a permanent maintenance cost.
- **update.electronjs.org + Squirrel.Windows:** needs a public repo and GitHub Releases. It works unsigned on Windows, but it brings Forge and Squirrel's dormancy. No better.

**Judgement:**

- **Fork or personal use: the hybrid.** NSIS installs the shell; the git checkout updates the code; Electron majors come as a new installer. This reuses `updater.js`, `launch.js`, the update bar and the rollback logic, needs no versioning, and matches macOS behaviour, so one mental model and mostly one code path. (confidence: 6/10)
- **If Windows were to reach non-developers, or upstream wants releases anyway:** electron-updater with GitHub Releases is the standard and more robust route. It is a bigger change to the project's culture than to its code.

## 5. The options in more detail

### A) Native Windows, with native herdr.exe: recommended direction

**Steps:**

1. **Spike (1–2 days):** the experiment in §6, then patch the pipe path, `HERDR_BIN` lookup, PATH delimiters and the `.cmd` spawn in a fork branch. Run one orchestrator with one Claude worker.
2. **Runtime port (5–8 days):** everything in the §2 runtime table, plus portable time commands in the briefs. For example, `node -e` one-liners, or GNU/BSD-neutral text that tells the agent to use its own tool, which would also make Linux work. Test with real Claude and Codex agents on Windows.
3. **Packaging (2–3 days):**
   - electron-builder config: NSIS per-user, icon `.ico`, `appId`.
   - A `win32` path in `shell/bootstrap.js` (no `codesign`, no bundle rename; the install dir from `process.execPath`).
   - First-run clone into `%LOCALAPPDATA%\Herdquarters\app`.
4. **Updates (3–5 days, hybrid):**
   - Port `installModules` (npm.cmd, rename retries).
   - Replace `rebuild` on win32 with "a new Electron is needed: download the new installer" in the update bar.
5. **CI and tests (2–4 days):** a `windows-latest` job, after fixing the 15 test files with POSIX assumptions; an optional release job to build the installer.

**Total:** about 13–20 days, plus signing set-up if wanted.

**Repo changes:**

- New: `electron-builder` config (in `package.json` or `electron-builder.yml`); `assets/icon.ico` (or generated); a Windows CI job.
- About 20 small `process.platform === 'win32'` branches or `path.delimiter` swaps.
- Brief edits.

**Risk to macOS users:**

- Low for the runtime changes, if each one keeps the macOS branch byte-identical and macOS CI stays green.
- **Medium for the briefs:** every agent reads them, so a wording change can shift agent behaviour on macOS too.

**Burden:** a second OS in CI; someone with a Windows box to reproduce bugs; installer and SmartScreen questions in issues; signing if it is ever offered to strangers.

### B) Windows app + herdr in WSL2

Everything in A, plus:

- the relay (`wsl.exe -- herdr remote-api-bridge`, undocumented),
- spawning `herdr terminal session control` through `wsl.exe`,
- translating paths both ways,
- agents running in Linux while writing to Windows-side folders under `/mnt/c` (slow, and herdr has bugs there).

It only made sense if herdr had no Windows build, which is no longer true. **Not recommended.** (confidence: 8/10)

### C) Everything in WSL2 with WSLg

- **What it needs:** run `npm start` inside Ubuntu on WSL2, with herdr, agents and repos all in Linux. The app needs the Linux fixes anyway: BSD `date` in the briefs (GNU `date -r` reads a file's mtime), `$SHELL` PATH import (works), `lsof` (exists).
- **What you get:** a `.desktop` file in WSL gets a Start menu entry through WSLg.
- **What you do not get:** an Installed apps entry, a desktop-native window feel (WSLg windows are RDP-backed), or Windows-side editors opening the folder (VS Code's WSL remote does work).
- **Cost:** 3–6 days, and it improves Linux for everyone, which is easy to justify upstream.
- **Good as a stopgap**, not the "full Windows application experience" asked for. (confidence: 6/10)

### D) Not now

Upstream no longer blocks this: herdr is ready. What would have to change first is on the Herdquarters side:

- Erik agreeing that Windows is in scope.
- Someone owning Windows CI and testing.
- Optionally, a decision on releases and versioning.

Without that, A lives in a fork, and the fork's cost is rebasing about 20 small platform branches and the brief edits onto a fast-moving `main`: about a dozen PRs were merged in November alone.

### Upstream vs fork

- **CONTRIBUTING.md:** "For anything bigger than a small fix, open an issue first." It also lists macOS as a requirement to develop (`CONTRIBUTING.md:13`).
- **README:** "macOS (Linux and Windows are untested)" (`README.md:114`).
- **CI:** comments that "The app targets macOS" (`.github/workflows/ci.yml`).
- **Upstream search:** no issue or PR mentions Windows or Linux (`gh search issues`: empty).
- **Likely acceptable upstream as small, separate PRs after an issue:**
  - the pipe path,
  - `path.delimiter` and `.exe` lookups,
  - portable time commands in the briefs (which help Linux too),
  - `HERDR_SOCKET_PATH`,
  - the `npm test` quoting.

  Each is a no-op on macOS.
- **Likely fork-only unless Erik opts in:**
  - electron-builder,
  - Windows CI,
  - the Windows bootstrap,
  - signing,
  - releases.

  These are an ongoing commitment, and the brief notes he has pushed back on user-specific additions before. (confidence: 5/10)

## 6. Recommendation and first experiment

**Recommendation:**

1. Run the experiment below.
2. If streaming and the socket API work, open an upstream issue ("Windows support: herdr is native since 0.8.2; would you take portability fixes?") and do option A in a fork branch. Upstream the no-op portability fixes one by one, and keep packaging and the hybrid updater in the fork until Erik decides.
3. If `terminal session control` does not work on Windows, the terminal panel is blocked. Report it to herdr, and fall back to C (WSL2 + WSLg) for now.

(confidence: 6/10; would be 8 after the experiment)

**First experiment** (on the Windows 11 box, about 1 hour, nothing changes in the repo):

1. **Install the tools** (PowerShell, no admin):

   ```powershell
   winget install Git.Git OpenJS.NodeJS.LTS Anthropic.ClaudeCode GitHub.cli
   irm https://herdr.dev/install.ps1 | iex
   ```

   Open a new terminal, then run `herdr --version` (expect 0.9.5) and `claude --version`, and sign in to Claude.
2. **Start herdr and an agent:** run `herdr` in Windows Terminal, open a workspace on any git repo, and start Claude in a pane. Check that herdr shows the agent's state (working or idle).
3. **Find the pipe:**

   ```powershell
   herdr status server
   [System.IO.Directory]::GetFiles('\\.\pipe\') | Select-String herdr
   ```

   Note the full pipe name. Expect `\\.\pipe\C:\Users\<you>\AppData\Roaming\herdr\herdr.sock` or similar.
4. **Socket API from Node** (tests `herdr-client.js`'s wire format):

   ```powershell
   node -e "const s=require('net').connect(process.argv[1]);s.on('connect',()=>s.write(JSON.stringify({id:'1',method:'session.snapshot',params:{}})+'\n'));s.on('data',d=>{console.log(String(d).slice(0,400));s.destroy()});s.on('error',e=>console.error(e.message))" '<pipe name from step 3>'
   ```

   Pass if JSON with `workspaces` and `panes` comes back.
5. **Terminal streaming** (the riskiest assumption): take a pane id from step 4's output, for example `w1:p1`, and run:

   ```powershell
   herdr terminal session control <pane id> --cols 100 --rows 30
   ```

   Pass if lines like `{"type":"terminal.frame","bytes":"..."}` stream out. Then type this line and press Enter; `bHMNCg==` is `ls\r\n`, and the pane should run it:

   ```text
   {"type":"terminal.input","bytes":"bHMNCg=="}
   ```

   Ctrl+C ends it.
6. **The real app, unmodified:**

   ```powershell
   git clone https://github.com/erikedling/herdquarters.git
   cd herdquarters
   npm install
   $env:HERDR_SOCKET = '<pipe name>'
   $env:HERDR_BIN = (Get-Command herdr).Source
   npx electron .
   ```

   Use `npx electron .` rather than `npm start`, because `brand.js` is a no-op off macOS anyway. Pass if desks appear for the panes and clicking a desk opens its terminal with live output and typing.

   Expect these to fail for now, as listed in §2: *Open in editor*, plan usage, autostart, context piles, and Cmd shortcuts.
7. **Optional:** create an orchestrator with Claude and give it a one-line task. Watch whether the boss can run the brief's `herdr` commands, which need Git Bash from step 1, and where it stumbles: likely the BSD `date` lines.

Write down which steps pass. Steps 4–6 decide between A and C.

---

_Effort figures assume one developer who knows this codebase, with the Windows box at hand. They are estimates from reading the code, not from a prototype._
