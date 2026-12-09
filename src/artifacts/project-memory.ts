import path from "node:path";
import type { Artifact, Bundle, Check, Ctx, State, Step } from "../engine/artifact.ts";
import { pj, type Os } from "../engine/env.ts";
import type { Io } from "../engine/io.ts";
import { walkFiles } from "../engine/walk.ts";
import { cloneUrl } from "./claude-config.ts";

const ID = "project-memory";
const step = (s: string, title: string): Step => ({ id: `${ID}.${s}`, title });
interface Opts { sshUrl: string; httpsUrl: string; dir?: string }

/** The wired node ports; tracked files of the dotclaude checkout (install.sh §2). Never copied here. */
export const HOOK_SCRIPTS = ["memory-auto-sync.mjs", "load-mecp-context.mjs"] as const;
export interface DeviceConfig { device_label: string; platform: string; mappings: Record<string, string>; [k: string]: unknown }

/** The coverage check names at most this many unmapped memory dirs in its message; the full list rides in `details`. */
const COVERAGE_MESSAGE_CAP = 5;
/** detect → plan channel: State.details prefixes. */
export const D = { clone: "claude-memory-sync repo absent", config: "no device config for", unmapped: "unmapped memory dir(s):" } as const;

/** Device files are committed and shared across machines; the fleet writes C:/Users/… on Windows. */
export const fwd = (p: string) => p.replace(/\\/g, "/");
/** Git Bash script argument: /c/Users/… ; posix paths pass through. */
export const bashPath = (p: string) => fwd(p).replace(/^([A-Za-z]):\//, (_m, d: string) => `/${d.toLowerCase()}/`);
const norm = (p: string, os: string) => { const s = fwd(p).replace(/\/+$/, ""); return os === "win32" ? s.toLowerCase() : s; };
const tail = (s: string) => s.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(" | ");

/** Git Bash on win32: a stock Git-for-Windows install has only Git\cmd on PATH, where `bash` resolves to WSL or nothing.
 *  `git --exec-path` → <root>/mingw64/libexec/git-core; sync-memory needs <root>\bin\bash.exe. Falls back to `bash`. */
export async function bashCmd(io: Io, os: Os): Promise<string> {
  if (os !== "win32") return "bash";
  const r = await io.exec("git", ["--exec-path"], { timeout: 10_000 });
  if (r.code !== 0) return "bash";
  let dir = r.stdout.trim();
  while (dir) {
    const cand = pj(os, dir, "bin", "bash.exe");
    if (await io.exists(cand)) return cand;
    const up = path.win32.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return "bash";
}

/** Longest known logical name that is a substring of the encoded dir (install.sh took the first sorted match; longest avoids `mecp` shadowing `mecp-handoffs`). */
export function guessLogical(encoded: string, known: string[]): string | null {
  let best: string | null = null;
  for (const k of known) if (k && encoded.includes(k) && (best === null || k.length > best.length)) best = k;
  return best;
}

/** claude-memory-sync automap's skip classes (lib/automap.py classify/deny_reason): a memory dir it will never map, so it is not "unsynced". */
export type SkipCode = "denied" | "outside" | "gone" | "empty";
const DENY_SUBSTRINGS = ["archive", "paperclip", "worktree", "node-modules"];
const DENY_PREFIXES = ["private-var-folders", "var-folders", "tmp-", "private-tmp"];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
/** Claude Code's cwd → directory-name encoding. */
export const encodeCwd = (p: string) => p.replace(/[^A-Za-z0-9]/g, "-");
/** One `[...]` body (between the brackets) as a JS character class, following CPython's fnmatch.translate (3.12+): `!` negates,
 *  a leading `^` is a literal, a `]` right after `[` or `[!` is a literal, and an out-of-order range such as `z-a` is dropped, so
 *  `[z-a]` matches nothing and `[!z-a]` matches any one character. Never throws. */
function globClass(stuff: string): string {
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/-/g, "\\-").replace(/]/g, "\\]");
  let body: string;
  if (!stuff.includes("-")) body = stuff.replace(/\\/g, "\\\\").replace(/]/g, "\\]");
  else {
    const chunks: string[] = [];
    let i = 0, k = stuff[0] === "!" ? 2 : 1;
    for (;;) {
      k = stuff.indexOf("-", k);
      if (k < 0) break;
      chunks.push(stuff.slice(i, k)); i = k + 1; k += 3;
    }
    const last = stuff.slice(i);
    if (last) chunks.push(last); else chunks[chunks.length - 1] += "-";
    for (let j = chunks.length - 1; j > 0; j--) {   // drop empty ranges: invalid in a regex, matching nothing in fnmatch
      const a = chunks[j - 1]!, b = chunks[j]!;
      if (a[a.length - 1]! > b[0]!) { chunks[j - 1] = a.slice(0, -1) + b.slice(1); chunks.splice(j, 1); }
    }
    body = chunks.map(esc).join("-");
  }
  if (!body) return "(?!)";
  if (body === "!") return "[^]";
  if (body[0] === "!") return `[^${body.slice(1)}]`;
  if (body[0] === "^") return `[\\${body}]`;
  return `[${body}]`;
}

