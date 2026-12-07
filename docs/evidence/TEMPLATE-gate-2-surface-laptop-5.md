# surface-laptop-5 gate-2 evidence - TEMPLATE

Work item: boot-slapper `phase-3-desktop-cutover`, remaining step 2 (the Windows leg of gate 2: a whole-box doctor result, an evidence file,
and its memory round-trip). Source of the checklist: `docs/cutover/gate-2-runbook.md` (condition block, prerequisites, "On each new box"
steps 3-5, the status table).

How to use: copy this file to the boot-slapper checkout as `docs/cutover/gate-2-evidence-surface-laptop-5.md`, fill every `____` during the
sitting, and commit it together with `docs/evidence/surface-laptop-5-<date>.json` (the raw doctor output, runbook step 4; the file name uses the short box name, as `mac-studio-2026-09-24.json` does, not the device label). One commit each.
Do the Windows hook probes (dotclaude `node-cli-windows-field-observations`) first, in the same sitting, before Desktop is closed for
onboarding.

Command shell: Git Bash on the box. Lines marked `(PowerShell)` are called through `powershell -NoProfile -Command`. Every command here is
UNVERIFIED until it is run on the box; the box has not been touched yet.

---

## 0. Box and build

| Field | Value |
|---|---|
| Date / operator | ____ / ____ |
| Box | Surface Laptop 5, x64 (owner's stated architecture). Unmanaged status to be proven in section 1 |
| Device config | `claude-memory-sync/devices/pa-surface-laptop-5.json` (label `pa-surface-laptop-5`, platform `mingw64_nt-10.0-26300`, maps `dotfiles`) |
| Device label (`env.label` in the doctor JSON) | ____ (must match the device config; if it differs, stop and reconcile the config first) |
| boot-slapper checkout | `git -C <checkout> rev-parse --short HEAD` = ____; tree clean? ____ |
| Claude Desktop | version ____ (must be 2.2553.0.0 or newer); package name ____ |
| Claude Code | `claude --version` = ____ |
| Node | `node --version` = ____ |

## 1. Preconditions (runbook prerequisites and step 3)

- [ ] MeCP device token minted for this box and installed (runbook prerequisite 1). `~/.config/mecp/api_key` holds a three-segment JWT (`eyJ…`), not a 39-character master key. Shape check result: ____
- [ ] `HKLM\SOFTWARE\Policies\Claude` is ABSENT (a precondition, not a diagnostic). If it exists at all, the box is not the unmanaged box this gate needs: stop and re-pick. `powershell -NoProfile -Command "Test-Path 'HKLM:\SOFTWARE\Policies\Claude'"` -> ____ (want False; UNVERIFIED). If True, list what is there for the record before re-picking: `powershell -NoProfile -Command "Get-Item 'HKLM:\SOFTWARE\Policies\Claude' | Select-Object -ExpandProperty Property"` -> ____
- [ ] Claude Desktop installed from the `.msix` (not the `.exe`), not launched before onboard. Signed in to third-party mode, Cowork opened once, then Desktop QUIT before onboard. Result: ____
- [ ] The four secrets present (`bs secrets check`): `cornell-ai-gateway`, `mecp-device-token`, `mecp-api-key`, `mct-sync-token`. Result: ____

## 2. `bs onboard` (idempotent: run twice, Desktop quit, relaunch between)

- [ ] `bs plan` before: ____
- [ ] `bs onboard` second pass output tail: ____
- [ ] artifacts `desktop-inference`, `desktop-mcp`, `desktop-skills` each `present`: ____ / ____ / ____
- [ ] If Desktop was configured by hand first, the adopt route in the runbook applies instead; record which route: ____

## 3. Whole-box doctor (runbook step 4)

```
bs doctor --json > docs/evidence/surface-laptop-5-<YYYY-MM-DD>.json
```
The file name uses the short box name (`surface-laptop-5`); the device label is the `env.label` value inside the file, which must read `pa-surface-laptop-5` (section 0). Summarise it:

```
node -e "const d=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));const c={};const bad=[];for(const [sec,arr] of Object.entries(d.checks))for(const k of arr){c[k.status]=(c[k.status]||0)+1;if(k.status!=='ok')bad.push(sec+'/'+k.id+' ['+k.status+'] '+k.message)};console.log(d.env.label,'status='+d.status,JSON.stringify(c));bad.forEach(x=>console.log('  '+x))" docs/evidence/surface-laptop-5-<date>.json
```
Read the file before committing (the runbook: "doctor prints no values - but do read it"). Secret-shape check, expected `0`:
```
grep -Eic 'eyJ[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9]{10,}|Bearer [A-Za-z0-9]' docs/evidence/surface-laptop-5-<date>.json
```

| Result | Value |
|---|---|
| Overall `status` | ____ |
| Counts (ok / warn / error) | ____ / ____ / ____ |
| Sections present (macOS evidence had 12: prereqs, hosted-connectors, claude-config, secrets, project-memory, plugins, gateway-launch, mct, desktop-inference, desktop-mcp, desktop-skills, open-brain-auth) | ____ |
| Every non-ok line, with a one-line explanation | ____ |
| `hooks-match` (claude-config) | ____ |
| `desktop-store` (prereqs): live? which candidate store | ____ (expected `%LOCALAPPDATA%\Claude-3p`, live once 3P has run) |

Acceptance: zero errors; every warn explained. The macOS leg carried 3 warns (an unsynced `/private/var` temp memory dir, `mct doctor`
problems, no Code-side Open Brain grant); this box must explain each warn it carries in the same way.

## 4. Architecture and helper evidence

- [ ] Desktop package architecture. `powershell -NoProfile -Command "Get-AppxPackage -Name Claude | Select-Object Name,Version,Architecture,PackageFamilyName | Format-List"` -> Architecture ____ (expected X64; if it reads Arm64 the box is not the x64 box the owner chose: record it and stop before the round-trip)
- [ ] The `.ps1` helpers run. Count in `$LOCALAPPDATA/Claude-3p/Logs/main.log`, **restricted to lines at or after the launch you are judging** (`T0` = the timestamp of the `bs onboard` / relaunch from section 2, in the log's own `YYYY-MM-DD HH:MM:SS` form; the file is cumulative, so an unfiltered count is never a fair test):
```
L="$LOCALAPPDATA/Claude-3p/Logs/main.log"; T0='YYYY-MM-DD HH:MM:SS'; for p in '\[custom-3p\] running helper' '\[custom3p-mcp-headers\] helper ok' "connected \{ name: 'mecp'.*auth: 'headers-helper'" "connected \{ name: 'openbrain'.*auth: 'oauth-cached'" 'Ignoring local configuration value' 'credential helper failed'; do printf '%-62s %s\n' "$p" "$(awk -v t="$T0" 'substr($0,1,19) >= t' "$L" | grep -c -E "$p")"; done
```
  Want: helper ok >= 1, mecp via `headers-helper` >= 1, openbrain via `oauth-cached` >= 1 (after Connect), and `Ignoring local configuration value` and `credential helper failed` both 0 since `T0`. If `credential helper failed` is not 0, paste the matching lines with the next `helper ok` line after each; a failure retried to `helper ok` within the same minute is a recovered transient (record it with its `reason=`), not a fail. Result: ____
- [ ] Help -> Troubleshooting -> Copy Managed Configuration Report shows the keys read from the user store and the credential validated. Pasted: ____

## 5. Memory round-trip (runbook step 5), both directions

The device config maps only `dotfiles`. `devices/mac-studio.kearnsapuya.net.json` does not list `dotfiles` (it maps boot-slapper, dotclaude, maude-stacks and mecp), so on mac-studio it is auto-mapped at run time at best: run `sync-memory --device mac-studio.kearnsapuya.net list` first and record whether `dotfiles` is mapped there. If it is not, map it (`sync-memory map … --apply`, with a `~/projects/dotfiles` checkout) before the probe. Project used: `dotfiles`; mapped on mac-studio by: ____.

Probe mechanism: create the probe file in the mapped memory dir, `sync-memory --device pa-surface-laptop-5 push`,
`node ~/.claude/scripts/memory-auto-sync.mjs end`, then `node ~/.claude/scripts/memory-auto-sync.mjs start` on the other box. Probe files:
`sync-probe-surface-to-mac-studio.md` (token `PROBE-SURFACE-TO-MSTUDIO-<date>`) and `sync-probe-mac-studio-to-surface.md`
(token `PROBE-MSTUDIO-TO-SURFACE-<date>`).

| Direction | Created on (box, path, time) | Published (origin commit sha) | Seen on the other box (path, mtime, sha256 equal?) | Sidecars (`find <dir> -name '*.conflict-*' \| wc -l`) |
|---|---|---|---|---|
| surface-laptop-5 -> mac-studio | ____ | ____ | ____ | ____ (want 0) |
| mac-studio -> surface-laptop-5 | ____ | ____ | ____ | ____ (want 0) |

Windows dotfiles memory dir: `C:/Users/merpu/.claude/projects/C--Users-merpu-projects-dotfiles/memory` (from the device config). mac-studio
dotfiles dir: `/Users/alex/.claude/projects/-Users-alex-projects-dotfiles/memory`.

Cleanup: remove both probe files from the repo and both local dirs with `git rm` in the memory repo, a local `rm`, then
`memory-auto-sync.mjs end`, then confirm the other box's next start drops them. Cleaned: ____

## 6. Hook probes (paired item)

Result of the Windows hook-probe checklist recorded on `node-cli-windows-field-observations` (dotclaude): ____ / ____ pass. Failures filed
as their own work items: ____

## 7. Verdict

| Gate-2 condition (runbook) | Met? | Evidence |
|---|---|---|
| `bs onboard` green on surface-laptop-5 | ____ | section 2 |
| `bs doctor` green on surface-laptop-5 (zero errors, warns explained) | ____ | `docs/evidence/surface-laptop-5-<date>.json`, sha ____ |
| Memory round-trip verified from surface-laptop-5 (both directions, no sidecars) | ____ | section 5 |

- Windows leg of gate 2 closed: ____. Still open on the work item after this sitting: the `JCB-AL-AV01` reverse check (mac-studio -> AV01), the Code-side Open Brain grant on mac-studio. Gate 3 (`gate-3-deprecate-install-sh`) stays blocked until the whole gate-2 item flips.
- Follow-ups found during the sitting (each its own work item): ____
- Commit(s): evidence JSON ____, this file ____ (one commit each; push a branch and open a PR; merges are the owner's).
