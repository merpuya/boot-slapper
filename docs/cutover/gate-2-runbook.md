# Gate 2 — cutover from bootstrap.sh (spec §6)

**Condition:** `bs onboard` green on the new Mac and on the gate-2 Windows box; `bs doctor` green on both; memory-sync
round-trip verified from each. Until then nothing below is applied.

## The gate-2 boxes

| Leg | Box | Status |
|---|---|---|
| macOS | `mac-studio` (Mac Studio, arm64, personal) | `bs onboard` and whole-box `bs doctor` green (67 ok, 0 errors, 3 warns, 2026-09-24; evidence `docs/evidence/mac-studio-2026-09-24.json`). **The leg is not closed:** the memory round-trip is half evidenced. The pull direction AV01 → mac-studio is evidenced by organic auto-sync history ([`gate-2-evidence-macos-roundtrip.md`](gate-2-evidence-macos-roundtrip.md), a draft); the reverse direction (mac-studio → `JCB-AL-AV01`) is not observable from the repo and still needs one check on `JCB-AL-AV01`. |
| Windows | **`surface-laptop-5`** (Surface Laptop 5, x64; unmanaged status to be proven in the template's section 1), device label `pa-surface-laptop-5` (`claude-memory-sync/devices/pa-surface-laptop-5.json`, maps `dotfiles`) | **Not started.** Replaces `yogaNovo`, which is retired (decision 2026-12-06). |

`yogaNovo` is retired. Its 2026-09-18 per-artifact greens and its 3P-mode run stay on record in
`docs/spikes/2026-09-18-s4-desktop-rejects-the-v2-config-entry.md`, but they are not gate-2 evidence, and no whole-box run was ever
recorded there.

**Why not the Cornell Windows box.** S3 (`docs/spikes/2026-09-17-s3-windows-managed-policy-owns-desktop.md`, JCB-L-T000692) found
`HKLM\SOFTWARE\Policies\Claude` setting 16 keys there, including `inferenceProvider`, `inferenceCredentialHelper` and `managedMcpServers`.
`desktop-inference` and `desktop-mcp` are policy-owned, so "green" was unreachable on a managed box by construction. (Since the `policy-owned`
outcome those two artifacts report `policy-owned` — skipped, doctor `info`, dependents still run — instead of `blocked`/red, so a managed box can
read green for what applies to it. It is still not a valid gate-2 box: nothing about the desktop write path is proven there.) The Cornell box is
still worth onboarding for what works there (`desktop-skills`, the Code-surface artifacts), but it does not gate the cutover.

**Why surface-laptop-5 is the Windows box.** It is x64. The yogaNovo run was arm64 (Snapdragon X Elite), and an arm64-only result
did not transfer to the x64 Cornell fleet, so x64 closes that gap directly. Nothing about it is verified yet; the first sitting
records it (see the template's section 0 and 4). If its results diverge from macOS in a way that looks architectural, record it and
stop; do not silently widen the gate.

## Prerequisites (owner steps, before the sitting)

1. **MeCP device token for `surface-laptop-5`.** Nothing is minted yet. Do not satisfy this by copying whatever is in
   `~/.config/mecp/api_key`: `mint-device-token.ts` installs both credential kinds to that path, so only JWT shape tells them apart,
   and a master key can sit there unnoticed (this is how yogaNovo's master key went unnoticed from 2026-08-06 to 2026-09-18).
   On an admin box that has the master `API_KEY` in env, mint a write-scoped device token for this box's device label, install it
   over the file, then `bs secrets set mecp-device-token`. Confirm the file is JWT-shaped (a three-segment `eyJ…` token) before
   onboarding. The `--device` value must be the label the box reports (`env.label`), not a guess.
2. Claude Desktop must be 2.2553.0.0 or newer (its build is read in section 0 of the template). Below that the config shape is not accepted
   (S4 spike); `bs doctor` warns on win32 below that build since PR #5.
3. Policy precondition (checked in the template, section 1): `HKLM\SOFTWARE\Policies\Claude` must be **absent entirely**. This is a
   precondition, not a diagnostic. If it is set, the box is not the unmanaged box this gate needs: stop and re-pick, because no amount of
   onboarding will turn `desktop-inference` and `desktop-mcp` green there. (On any *other* Windows box, app-behaviour keys such as
   `disableAutoUpdates` are harmless; anything else means IT owns the configuration and those two artifacts report `policy-owned` by design.)

## On each new box

1. Fresh-box shim: macOS `curl -fsSL https://raw.githubusercontent.com/merpuya/boot-slapper/main/install.sh | bash`, Windows
   `irm https://raw.githubusercontent.com/merpuya/boot-slapper/main/install.ps1 | iex`. Read the plan screen before confirming.
2. Secrets when prompted: `cornell-ai-gateway`, `mecp-device-token` (minted on an admin box, see prerequisite 1), `mecp-api-key`,
   `mct-sync-token` (`mct devices add <slug>` on an admin box). Never paste them anywhere else.
3. Claude Desktop: install the `.dmg` (macOS) / `.msix` (Windows; not the `.exe`, which has no Cowork) but **do not launch it** until `bs onboard` has run —
   the apply steps refuse to touch the config library or Cowork's plugin directory while Desktop is running. After onboard: relaunch
   Desktop, choose the third-party option, open Cowork once (creates `ant-did` and the skills plugin), **quit Claude Desktop**, then run
   `bs onboard` again. `bs onboard` is idempotent — run it again after the first Desktop relaunch; the MCP servers and skills land on the
   second pass. Help → Troubleshooting → Copy Managed Configuration Report must show the keys read from the *user store* and the
   credential validated.
4. Evidence: `bs doctor --json > docs/evidence/<box>-<date>.json` in this repo (`<box>` is the short box name, as in `mac-studio-2026-09-24.json` and
   `surface-laptop-5-<date>.json`; it need not equal the device label in `env.label`) (redact nothing — doctor prints no values — but do read it).
5. Memory round-trip: create a memory file in a mapped project on box A, `sync-memory --device <A> push`, on box B
   `sync-memory --device <B> pull`, confirm the file; then the reverse direction. No `.conflict-<device>` sidecars may appear.

## Adopt route — the box already has an applied gateway entry

Use this only if Desktop was configured by hand before `bs` ran (step 3 above assumes an empty library). `desktop-inference` **adopts** the
applied entry (it already points at the gateway with a credential), reports `present`, and never writes a `boot-slapper` entry — so
`desktop-mcp` has nowhere to put the managed servers and is `blocked` with an in-app instruction. Foreign entries are never edited by `bs`;
the owner adds the servers, then `bs` does the rest. Rehearsed on JCB-AL-ACA34 (a Mac), 2026-09-16 (Desktop 2.110.0; applied entry `Cornell`,
v1 flat, authored in the app months earlier).

1. `bs plan` — confirm `desktop-inference: present (adopted …)` and `desktop-mcp: blocked — the applied configuration '<name>' is not
   boot-slapper's …`. If you would rather have `bs` own the entry, rename it `boot-slapper` in `_meta.json` and skip to step 3 above.
2. **Quit Claude Desktop.** Back up the applied entry (`~/Library/Application Support/Claude-3p/configLibrary/<appliedId>.json`; Windows
   `%LOCALAPPDATA%\Claude-3p\configLibrary\`) somewhere mode-600 — it holds the static gateway key if the entry was made in the app.
3. Add the managed servers to that entry. The array is the one the app's Connectors pane edits: top-level `managedMcpServers` in a
   v1 flat document (no `$schemaVersion`), `mcp.managedServers` in v2. Take the items verbatim from `bs plan`'s blocked reason or from
   `wantedServers()` — `openbrain` with `oauth: true`, `mecp` with `headersHelper` pointing at `~/.config/boot-slapper/desktop-mcp-mecp-headers.sh`,
   and, since 2026-09-24, `cornell_secure_tools` with `headersHelper` pointing at `~/.config/boot-slapper/desktop-mcp-cornell_secure_tools-headers.sh`
   (the helper does not exist yet; step 4 writes it). Alternatively add them in the app: Developer → Configure Third-Party Inference… → Connectors → Apply Changes
   (that path relaunches Desktop and re-serializes the entry, see below).
4. `bs onboard --only desktop-mcp,desktop-skills` (Desktop still quit). desktop-mcp detects the servers in the applied entry and writes
   only the headers helper; desktop-skills copies the skills into Cowork's plugin and adds the manifest rows.
5. Relaunch Desktop. If it is signed in to claude.ai, sign out and choose the third-party option on the sign-in screen — the library
   applies only in third-party mode, and `bs doctor` **cannot tell which mode the app is in**; a green `desktop-mcp` means the library is
   right, not that Desktop is using it. Connectors → openbrain → Connect (browser OAuth; `open-brain-auth` turns green on the next doctor).
6. Evidence: `~/Library/Logs/Claude-3p/main.log` (Windows `%LOCALAPPDATA%\Claude-3p\Logs\main.log`) must show `[custom3p-mcp-headers] helper ok`,
   `connected { name: 'mecp', … auth: 'headers-helper' }` and `connected { name: 'openbrain', … auth: 'oauth-cached' }` with no
   validation errors; then `bs doctor` and the step-4 evidence file as usual.

**Re-serialization.** Applying a configuration from inside Desktop (Apply Changes, or choosing a configuration) rewrites the applied
entry from the window's full form model — it adds default keys (`autoModeEnabled`, `chatTabEnabled`, `claudeAiImport`,
`inferenceCredentialKind`, `isDesktopExtensionEnabled`), normalizes `oauth: true` to `{ "mode": "dcr" }`, and drops keys the app does not
own — and relaunches. A plain quit-and-relaunch and the OAuth token save leave the file byte-identical (hash-checked 2026-09-16). `desktop-mcp` compares servers by presence of `oauth`, so
this is not drift; the *Export → JSON config* comparison must expect the normalized form, not byte equality. Whether a `bs`-written v2
entry survives an in-app apply intact is unverified on Windows until the first fresh-entry box has one applied.

## Status — 2026-12-06

| Leg | `bs onboard` | `bs doctor` (whole box) | evidence file (step 4) | memory round-trip (step 5) |
|---|---|---|---|---|
| macOS `mac-studio` | all three desktop artifacts `present` (fresh-entry route, 2026-09-24, after the owner's first in-app apply: entry re-serialized, two owned keys dropped, see CLAUDE.md); every other artifact present; all four secrets in place | all checks passed 2026-09-24 13:50 EDT: 67 ok, 0 errors, 3 warns (a `/private/var` temp memory dir, the live-session `mct` transcript, the Code-side Open Brain grant pending a `claude-gw` session) | `docs/evidence/mac-studio-2026-09-24.json` | push half done (this box created and pushed the `boot-slapper` memory project, claude-memory-sync `1649001`); pull direction AV01 → mac-studio evidenced by organic auto-sync history ([`gate-2-evidence-macos-roundtrip.md`](gate-2-evidence-macos-roundtrip.md), a draft); mac-studio → AV01 not observable from the repo and **still open**: it needs one check on `JCB-AL-AV01` |
| Windows `surface-laptop-5` | not run | not run | none yet (will be `docs/evidence/surface-laptop-5-<date>.json`) | not run |

Nothing has been recorded on `surface-laptop-5` yet. Its sitting order is: prerequisite 1 (MeCP token), then the template in
[`docs/evidence/TEMPLATE-gate-2-surface-laptop-5.md`](../evidence/TEMPLATE-gate-2-surface-laptop-5.md) in this order: preconditions,
`bs onboard` (step 3 above, on a fresh entry), whole-box doctor + JSON capture, the architecture and helper-log checks, then the memory
round-trip against `dotfiles` (the only project the surface-laptop-5 device config maps; `devices/mac-studio.kearnsapuya.net.json` does **not** list
`dotfiles`, so the mac-studio side relies on auto-mapping at run time: confirm with `sync-memory list` first, and if it is not mapped there, map it with
`sync-memory map … --apply` and a `~/projects/dotfiles` checkout). Copy the template to
`docs/cutover/gate-2-evidence-surface-laptop-5.md` and fill it during the sitting. The Windows hook probes
(`node-cli-windows-field-observations` on dotclaude) run on the same sitting, before Desktop is closed for onboarding.

## Repo changes (one commit each, with a handoff note)

| Repo | Change | Source |
|---|---|---|
| dotclaude | replace `dotclaude/bootstrap.sh` with the shim | `docs/cutover/staged/bootstrap.sh` |
| dotclaude | replace `docs/gateway-sessions.md` | `docs/cutover/staged/gateway-sessions.md` |
| dotfiles | `dotfiles/install.sh` step 3 → shim | `docs/cutover/staged/dotfiles-install-step3.sh` |
| dotfiles | `dotfiles/install.ps1` step 3 → shim | `docs/cutover/staged/dotfiles-install-step3.ps1` |
| dotfiles | delete `dotfiles/zsh/claude-gw.zsh` and its `source` line in `.zshrc` (the generated wrapper's marker line stays) | — |

`dotclaude-self-update.sh`, `apply-settings-template.sh`, `apply-canonical-hooks.sh` are untouched (spec §8). A regression reverts one commit.

## After the commits

- `bs doctor` on every box: the `legacy-wrapper` warning from `gateway-launch` disappears once `.zshrc` no longer sources the old wrapper.
- `tests/parity/doctor-parity.test.ts` keeps working: the shim's `--doctor` prints the same lines through `bs doctor --headless`.
- MeCP: flip the gate-2 work item to COMPLETED only after both legs have evidence files and the round-trips (both directions, including mac-studio → `JCB-AL-AV01`) are recorded, with the evidence file SHAs; write the handoff note.