/** Python fnmatch.fnmatch over a name (`*`, `?`, `[set]`, `[!set]`), as automap applies automap-deny.txt patterns.
 *  Case-insensitive on win32, where Python's os.path.normcase lowercases both sides. */
export function fnmatch(name: string, pat: string, os: string = "posix"): boolean {
  if (os === "win32") { name = name.toLowerCase(); pat = pat.toLowerCase(); }
  let re = "";
  const n = pat.length;
  for (let i = 0; i < n;) {
    const c = pat[i++]!;
    if (c === "*") re += ".*";
    else if (c === "?") re += ".";
    else if (c === "[") {
      let j = i;
      if (j < n && pat[j] === "!") j++;
      if (j < n && pat[j] === "]") j++;
      while (j < n && pat[j] !== "]") j++;
      if (j >= n) re += "\\[";
      else { re += globClass(pat.slice(i, j)); i = j + 1; }
    } else re += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return new RegExp(`^(?:${re})$`, "s").test(name);
}
export function denyReason(name: string, extra: string[], os: string = "posix"): string | null {
  const low = name.toLowerCase();
  for (const p of DENY_PREFIXES) if (low.startsWith(p)) return `name starts with '${p}'`;
  for (const s of DENY_SUBSTRINGS) if (low.includes(s)) return `name contains '${s}'`;
  for (const p of extra) if (fnmatch(name, p, os)) return `matches automap-deny.txt pattern '${p}'`;
  return null;
}

async function readJson(io: Io, p: string): Promise<Record<string, unknown> | null | "invalid"> {
  const s = await io.readFile(p);
  if (s === null) return null;
  try { const v = JSON.parse(s) as unknown; return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : "invalid"; }
  catch { return "invalid"; }
}

interface Candidate { encoded: string; memoryDir: string; guess: string | null }
interface Facts {
  repoDir: string; repoPresent: boolean; scriptsMissing: string[];
  configPath: string; config: DeviceConfig | null | "invalid"; known: string[];
  onDisk: Array<{ encoded: string; memoryDir: string }>;
  unmapped: Candidate[];          // on disk, not in mappings
  skipped: Array<Candidate & { code: SkipCode; why: string }>;   // unmapped, and automap skips it with a reason: informational, not unsynced
  unsynced: Candidate[];          // unmapped and not skipped: what the coverage check warns about
  mappable: Candidate[];          // unmapped with a guess that is not already a mapping key — the only ones apply adds headlessly
}

/** Repo roots in probe order, same as the dotclaude memory-auto-sync hook: ~/projects first (the fresh-clone target), then ~/Documents/Claude/projects. */
export const SYNC_REPO_PROBES = [["projects", "claude-memory-sync"], ["Documents", "Claude", "projects", "claude-memory-sync"]] as const;

async function syncRepoDir(io: Io, env: Ctx["env"]): Promise<string> {
  for (const p of SYNC_REPO_PROBES) { const d = pj(env.os, env.home, ...p); if (await io.isDir(pj(env.os, d, ".git"))) return d; }
  return pj(env.os, env.home, ...SYNC_REPO_PROBES[0]);
}

async function facts(ctx: Ctx): Promise<Facts> {
  const { io, env } = ctx; const o = ctx.opts as unknown as Opts;
  const repoDir = o.dir ?? (await syncRepoDir(io, env));
  const f: Facts = { repoDir, repoPresent: await io.isDir(pj(env.os, repoDir, ".git")), scriptsMissing: [], configPath: pj(env.os, repoDir, "devices", `${env.label}.json`), config: null, known: [], onDisk: [], unmapped: [], skipped: [], unsynced: [], mappable: [] };
  for (const s of HOOK_SCRIPTS) if (!(await io.exists(pj(env.os, env.claudeDir, "scripts", s)))) f.scriptsMissing.push(s);
  const projects = pj(env.os, env.claudeDir, "projects");
  for (const enc of (await io.readdir(projects)).sort()) {
    const memoryDir = pj(env.os, projects, enc, "memory");
    if (await io.isDir(memoryDir)) f.onDisk.push({ encoded: enc, memoryDir });
  }
  if (!f.repoPresent) return f;
  for (const n of (await io.readdir(pj(env.os, repoDir, "projects"))).sort()) if (!n.startsWith(".") && (await io.isDir(pj(env.os, repoDir, "projects", n)))) f.known.push(n);
  const raw = await readJson(io, f.configPath);
  f.config = raw === null || raw === "invalid" ? raw : (raw as DeviceConfig);
  const mappings = f.config && f.config !== "invalid" ? (f.config.mappings ?? {}) : {};
  const mapped = new Set(Object.values(mappings).map((v) => norm(String(v), env.os)));
  for (const d of f.onDisk) if (!mapped.has(norm(d.memoryDir, env.os))) f.unmapped.push({ ...d, guess: guessLogical(d.encoded, f.known) });
  const roots = defaultRepoRoots(env);
  const extra: string[] = [];
  for (const line of (await io.readFile(pj(env.os, repoDir, "automap-deny.txt")))?.split(/\r?\n/) ?? []) { const t = line.split("#")[0]!.trim(); if (t) extra.push(t); }
  for (const u of f.unmapped) {
    const sk = await automapSkip(ctx, u, roots, extra);
    if (sk) f.skipped.push({ ...u, ...sk }); else f.unsynced.push(u);
  }
  f.mappable = f.unmapped.filter((u) => u.guess !== null && !(u.guess in mappings));
  return f;
}

/** automap's default repo roots (~/projects, ~/Documents/Claude/projects), longest encoding first so a nested root wins its prefix. */
const defaultRepoRoots = (env: Ctx["env"]) => [pj(env.os, env.home, "projects"), pj(env.os, env.home, "Documents", "Claude", "projects")].sort((a, b) => encodeCwd(b).length - encodeCwd(a).length);

/** The automap classes that mean "never mapped, by design"; null = a candidate nobody mapped (unsynced). MeCP's gate is not consulted here. */
async function automapSkip(ctx: Ctx, u: Candidate, roots: string[], extra: string[]): Promise<{ code: SkipCode; why: string } | null> {
  const { io, env } = ctx;
  if (u.encoded === encodeCwd(env.claudeDir)) return (await walkFiles(io, env.os, u.memoryDir)).length ? null : { code: "empty", why: "empty memory dir (no files)" };
  let cand: string | null = null;
  for (const root of roots) {
    const prefix = `${encodeCwd(root)}-`;
    if (!u.encoded.startsWith(prefix)) continue;
    const rest = u.encoded.slice(prefix.length);
    if (!rest) return { code: "outside", why: `${root} itself` };
    if (rest.startsWith("-")) return { code: "denied", why: "hidden dir under a repo root" };
    if (!NAME_RE.test(rest)) return { code: "denied", why: "not a plain repo name" };
    const why = denyReason(rest, extra, env.os);
    if (why) return { code: "denied", why };
    if (!(await io.isDir(pj(env.os, root, rest))) && !(await lossyProjectDir(io, env.os, root, rest))) return { code: "gone", why: `no ${root}/${rest} on this device` };
    cand = rest; break;
  }
  if (cand === null) return { code: "outside", why: "not under a repo root" };
  return (await walkFiles(io, env.os, u.memoryDir)).length ? null : { code: "empty", why: "empty memory dir (no files)" };
}

/** A real dir under ROOT whose name encodes to REST (my_repo and my.repo both encode to my-repo), or null. The encoding is lossy,
 *  so a missing ROOT/REST alone does not make the project gone. */
export async function lossyProjectDir(io: Io, os: Os, root: string, rest: string): Promise<string | null> {
  for (const n of (await io.readdir(root)).sort()) if (n !== rest && encodeCwd(n) === rest && (await io.isDir(pj(os, root, n)))) return n;
  return null;
}

/** The coverage check's inputs: what the device config maps, what is not synced (with a reason when one is known), and what is
 *  skipped by design. `strictIfNothingMapped` (the fallback) = on a device mapping nothing, a dir the doctor's copy of the rules calls
 *  outside or denied still counts toward the error: such a dir can be a real project with memory (automap may have been given other
 *  repo roots), and only automap's own answer may call it skipped. Empty and gone dirs hold no project memory to lose. */
interface Coverage {
  mappedN: number;
  autoMapped: Array<{ encoded: string; name: string }>;   // not in the device config, mapped by automap on every sync run
  unsynced: Array<{ encoded: string; why?: string }>;
  skipped: Array<{ encoded: string; code: string; why: string }>;
  skippedBy: string;
  strictIfNothingMapped: boolean;
}

const configMappedN = (f: Facts) => (f.config && f.config !== "invalid" ? Object.keys(f.config.mappings ?? {}).length : 0);

/** Fallback when automap's own answer is unavailable: the doctor's port of automap's skip rules (facts()). It cannot consult the MeCP
 *  gate, so a dir automap would map through the gate still counts as unsynced here. */
function portCoverage(f: Facts, unavailable: string): Coverage {
  return { mappedN: configMappedN(f), autoMapped: [], unsynced: f.unsynced.map((u) => ({ encoded: u.encoded })), skipped: f.skipped.map((s) => ({ encoded: s.encoded, code: s.code, why: s.why })), skippedBy: `the doctor's copy of claude-memory-sync automap's rules (automap's own answer unavailable: ${unavailable})`, strictIfNothingMapped: true };
}

/** SKIP-REASON codes (claude-memory-sync lib/automap.py skip_reason_lines) for dirs automap leaves unmapped by design. Every other
 *  code (unknown-repo, name-conflict, gate-unavailable, or one this doctor does not know) means "not synced". */
const SKIPPED_BY_DESIGN = new Set(["denied", "outside", "gone", "empty", "shadowed"]);

/** claude-memory-sync's own answer for the memory dirs the device config does not map: `sync-memory map --check --offline`.
 *  Read-only and offline: without --apply it never writes the device config, and --offline makes no MeCP call, so the resolver cache
 *  is read (a cached "known" still maps) but never written. Returns why it is unusable instead when it cannot be read. */
async function automapCoverage(ctx: Ctx, f: Facts, bash: string): Promise<Coverage | string> {
  const { io, env } = ctx;
  const cmd = "sync-memory map --check --offline";
  const r = await io.exec(bash, [syncBin(f, env.os), "--device", env.label, "map", "--check", "--offline"], { timeout: 30_000 });
  // 0 = clean, 1 = unresolved or conflicting dirs, 3 = gate unavailable for some dir; anything else (2 usage, 127, a traceback) is no answer.
  if (![0, 1, 3].includes(r.code)) return `${cmd} exited ${r.code}`;
  const lines = r.stdout.split(/\r?\n/);
  if (!lines.some((l) => /^already mapped: \d+$/.test(l))) return `${cmd} printed no plan`;
  const added = new Map<string, string>(), reasons = new Map<string, { code: string; why: string }>();
  for (const l of lines) {
    const add = /^\s+would add\s+(\S+)\s+(.+?)\s+\[[^\]]*\]\s*$/.exec(l);
    const enc = add ? /[\\/]([^\\/]+)[\\/]memory$/.exec(add[2]!)?.[1] : undefined;
    if (add && enc) { added.set(enc, add[1]!); continue; }
    const t = l.split("\t");
    if (t[0] === "SKIP-REASON" && t.length >= 4) reasons.set(t[1]!, { code: t[2]!, why: t.slice(3).join(" ") });
  }
  const off = io.env.MEMORY_SYNC_AUTOMAP === "0";
  const c: Coverage = { mappedN: configMappedN(f), autoMapped: [], unsynced: [], skipped: [], skippedBy: "claude-memory-sync automap", strictIfNothingMapped: false };
  for (const u of f.unmapped) {
    const name = added.get(u.encoded), sk = reasons.get(u.encoded);
    const lossy = sk?.code === "gone" ? await lossyGone(ctx, u.encoded, sk.why) : null;
    if (name !== undefined) {
      if (off) c.unsynced.push({ encoded: u.encoded, why: `automap would map it as '${name}', but MEMORY_SYNC_AUTOMAP=0 turns auto-mapping off for sync runs` });
      else c.autoMapped.push({ encoded: u.encoded, name });
    } else if (!sk) c.unsynced.push({ encoded: u.encoded, why: `not in the output of ${cmd}` });
    else if (lossy) c.unsynced.push({ encoded: u.encoded, why: `automap calls it gone, but ${lossy} exists and encodes to the same dir` });
    else if (SKIPPED_BY_DESIGN.has(sk.code)) c.skipped.push({ encoded: u.encoded, code: sk.code, why: sk.why });
    else if (sk.code === "gate-unavailable") c.unsynced.push({ encoded: u.encoded, why: "no cached MeCP verdict, and the doctor never calls MeCP; sync-memory map --check (online) decides" });
    else c.unsynced.push({ encoded: u.encoded, why: `${sk.code}: ${sk.why}` });
  }
  return c;
}

/** For a dir automap calls gone: the real project dir whose name encodes to the same string (lossy encoding), or null. The root comes
 *  from automap's own "no <root>/<name> on this device" text when it parses, else the default roots. */
async function lossyGone(ctx: Ctx, encoded: string, why: string): Promise<string | null> {
  const { io, env } = ctx;
  const m = /^no (.+)[\\/]([^\\/]+) on this device/.exec(why);
  const shown = m?.[1];
  const roots = shown ? [shown.startsWith("~/") ? pj(env.os, env.home, ...shown.slice(2).split("/")) : shown] : defaultRepoRoots(env);
  for (const root of roots) {
    const prefix = `${encodeCwd(root)}-`;
    if (!encoded.startsWith(prefix)) continue;
    const real = await lossyProjectDir(io, env.os, root, encoded.slice(prefix.length));
    if (real) return pj(env.os, root, real);
  }
  return null;
}

function coverageCheck(c: Coverage): Check {
  const counted = c.strictIfNothingMapped && c.mappedN + c.autoMapped.length === 0 ? c.skipped.filter((s) => s.code === "outside" || s.code === "denied") : [];
  const skipped = c.skipped.filter((s) => !counted.includes(s));
  const byCode = new Map<string, number>(); for (const s of skipped) byCode.set(s.code, (byCode.get(s.code) ?? 0) + 1);
  const skippedNote = skipped.length ? ` — ${skipped.length} more skipped by ${c.skippedBy}, not counted (${[...byCode].map(([k, n]) => `${n} ${k}`).join(", ")})` : "";
  const list = (names: string[]) => names.slice(0, COVERAGE_MESSAGE_CAP).join(" ") + (names.length > COVERAGE_MESSAGE_CAP ? ` (+${names.length - COVERAGE_MESSAGE_CAP} more of ${names.length})` : "");
  const un = c.unsynced.map((u) => u.encoded);
  // details: every unsynced dir (bare name, or "name — why"), then every skipped dir with its class and reason.
  const rows = [...c.unsynced.map((u) => (u.why ? `${u.encoded} — not synced: ${u.why}` : u.encoded)), ...counted.map((s) => `${s.encoded} — counted (${s.code}: ${s.why}): only automap itself may skip it on a device that maps nothing`), ...skipped.map((s) => `${s.encoded} — skipped (${s.code}): ${s.why}`), ...c.autoMapped.map((a) => `${a.encoded} — mapped by claude-memory-sync automap as '${a.name}' on each sync run`)];
  const details = rows.some((r) => !un.includes(r)) || un.length > COVERAGE_MESSAGE_CAP ? { details: rows } : {};
  const mappedN = c.mappedN + c.autoMapped.length;
  const mapped = c.autoMapped.length ? `${mappedN} (${c.autoMapped.length} of them by claude-memory-sync automap on each sync run)` : `${mappedN}`;
  if (mappedN === 0 && (un.length || counted.length)) {
    const countedNote = counted.length ? ` (${counted.length} outside the default repo roots or denied by name; claude-memory-sync automap's own answer is unavailable, so they are not treated as skipped)` : "";
    return { id: "coverage", status: "error", message: `device config maps NOTHING but memory dirs exist — sync is dead: ${list([...un, ...counted.map((s) => s.encoded)])}${countedNote} — run bs onboard${skippedNote}`, ...details };
  }
  if (un.length) return { id: "coverage", status: "warn", message: `${mapped} mapped; these memory dirs are NOT synced: ${list(un)}${skippedNote}`, ...details };
  return { id: "coverage", status: "ok", message: `all ${mapped} memory dir(s) on this device are mapped${skippedNote}`, ...details };
}

const syncBin = (f: Facts, os: Os) => bashPath(pj(os, f.repoDir, "bin", "sync-memory"));

export const projectMemory: Artifact = {
  id: ID, surfaces: ["code"], portability: "portable", requires: ["claude-config"],

  async detect(ctx): Promise<State> {
    const f = await facts(ctx);
    if (!f.repoPresent) return { kind: "absent", details: [`${D.clone} — will clone to ${f.repoDir}`] };
    if (f.config === "invalid") return { kind: "blocked", reason: `devices/${ctx.env.label}.json is not valid JSON — fix it by hand, then re-run` };
    const details: string[] = [];
    if (f.config === null) details.push(`${D.config} '${ctx.env.label}' — will build devices/${ctx.env.label}.json`);
    else if (f.mappable.length) details.push(`${D.unmapped} ${f.mappable.map((u) => u.encoded).join(", ")} — will map into devices/${ctx.env.label}.json`);
    return details.length ? { kind: "drifted", details } : { kind: "present" };
  },

  plan(_ctx, state) {
    if (state.kind === "present" || state.kind === "blocked") return [];
    const d = state.details ?? []; const steps: Step[] = [];
    if (d.some((x) => x.startsWith(D.clone))) steps.push(step("clone", "clone claude-memory-sync to ~/projects/claude-memory-sync"));
    steps.push(step("device-config", "build or extend devices/<label>.json from the memory dirs on this device"));
    steps.push(step("sync", "initial sync: sync-memory push, then pull"));
    return steps;
  },

  async apply(ctx, steps) {
    const { io, env } = ctx; const o = ctx.opts as unknown as Opts;
    for (const s of steps) {
      switch (s.id) {
        case `${ID}.clone`: {
          const f = await facts(ctx);
          await io.mkdirp((env.os === "win32" ? path.win32 : path.posix).dirname(f.repoDir));
          const r = await io.exec("git", ["clone", "--quiet", await cloneUrl(io, o.sshUrl, o.httpsUrl), f.repoDir], { env: { GIT_TERMINAL_PROMPT: "0" } });
          if (r.code !== 0) throw new Error(`git clone failed: ${tail(r.stderr)}`);
          break;
        }
        case `${ID}.device-config`: {
          // bootstrap.sh step 6: a brand-new box has no ~/.claude/projects yet; an empty-mappings config is the correct fresh-box state.
          await io.mkdirp(pj(env.os, env.claudeDir, "projects"));
          await io.mkdirp(pj(env.os, env.claudeDir, "logs"));
          const f = await facts(ctx);
          if (f.config === "invalid") throw new Error(`devices/${env.label}.json is not valid JSON — fix it by hand, then re-run`);
          const fresh = f.config === null;
          const cfg: DeviceConfig = f.config ?? { device_label: env.label, platform: env.os, mappings: {} };
          const mappings: Record<string, string> = { ...(cfg.mappings ?? {}) };
          // A fresh config offers every dir (interactive users can name the unguessable ones); an existing one only gets what can be guessed.
          const candidates = fresh ? f.unmapped : f.mappable;
          let added = 0;
          for (const u of candidates) {
            const label = `encoded '${u.encoded}' → logical name (blank to skip)`;
            const logical = ctx.interactive ? (await ctx.prompt.text(label, u.guess ?? "")).trim() : (u.guess ?? "");
            if (!logical) { ctx.emit({ type: "note", level: "warn", message: `${ID}: skipped ${u.encoded} (no logical name)` }); continue; }
            if (logical in mappings) { ctx.emit({ type: "note", level: "warn", message: `${ID}: '${logical}' already maps to ${mappings[logical]} — not remapping to ${u.encoded}` }); continue; }
            mappings[logical] = fwd(u.memoryDir); added++;
          }
          if (!fresh && added === 0) break;
          await io.writeFile(f.configPath, JSON.stringify({ ...cfg, mappings }, null, 2) + "\n");
          ctx.emit({ type: "note", level: "info", message: `${ID}: ${fresh ? "wrote" : "extended"} devices/${env.label}.json (${added} mapping(s) added, ${Object.keys(mappings).length} total)` });
          break;
        }
        case `${ID}.sync`: {
          // Push FIRST: pull mirrors with --delete, and a box whose sync was dead-but-writing loses local-only memory to a pull-only start (2026-08-16).
          const f = await facts(ctx); const bin = syncBin(f, env.os); const bash = await bashCmd(io, env.os);
          const push = await io.exec(bash, [bin, "--device", env.label, "push"], { timeout: 120_000 });
          if (push.code !== 0) ctx.emit({ type: "note", level: "warn", message: `${ID}: push exited ${push.code}${push.code === 3 ? " (conflicts — see <file>.conflict-<device> sidecars in the repo)" : ""}: ${tail(push.stderr)}` });
          const pull = await io.exec(bash, [bin, "--device", env.label, "pull"], { timeout: 120_000 });
          if (pull.code !== 0) throw new Error(`sync-memory pull failed (exit ${pull.code}): ${tail(pull.stderr)}`);
          break;
        }
        default: throw new Error(`unknown step ${s.id}`);
      }
    }
  },

  async verify(ctx): Promise<Check[]> {
    const f = await facts(ctx); const { env, io } = ctx; const out: Check[] = [];
    if (!f.repoPresent) { out.push({ id: "repo", status: "error", message: `claude-memory-sync repo missing at ${f.repoDir} — run bs onboard` }); return out; }
    out.push({ id: "repo", status: "ok", message: "claude-memory-sync repo present" });
    out.push(f.scriptsMissing.length
      ? { id: "hook-scripts", status: "error", message: `hook script(s) missing from ~/.claude/scripts: ${f.scriptsMissing.join(", ")} — owned by dotclaude; check the claude-config artifact` }
      : { id: "hook-scripts", status: "ok", message: "hook scripts present in ~/.claude/scripts (owned by dotclaude)" });
    if (f.config === "invalid") { out.push({ id: "device-config", status: "error", message: `devices/${env.label}.json is not valid JSON — fix it by hand` }); return out; }
    if (f.config === null) { out.push({ id: "device-config", status: "error", message: `no device config for '${env.label}' — run bs onboard` }); return out; }
    out.push({ id: "device-config", status: "ok", message: `device config exists: devices/${env.label}.json` });
    const bash = await bashCmd(io, env.os);
    const r = await io.exec(bash, [syncBin(f, env.os), "--device", env.label, "list"], { timeout: 30_000 });
    out.push(r.code === 0 ? { id: "resolves", status: "ok", message: "sync-memory list resolves this device's config" } : { id: "resolves", status: "error", message: "sync-memory list failed — device config unresolvable" });
    // Coverage asks claude-memory-sync's automap itself which unmapped dirs it maps or skips, and falls back to the doctor's copy of its
    // skip rules only when that answer is unavailable (no python, an older checkout, unrecognised output).
    const auto = f.unmapped.length ? await automapCoverage(ctx, f, bash) : "nothing unmapped";
    out.push(coverageCheck(typeof auto === "string" ? portCoverage(f, auto) : auto));
    return out;
  },

  async capture(ctx): Promise<Bundle> {
    const f = await facts(ctx); const files: Bundle["files"] = [];
    if (!f.config || f.config === "invalid") return { files, instructions: [`no device config for '${ctx.env.label}' — memory not captured; run bs onboard first`] };
    for (const [logical, dir] of Object.entries(f.config.mappings ?? {})) {
      const local = String(dir);
      for (const rel of await walkFiles(ctx.io, ctx.env.os, local)) {
        const content = await ctx.io.readFile(pj(ctx.env.os, local, ...rel.split("/")));
        if (content !== null) files.push({ path: `memory/${logical}/${rel}`, content });
      }
    }
    return { files, instructions: [] };
  },
};
