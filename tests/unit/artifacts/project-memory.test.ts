import { describe, expect, it } from "vitest";
import { bashCmd, bashPath, denyReason, fwd, guessLogical, projectMemory } from "../../../src/artifacts/project-memory.ts";
import type { FakeIo } from "../../../src/engine/io.ts";
import { makeCtx } from "../helpers.ts";

const opts = { sshUrl: "git@github.com:merpuya/claude-memory-sync.git", httpsUrl: "https://github.com/merpuya/claude-memory-sync.git" };
const REPO = "/h/projects/claude-memory-sync";
const scripts = { "/h/.claude/scripts/memory-auto-sync.mjs": "", "/h/.claude/scripts/load-mecp-context.mjs": "" };
const PROJ = ["mecp", "mecp-handoffs", "dotfiles", "scratch", ...Array.from({ length: 12 }, (_, i) => `scratch-${String(i).padStart(2, "0")}`)].map((n) => `/h/projects/${n}`);
const repoDirs = [...PROJ, `${REPO}/.git`, `${REPO}/projects/mecp`, `${REPO}/projects/mecp-handoffs`, `${REPO}/projects/dotfiles`, `${REPO}/devices`];
const MEM = (enc: string) => `/h/.claude/projects/${enc}/memory`;
const memDirs = [MEM("-h-projects-mecp"), MEM("-h-projects-mecp-handoffs"), MEM("-h-projects-scratch")];

/** Memory dirs hold a file, as real ones do: automap skips an empty one, and these tests are about the dirs that are not skipped. */
const mkCtx: typeof makeCtx = async (o) => { const r = await makeCtx(o); for (const d of o?.dirs ?? []) if (/\/memory$/.test(d)) await r.io.writeFile(`${d}/MEMORY.md`, "- x\n"); r.io.writes.length = 0; return r; };

function fakes(io: FakeIo, codes: { push?: number; pull?: number; list?: number } = {}) {
  io.on((c) => c === "ssh", () => ({ code: 1, stdout: "", stderr: "Hi merpuya! You've successfully authenticated" }));
  io.on((c, a) => c === "bash" && /sync-memory$/.test(a[0] ?? ""), ({ args }) => ({ code: codes[args[3] as keyof typeof codes] ?? 0, stdout: "", stderr: args[3] === "push" ? "[conflict] x.md\n" : "" }));
  io.on((c, a) => c === "git" && a[0] === "clone", async () => { for (const d of repoDirs) await io.mkdirp(d); return { code: 0, stdout: "", stderr: "" }; });
}

describe("guessLogical", () => {
  it("picks the longest known name contained in the encoded dir, or null", () => {
    const known = ["mecp", "mecp-handoffs", "dotfiles"];
    expect(guessLogical("-h-projects-mecp-handoffs", known)).toBe("mecp-handoffs");
    expect(guessLogical("-h-projects-mecp", known)).toBe("mecp");
    expect(guessLogical("-h-projects-scratch", known)).toBeNull();
  });
  it("path helpers: forward slashes for device files, /c/… for Git Bash", () => {
    expect(fwd("C:\\Users\\t\\.claude\\projects\\x\\memory")).toBe("C:/Users/t/.claude/projects/x/memory");
    expect(bashPath("C:\\Users\\t\\projects\\claude-memory-sync\\bin\\sync-memory")).toBe("/c/Users/t/projects/claude-memory-sync/bin/sync-memory");
    expect(bashPath("/h/projects/claude-memory-sync/bin/sync-memory")).toBe("/h/projects/claude-memory-sync/bin/sync-memory");
  });
});

describe("automap-deny.txt globs match like Python fnmatch (CPython 3.14 results)", () => {
  const m = (name: string, pat: string) => denyReason(name, [pat]) !== null;
  it("an out-of-order character range matches nothing and never throws; negated, it matches any one character", () => {
    expect(() => denyReason("abc", ["[z-a]*"])).not.toThrow();
    expect(m("abc", "[z-a]*")).toBe(false);
    expect(m("zed", "[z-a]*")).toBe(false);
    expect(m("abc", "[!z-a]*")).toBe(true);
    expect(m("bx", "[c-a-z]x")).toBe(false);   // c-a dropped; what is left is a literal '-' and 'z'
    expect(m("-x", "[c-a-z]x")).toBe(true);
  });
  it("a leading ^ is a literal; only ! negates", () => {
    expect(m("^x", "[^a]*")).toBe(true);
    expect(m("ax", "[^a]*")).toBe(true);
    expect(m("bx", "[^a]*")).toBe(false);
    expect(m("ax", "[!a]*")).toBe(false);
    expect(m("bx", "[!a]*")).toBe(true);
  });
  it("a ] right after [ or [! is a literal member of the set", () => {
    expect(m("xa", "[]x]*")).toBe(true);
    expect(m("]a", "[]x]*")).toBe(true);
    expect(m("ya", "[]x]*")).toBe(false);
    expect(m("ax", "[!]x]*")).toBe(true);
    expect(m("xa", "[!]x]*")).toBe(false);
    expect(m("]a", "[!]x]*")).toBe(false);
  });
  it("hyphens, unclosed and empty brackets", () => {
    expect(m("dx", "[a-c-e]x")).toBe(false);
    expect(m("-x", "[a-c-e]x")).toBe(true);
    expect(m("-x", "[a-]x")).toBe(true);
    expect(m("[x", "[x")).toBe(true);
    expect(m("[]", "[]")).toBe(true);
  });
  it("case-sensitive on posix, case-insensitive on win32 (Python's normcase)", () => {
    expect(denyReason("Dotfiles", ["dot*"])).toBeNull();
    expect(denyReason("Dotfiles", ["dot*"], "win32")).not.toBeNull();
  });
  it("a bad range in the deny file does not abort the coverage check", async () => {
    const { ctx, io } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, MEM("-h-projects-dotfiles")], files: { ...scripts, [`${REPO}/automap-deny.txt`]: "[z-a]*\n", [`${REPO}/devices/BOX.json`]: JSON.stringify({ device_label: "BOX", platform: "darwin", mappings: { mecp: MEM("-h-projects-mecp") } }) } });
    fakes(io);
    expect((await projectMemory.verify(ctx)).find((c) => c.id === "coverage")).toMatchObject({ status: "warn", message: expect.stringContaining("-h-projects-dotfiles") });
    await expect(projectMemory.detect(ctx)).resolves.toMatchObject({ kind: "drifted" });
  });
});

describe("bashCmd", () => {
  it("is the bare `bash` off Windows and makes no exec call", async () => {
    const { io } = await mkCtx();
    expect(await bashCmd(io, "darwin")).toBe("bash");
    expect(await bashCmd(io, "linux")).toBe("bash");
    expect(io.calls).toEqual([]);
  });
  it("win32: walks up from `git --exec-path` to <git root>\\bin\\bash.exe", async () => {
    const { io } = await mkCtx({ platform: "win32", home: "C:\\Users\\t", files: { "C:\\Program Files\\Git\\bin\\bash.exe": "" } });
    io.on((c, a) => c === "git" && a[0] === "--exec-path", () => ({ code: 0, stdout: "C:/Program Files/Git/mingw64/libexec/git-core\n", stderr: "" }));
    expect(await bashCmd(io, "win32")).toBe("C:\\Program Files\\Git\\bin\\bash.exe");
    expect(io.calls.filter((c) => c.cmd === "git")).toEqual([expect.objectContaining({ cmd: "git", args: ["--exec-path"] })]);
  });
  it("win32: falls back to `bash` when git is missing or no bin\\bash.exe exists above exec-path", async () => {
    const { io: noGit } = await mkCtx({ platform: "win32", home: "C:\\Users\\t" });
    noGit.on((c) => c === "git", () => ({ code: 127, stdout: "", stderr: "spawn git ENOENT" }));
    expect(await bashCmd(noGit, "win32")).toBe("bash");
    const { io: noBash } = await mkCtx({ platform: "win32", home: "C:\\Users\\t" });
    noBash.on((c, a) => c === "git" && a[0] === "--exec-path", () => ({ code: 0, stdout: "C:/Program Files/Git/mingw64/libexec/git-core\n", stderr: "" }));
    expect(await bashCmd(noBash, "win32")).toBe("bash");
  });
  it("win32 verify spawns the resolved bash for `sync-memory list`", async () => {
    const home = "C:\\Users\\t"; const repo = `${home}\\projects\\claude-memory-sync`;
    const { ctx, io } = await mkCtx({ platform: "win32", home, opts, dirs: [`${repo}\\.git`, `${repo}\\projects\\mecp`, `${home}\\.claude\\projects`], files: { "C:\\Program Files\\Git\\bin\\bash.exe": "", [`${repo}\\devices\\testbox.json`]: JSON.stringify({ device_label: "testbox", platform: "win32", mappings: {} }), [`${home}\\.claude\\scripts\\memory-auto-sync.mjs`]: "", [`${home}\\.claude\\scripts\\load-mecp-context.mjs`]: "" } });
    io.on((c, a) => c === "git" && a[0] === "--exec-path", () => ({ code: 0, stdout: "C:/Program Files/Git/mingw64/libexec/git-core\n", stderr: "" }));
    io.on((c) => c.endsWith("bash.exe"), () => ({ code: 0, stdout: "", stderr: "" }));
    const checks = await projectMemory.verify(ctx);
    expect(checks.find((c) => c.id === "resolves")?.status).toBe("ok");
    const spawn = io.calls.find((c) => c.cmd.endsWith("bash.exe"));
    expect(spawn?.cmd).toBe("C:\\Program Files\\Git\\bin\\bash.exe");
    expect(spawn?.args).toEqual(["/c/Users/t/projects/claude-memory-sync/bin/sync-memory", "--device", "testbox", "list"]);
  });
});

describe("project-memory", () => {
  it("fresh box (--auto): clone → build the device config from guesses → push, then pull; the next plan is empty", async () => {
    const { ctx, io, events } = await mkCtx({ opts, env: { DEVICE_LABEL: "NEWBOX" }, dirs: memDirs, files: scripts });
    fakes(io);
    const s1 = await projectMemory.detect(ctx);
    expect(s1).toEqual({ kind: "absent", details: [`claude-memory-sync repo absent — will clone to ${REPO}`] });
    const steps = projectMemory.plan(ctx, s1);
    expect(steps.map((x) => x.id)).toEqual(["project-memory.clone", "project-memory.device-config", "project-memory.sync"]);
    await projectMemory.apply(ctx, steps);
    expect(io.calls.find((c) => c.cmd === "git")?.args).toEqual(["clone", "--quiet", opts.sshUrl, REPO]);
    const raw = io.files.get(`${REPO}/devices/NEWBOX.json`)!;
    expect(JSON.parse(raw)).toEqual({ device_label: "NEWBOX", platform: "darwin", mappings: {
      mecp: MEM("-h-projects-mecp"),
      "mecp-handoffs": MEM("-h-projects-mecp-handoffs"),
    } });
    expect(raw.endsWith("}\n")).toBe(true);
    expect(raw).not.toContain("\r");
    expect(events).toContainEqual({ type: "note", level: "warn", message: "project-memory: skipped -h-projects-scratch (no logical name)" });
    expect(io.calls.filter((c) => c.cmd === "bash").map((c) => c.args.slice(1))).toEqual([["--device", "NEWBOX", "push"], ["--device", "NEWBOX", "pull"]]);
    expect(io.dirs.has("/h/.claude/projects")).toBe(true);
    expect(io.dirs.has("/h/.claude/logs")).toBe(true);
    expect(await projectMemory.detect(ctx)).toEqual({ kind: "present" });
    expect(projectMemory.plan(ctx, { kind: "present" })).toEqual([]);
  });

  it("existing config is extended append-only with newly guessable dirs; mapped and unguessable dirs are left alone", async () => {
    const cfg = { device_label: "BOX", platform: "darwin", note: "kept", mappings: { mecp: MEM("-h-projects-mecp") } };
    const { ctx, io } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, ...memDirs, MEM("-h-projects-dotfiles")], files: { ...scripts, [`${REPO}/devices/BOX.json`]: JSON.stringify(cfg, null, 2) + "\n" } });
    fakes(io);
    const s = await projectMemory.detect(ctx);
    expect(s).toEqual({ kind: "drifted", details: ["unmapped memory dir(s): -h-projects-dotfiles, -h-projects-mecp-handoffs — will map into devices/BOX.json"] });
    const steps = projectMemory.plan(ctx, s);
    expect(steps.map((x) => x.id)).toEqual(["project-memory.device-config", "project-memory.sync"]);
    await projectMemory.apply(ctx, steps);
    const after = JSON.parse(io.files.get(`${REPO}/devices/BOX.json`)!);
    expect(Object.keys(after)).toEqual(["device_label", "platform", "note", "mappings"]);
    expect(after.mappings).toEqual({ mecp: MEM("-h-projects-mecp"), dotfiles: MEM("-h-projects-dotfiles"), "mecp-handoffs": MEM("-h-projects-mecp-handoffs") });
    expect(await projectMemory.detect(ctx)).toEqual({ kind: "present" });   // scratch stays unmapped (no guess) and is not drift
  });

  it("interactive: the answer wins over the guess, blank skips, a logical name already mapped is never remapped", async () => {
    const { ctx, io, events } = await mkCtx({ opts, interactive: true, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, ...memDirs, MEM("-h-projects-mecp-.worktrees-x")], files: scripts, answers: {
      "encoded '-h-projects-scratch' → logical name (blank to skip)": "scratch",
      "encoded '-h-projects-mecp-handoffs' → logical name (blank to skip)": "",
    } });
    fakes(io);
    await projectMemory.apply(ctx, [{ id: "project-memory.device-config", title: "" }]);
    const after = JSON.parse(io.files.get(`${REPO}/devices/BOX.json`)!);
    expect(after.mappings).toEqual({ mecp: MEM("-h-projects-mecp"), scratch: MEM("-h-projects-scratch") });
    expect(events.map((e) => e.type === "note" ? e.message : "")).toEqual(expect.arrayContaining([
      expect.stringMatching(/'mecp' already maps to .* — not remapping to -h-projects-mecp-\.worktrees-x/),
      "project-memory: skipped -h-projects-mecp-handoffs (no logical name)",
    ]));
  });

  it("sync: a push conflict (exit 3) warns and still pulls; a failing pull fails the step", async () => {
    const { ctx, io, events } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: repoDirs, files: { ...scripts, [`${REPO}/devices/BOX.json`]: "{\"device_label\":\"BOX\",\"platform\":\"darwin\",\"mappings\":{}}\n" } });
    fakes(io, { push: 3 });
    await projectMemory.apply(ctx, [{ id: "project-memory.sync", title: "" }]);
    expect(events.find((e) => e.type === "note" && /push exited 3 \(conflicts/.test(e.message))).toBeTruthy();
    expect(io.calls.filter((c) => c.cmd === "bash")).toHaveLength(2);
    const { ctx: ctx2, io: io2 } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: repoDirs, files: { ...scripts, [`${REPO}/devices/BOX.json`]: "{\"device_label\":\"BOX\",\"platform\":\"darwin\",\"mappings\":{}}\n" } });
    fakes(io2, { pull: 1 });
    await expect(projectMemory.apply(ctx2, [{ id: "project-memory.sync", title: "" }])).rejects.toThrow(/sync-memory pull failed/);
  });

  it("verify mirrors the bootstrap doctor: repo, hook scripts, config, resolution, coverage", async () => {
    const { ctx: none } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" } });
    expect(await projectMemory.verify(none)).toEqual([{ id: "repo", status: "error", message: `claude-memory-sync repo missing at ${REPO} — run bs onboard` }]);

    const { ctx: dead, io: ioDead } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, ...memDirs], files: { [`${REPO}/devices/BOX.json`]: "{\"device_label\":\"BOX\",\"platform\":\"darwin\",\"mappings\":{}}\n" } });
    fakes(ioDead);
    const checks = await projectMemory.verify(dead);
    expect(checks.map((c) => [c.id, c.status])).toEqual([["repo", "ok"], ["hook-scripts", "error"], ["device-config", "ok"], ["resolves", "ok"], ["coverage", "error"]]);
    expect(checks[4].message).toMatch(/maps NOTHING but memory dirs exist — sync is dead: -h-projects-mecp -h-projects-mecp-handoffs -h-projects-scratch/);
    // list, then automap's own read-only, offline answer for the unmapped dirs (never --apply)
    expect(ioDead.calls.filter((c) => c.cmd === "bash").map((c) => c.args.slice(1))).toEqual([["--device", "BOX", "list"], ["--device", "BOX", "map", "--check", "--offline"]]);

    const { ctx: partial, io: ioPartial } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, ...memDirs], files: { ...scripts, [`${REPO}/devices/BOX.json`]: JSON.stringify({ device_label: "BOX", platform: "darwin", mappings: { mecp: MEM("-h-projects-mecp") } }) } });
    fakes(ioPartial, { list: 1 });
    const c2 = await projectMemory.verify(partial);
    expect(c2.find((c) => c.id === "resolves")).toMatchObject({ status: "error" });
    expect(c2.find((c) => c.id === "coverage")).toMatchObject({ status: "warn", message: expect.stringMatching(/^1 mapped; these memory dirs are NOT synced: /) });

    const { ctx: missing } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: repoDirs, files: scripts });
    expect((await projectMemory.verify(missing)).map((c) => [c.id, c.status])).toEqual([["repo", "ok"], ["hook-scripts", "ok"], ["device-config", "error"]]);
  });

  it("coverage counts only dirs automap would map; empty, gone, denied and outside dirs are informational", async () => {
    const GONE = MEM("-h-projects-deleted-repo"), EMPTY = MEM("-h-projects-emptyone"), DENIED = MEM("-h-projects-old-archive"), OUT = MEM("-private-tmp-x"), HIDDEN = MEM("-h-projects--overnight-1");
    const dirs = [...repoDirs, "/h/projects/emptyone", "/h/projects/old-archive", MEM("-h-projects-mecp"), MEM("-h-projects-dotfiles"), GONE, DENIED, OUT, HIDDEN];
    const cfg = JSON.stringify({ device_label: "BOX", platform: "darwin", mappings: { mecp: MEM("-h-projects-mecp") } });
    const { ctx, io } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...dirs, EMPTY], files: { ...scripts, [`${REPO}/devices/BOX.json`]: cfg } });
    fakes(io);
    // mkCtx fills every memory dir; empty the one that must be empty
    io.files.delete(`${EMPTY}/MEMORY.md`);
    const cov = (await projectMemory.verify(ctx)).find((c) => c.id === "coverage")!;
    expect(cov.status).toBe("warn");
    expect(cov.message).toMatch(/^1 mapped; these memory dirs are NOT synced: -h-projects-dotfiles — 5 more skipped by the doctor's copy of claude-memory-sync automap's rules \(automap's own answer unavailable: sync-memory map --check --offline printed no plan\), not counted /);
    expect(cov.message).toMatch(/\(2 denied, 1 gone, 1 empty, 1 outside\)$/);
    // the skipped names ride in details, each with its class and reason, after the unsynced ones
    expect(cov.details?.[0]).toBe("-h-projects-dotfiles");
    expect(cov.details?.slice(1).sort()).toEqual([
      "-h-projects--overnight-1 — skipped (denied): hidden dir under a repo root",
      "-h-projects-deleted-repo — skipped (gone): no /h/projects/deleted-repo on this device",
      "-h-projects-emptyone — skipped (empty): empty memory dir (no files)",
      "-h-projects-old-archive — skipped (denied): name contains 'archive'",
      "-private-tmp-x — skipped (outside): not under a repo root",
    ]);
  });

  it("coverage is ok when every unmapped dir is skipped and something is mapped", async () => {
    const OUT = MEM("-private-tmp-x");
    const { ctx, io } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, OUT], files: { ...scripts, [`${REPO}/devices/BOX.json`]: JSON.stringify({ device_label: "BOX", platform: "darwin", mappings: { mecp: MEM("-h-projects-mecp") } }) } });
    fakes(io);
    expect((await projectMemory.verify(ctx)).find((c) => c.id === "coverage")).toMatchObject({ status: "ok", message: expect.stringMatching(/^all 1 memory dir\(s\) .* mapped — 1 more skipped .*\(1 outside\)$/), details: ["-private-tmp-x — skipped (outside): not under a repo root"] });
  });

  it("fallback, device mapping nothing: dirs outside the default repo roots or denied by name still error; only automap itself may skip them", async () => {
    const OUT = MEM("-private-tmp-x"), ELSEWHERE = MEM("-h-code-realrepo");
    const { ctx, io } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, OUT, ELSEWHERE, "/h/code/realrepo"], files: { ...scripts, [`${REPO}/devices/BOX.json`]: JSON.stringify({ device_label: "BOX", platform: "darwin", mappings: {} }) } });
    fakes(io);
    const cov = (await projectMemory.verify(ctx)).find((c) => c.id === "coverage")!;
    expect(cov.status).toBe("error");
    expect(cov.message).toMatch(/^device config maps NOTHING but memory dirs exist — sync is dead: -h-code-realrepo -private-tmp-x \(2 outside the default repo roots or denied by name;/);
    expect(cov.details).toEqual(["-h-code-realrepo — counted (outside: not under a repo root): only automap itself may skip it on a device that maps nothing", "-private-tmp-x — counted (outside: not under a repo root): only automap itself may skip it on a device that maps nothing"]);
    const { ctx: c2, io: io2 } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, "/h/projects/old-archive", MEM("-h-projects-old-archive")], files: { ...scripts, [`${REPO}/devices/BOX.json`]: JSON.stringify({ device_label: "BOX", platform: "darwin", mappings: {} }) } });
    fakes(io2);
    expect((await projectMemory.verify(c2)).find((c) => c.id === "coverage")).toMatchObject({ status: "error", message: expect.stringMatching(/sync is dead: -h-projects-old-archive \(1 outside the default repo roots or denied by name;/) });
  });

  it("fallback, device mapping nothing whose only memory dirs are empty or gone: ok (no project memory to lose), names in details", async () => {
    const EMPTY = MEM("-h-projects-emptyone");
    const { ctx, io } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, "/h/projects/emptyone", EMPTY, MEM("-h-projects-deleted-repo")], files: { ...scripts, [`${REPO}/devices/BOX.json`]: JSON.stringify({ device_label: "BOX", platform: "darwin", mappings: {} }) } });
    fakes(io);
    io.files.delete(`${EMPTY}/MEMORY.md`);
    const cov = (await projectMemory.verify(ctx)).find((c) => c.id === "coverage")!;
    expect(cov).toMatchObject({ status: "ok", message: expect.stringMatching(/^all 0 memory dir\(s\) on this device are mapped — 2 more skipped .*\(1 gone, 1 empty\)$/) });
    expect(cov.details).toHaveLength(2);
  });

  describe("coverage from claude-memory-sync automap's own answer (sync-memory map --check --offline)", () => {
    const cfg = (mappings: Record<string, string>) => ({ [`${REPO}/devices/BOX.json`]: JSON.stringify({ device_label: "BOX", platform: "darwin", mappings }) });
    /** automap.py map --check output: header, a "would add" row per auto-mapped dir, a SKIP-REASON row per unsynced or skipped dir. */
    const answer = (adds: Array<[string, string]>, reasons: Array<[string, string, string]>, mapped = 1) => [
      `device config: ${REPO}/devices/BOX.json`, `already mapped: ${mapped}`,
      ...adds.map(([name, enc]) => `  would add ${name.padEnd(24)} ${MEM(enc)}  [mecp]`),
      ...reasons.map(([enc, code]) => `  skip[${code}] ${enc}  (x)`),
      ...reasons.map(([enc, code, text]) => `SKIP-REASON\t${enc}\t${code}\t${text}`),
      "(dry-run; re-run with --apply to write it)", "",
    ].join("\n");
    async function run(o: { mappings: Record<string, string>; dirs: string[]; stdout: string; code?: number; env?: Record<string, string>; empty?: string[] }) {
      const { ctx, io } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX", ...o.env }, dirs: [...repoDirs, ...o.dirs], files: { ...scripts, ...cfg(o.mappings) } });
      io.on((c, a) => c === "bash" && a[3] === "map", () => ({ code: o.code ?? 0, stdout: o.stdout, stderr: "" }));
      fakes(io);
      for (const e of o.empty ?? []) io.files.delete(`${e}/MEMORY.md`);
      const checks = await projectMemory.verify(ctx);
      return { cov: checks.find((c) => c.id === "coverage")!, io };
    }
    const OUT = "-private-tmp-x", EMPTY = "-h-projects-emptyone";

    it("a dir automap maps through its MeCP gate is synced; its skips are informational with names in details; only the rest warns", async () => {
      const { cov, io } = await run({
        mappings: { mecp: MEM("-h-projects-mecp") }, empty: [MEM(EMPTY)],
        dirs: [MEM("-h-projects-mecp"), MEM("-h-projects-dotfiles"), MEM("-h-projects-scratch"), MEM(OUT), "/h/projects/emptyone", MEM(EMPTY)],
        stdout: answer([["dotfiles", "-h-projects-dotfiles"]], [["-h-projects-scratch", "unknown-repo", "MeCP has no project with repo/slug 'scratch'"], [OUT, "outside", "not under ~/Documents/Claude/projects or ~/projects"], [EMPTY, "empty", "empty memory dir (no files)"]]),
        code: 1,
      });
      expect(cov.status).toBe("warn");
      expect(cov.message).toBe("2 (1 of them by claude-memory-sync automap on each sync run) mapped; these memory dirs are NOT synced: -h-projects-scratch — 2 more skipped by claude-memory-sync automap, not counted (1 empty, 1 outside)");
      expect(cov.details).toEqual([
        "-h-projects-scratch — not synced: unknown-repo: MeCP has no project with repo/slug 'scratch'",
        "-h-projects-emptyone — skipped (empty): empty memory dir (no files)",
        "-private-tmp-x — skipped (outside): not under ~/Documents/Claude/projects or ~/projects",
        "-h-projects-dotfiles — mapped by claude-memory-sync automap as 'dotfiles' on each sync run",
      ]);
      const call = io.calls.find((c) => c.args[3] === "map")!;
      expect(call.args.slice(1)).toEqual(["--device", "BOX", "map", "--check", "--offline"]);   // read-only, offline: never --apply
    });

    it("every unmapped dir auto-mapped or skipped by automap: ok", async () => {
      const { cov } = await run({
        mappings: { mecp: MEM("-h-projects-mecp") },
        dirs: [MEM("-h-projects-mecp"), MEM("-h-projects-dotfiles"), MEM(OUT)],
        stdout: answer([["dotfiles", "-h-projects-dotfiles"]], [[OUT, "outside", "not under ~/projects"]]),
      });
      expect(cov).toMatchObject({ status: "ok", message: "all 2 (1 of them by claude-memory-sync automap on each sync run) memory dir(s) on this device are mapped — 1 more skipped by claude-memory-sync automap, not counted (1 outside)" });
    });

    it("a device mapping nothing: ok when automap itself skips every dir, or maps them; error when anything is left", async () => {
      const skippedOnly = await run({ mappings: {}, dirs: [MEM(OUT)], stdout: answer([], [[OUT, "outside", "not under ~/projects"]], 0) });
      expect(skippedOnly.cov).toMatchObject({ status: "ok", message: expect.stringMatching(/^all 0 memory dir\(s\) on this device are mapped — 1 more skipped by claude-memory-sync automap, not counted \(1 outside\)$/) });
      const autoOnly = await run({ mappings: {}, dirs: [MEM("-h-projects-dotfiles")], stdout: answer([["dotfiles", "-h-projects-dotfiles"]], [], 0) });
      expect(autoOnly.cov.status).toBe("ok");
      for (const [code, text] of [["unknown-repo", "MeCP has no project with repo/slug 'scratch'"], ["name-conflict", "logical name 'scratch' already maps to /x"], ["gate-unavailable", "MeCP gate unavailable; not mapped"], ["some-future-code", "?"]]) {
        const left = await run({ mappings: {}, dirs: [MEM("-h-projects-scratch"), MEM(OUT)], stdout: answer([], [["-h-projects-scratch", code!, text!], [OUT, "outside", "not under ~/projects"]], 0), code: code === "gate-unavailable" ? 3 : 1 });
        expect(left.cov.status, code).toBe("error");
        expect(left.cov.message).toMatch(/^device config maps NOTHING but memory dirs exist — sync is dead: -h-projects-scratch — run bs onboard — 1 more skipped by claude-memory-sync automap/);
        expect(left.cov.details?.[0]).toMatch(/^-h-projects-scratch — not synced: /);
      }
    });

    it("a dir on disk that automap's answer does not mention counts as unsynced", async () => {
      const { cov } = await run({ mappings: { mecp: MEM("-h-projects-mecp") }, dirs: [MEM("-h-projects-mecp"), MEM("-h-projects-scratch")], stdout: answer([], []) });
      expect(cov).toMatchObject({ status: "warn", details: ["-h-projects-scratch — not synced: not in the output of sync-memory map --check --offline"] });
    });

    it("automap calls a lossily encoded project gone: it still counts as unsynced", async () => {
      const { cov } = await run({ mappings: {}, dirs: ["/h/projects/my_repo", MEM("-h-projects-my-repo")], stdout: answer([], [["-h-projects-my-repo", "gone", "no ~/projects/my-repo on this device (nested path or deleted repo)"]], 0) });
      expect(cov.status).toBe("error");
      expect(cov.details).toEqual(["-h-projects-my-repo — not synced: automap calls it gone, but /h/projects/my_repo exists and encodes to the same dir"]);
      const gone = await run({ mappings: {}, dirs: [MEM("-h-projects-my-repo")], stdout: answer([], [["-h-projects-my-repo", "gone", "no ~/projects/my-repo on this device (nested path or deleted repo)"]], 0) });
      expect(gone.cov.status).toBe("ok");
    });

    it("MEMORY_SYNC_AUTOMAP=0: sync runs do not auto-map, so a dir automap would add is not synced", async () => {
      const { cov } = await run({ mappings: { mecp: MEM("-h-projects-mecp") }, env: { MEMORY_SYNC_AUTOMAP: "0" }, dirs: [MEM("-h-projects-mecp"), MEM("-h-projects-dotfiles")], stdout: answer([["dotfiles", "-h-projects-dotfiles"]], []) });
      expect(cov).toMatchObject({ status: "warn", message: expect.stringMatching(/^1 mapped; these memory dirs are NOT synced: -h-projects-dotfiles$/) });
      expect(cov.details?.[0]).toMatch(/MEMORY_SYNC_AUTOMAP=0/);
    });

    it("no usable answer (usage error, missing python, unrecognised output): falls back to the doctor's copy of the rules and says why", async () => {
      for (const [code, stdout] of [[2, ""], [127, ""], [1, "Traceback (most recent call last):\n"]] as const) {
        const { cov } = await run({ mappings: { mecp: MEM("-h-projects-mecp") }, dirs: [MEM("-h-projects-mecp"), MEM("-h-projects-dotfiles"), MEM(OUT)], stdout, code });
        expect(cov.status).toBe("warn");   // the fallback cannot see the MeCP gate: dotfiles still counts
        expect(cov.message).toMatch(new RegExp(`automap's own answer unavailable: sync-memory map --check --offline ${code === 1 ? "printed no plan" : `exited ${code}`}`));
      }
    });

    it("nothing unmapped: automap is not asked", async () => {
      const { cov, io } = await run({ mappings: { mecp: MEM("-h-projects-mecp") }, dirs: [MEM("-h-projects-mecp")], stdout: "" });
      expect(cov).toMatchObject({ status: "ok", message: "all 1 memory dir(s) on this device are mapped" });
      expect(io.calls.some((c) => c.args[3] === "map")).toBe(false);
    });

    it("win32: parses automap's backslashed memory paths", async () => {
      const home = "C:\\Users\\t"; const repo = `${home}\\projects\\claude-memory-sync`; const enc = "-C-Users-t-projects-x"; const mem = `${home}\\.claude\\projects\\${enc}\\memory`;
      const { ctx, io } = await mkCtx({ platform: "win32", home, opts, env: { DEVICE_LABEL: "testbox" }, dirs: [`${repo}\\.git`, `${repo}\\projects\\x`, mem], files: { "C:\\Program Files\\Git\\bin\\bash.exe": "", [`${repo}\\devices\\testbox.json`]: JSON.stringify({ device_label: "testbox", platform: "win32", mappings: {} }), [`${home}\\.claude\\scripts\\memory-auto-sync.mjs`]: "", [`${home}\\.claude\\scripts\\load-mecp-context.mjs`]: "" } });
      io.on((c, a) => c === "git" && a[0] === "--exec-path", () => ({ code: 0, stdout: "C:/Program Files/Git/mingw64/libexec/git-core\n", stderr: "" }));
      io.on((c, a) => c.endsWith("bash.exe") && a[3] === "map", () => ({ code: 0, stdout: `device config: ${repo}\\devices\\testbox.json\r\nalready mapped: 0\r\n  would add x                        ${mem}  [mecp]\r\n`, stderr: "" }));
      io.on((c) => c.endsWith("bash.exe"), () => ({ code: 0, stdout: "", stderr: "" }));
      const cov = (await projectMemory.verify(ctx)).find((c) => c.id === "coverage")!;
      expect(cov).toMatchObject({ status: "ok", details: [`${enc} — mapped by claude-memory-sync automap as 'x' on each sync run`] });
    });
  });

  it("a project whose name encodes lossily (my_repo, my.repo → my-repo) is not gone: its memory still counts", async () => {
    for (const real of ["/h/projects/my_repo", "/h/projects/my.repo"]) {
      for (const [mappings, status] of [[{}, "error"], [{ mecp: MEM("-h-projects-mecp") }, "warn"]] as const) {
        const { ctx, io } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, real, MEM("-h-projects-my-repo")], files: { ...scripts, [`${REPO}/devices/BOX.json`]: JSON.stringify({ device_label: "BOX", platform: "darwin", mappings }) } });
        fakes(io);
        const cov = (await projectMemory.verify(ctx)).find((c) => c.id === "coverage")!;
        expect(cov.status, `${real} with ${Object.keys(mappings).length} mapping(s)`).toBe(status);
        expect(cov.message).toContain("-h-projects-my-repo");
        expect(cov.message).not.toMatch(/\bgone\b/);
      }
    }
  });

  it("automap-deny.txt in the sync repo adds denied names", async () => {
    const { ctx, io } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, MEM("-h-projects-dotfiles")], files: { ...scripts, [`${REPO}/automap-deny.txt`]: "dot*  # no dotfiles\n", [`${REPO}/devices/BOX.json`]: JSON.stringify({ device_label: "BOX", platform: "darwin", mappings: { mecp: MEM("-h-projects-mecp") } }) } });
    fakes(io);
    expect((await projectMemory.verify(ctx)).find((c) => c.id === "coverage")).toMatchObject({ status: "ok", message: expect.stringMatching(/\(1 denied\)$/) });
  });

  it("verify caps the coverage message at a count plus 5 entries; the full list rides in details", async () => {
    const many = Array.from({ length: 12 }, (_, i) => `-h-projects-scratch-${String(i).padStart(2, "0")}`);
    for (const files of [{ ...scripts, [`${REPO}/devices/BOX.json`]: JSON.stringify({ device_label: "BOX", platform: "darwin", mappings: { mecp: MEM("-h-projects-mecp") } }) }, { [`${REPO}/devices/BOX.json`]: "{\"device_label\":\"BOX\",\"platform\":\"darwin\",\"mappings\":{}}\n" }]) {
      const { ctx, io } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, ...many.map(MEM)], files });
      fakes(io);
      const cov = (await projectMemory.verify(ctx)).find((c) => c.id === "coverage")!;
      const shown = many.filter((e) => cov.message.includes(e));
      expect(shown).toEqual(many.slice(0, 5));
      expect(cov.message).toMatch(/\b12\b/);
      expect(cov.message).toMatch(/\+7 more/);
      expect(cov.details).toEqual(many);
    }
  });

  it("verify leaves details off when the unmapped list fits under the cap", async () => {
    const { ctx, io } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, ...memDirs], files: { ...scripts, [`${REPO}/devices/BOX.json`]: JSON.stringify({ device_label: "BOX", platform: "darwin", mappings: { mecp: MEM("-h-projects-mecp") } }) } });
    fakes(io);
    const cov = (await projectMemory.verify(ctx)).find((c) => c.id === "coverage")!;
    expect(cov.message).not.toMatch(/more/);
    expect(cov).not.toHaveProperty("details");
  });

  it("an invalid device config blocks instead of being overwritten", async () => {
    const { ctx } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: repoDirs, files: { ...scripts, [`${REPO}/devices/BOX.json`]: "{nope" } });
    expect(await projectMemory.detect(ctx)).toEqual({ kind: "blocked", reason: "devices/BOX.json is not valid JSON — fix it by hand, then re-run" });
    expect((await projectMemory.verify(ctx)).find((c) => c.id === "device-config")).toMatchObject({ status: "error", message: expect.stringMatching(/not valid JSON/) });
  });

  it("capture: the logical-name memory tree from the device config; nothing when there is no config", async () => {
    const { ctx } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: repoDirs, files: {
      ...scripts,
      [`${REPO}/devices/BOX.json`]: JSON.stringify({ device_label: "BOX", platform: "darwin", mappings: { mecp: MEM("-h-projects-mecp") } }),
      [`${MEM("-h-projects-mecp")}/MEMORY.md`]: "- [x](x.md)\n", [`${MEM("-h-projects-mecp")}/x.md`]: "fact\n",
    } });
    const b = await projectMemory.capture!(ctx);
    expect(b.files.map((f) => f.path)).toEqual(["memory/mecp/MEMORY.md", "memory/mecp/x.md"]);
    const { ctx: nocfg } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: repoDirs, files: scripts });
    expect((await projectMemory.capture!(nocfg)).files).toEqual([]);
  });

  it("detect and verify never write", async () => {
    const { ctx, io } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, ...memDirs], files: scripts });
    fakes(io);
    await projectMemory.detect(ctx); await projectMemory.verify(ctx);
    expect(io.writes).toEqual([]);
  });

  it("documents-repo-root probe order: only the Documents root resolves there; both roots keep ~/projects; neither names the fresh-clone target", async () => {
    const DOCS = "/h/Documents/Claude/projects/claude-memory-sync";
    const docsDirs = [`${DOCS}/.git`, `${DOCS}/projects/mecp`, `${DOCS}/devices`];
    const { ctx: onlyDocs, io: ioDocs } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...docsDirs, ...memDirs], files: scripts });
    fakes(ioDocs);
    const sDocs = await projectMemory.detect(onlyDocs);
    expect(sDocs.kind).toBe("drifted");
    expect(sDocs.details?.[0]).toBe(`no device config for 'BOX' — will build devices/BOX.json`);
    expect((await projectMemory.verify(onlyDocs))[0]).toEqual({ id: "repo", status: "ok", message: "claude-memory-sync repo present" });
    const { ctx: both, io: ioBoth } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: [...repoDirs, ...docsDirs, ...memDirs], files: { ...scripts, [`${REPO}/devices/BOX.json`]: "{\"device_label\":\"BOX\",\"platform\":\"darwin\",\"mappings\":{}}\n" } });
    fakes(ioBoth);
    const sBoth = await projectMemory.detect(both);
    expect(sBoth.details?.join()).toContain("-h-projects-mecp");    // read ~/projects' config + repo, not the Documents copy (which has no BOX.json)
    expect(sBoth.details?.join()).not.toContain("no device config");
    const { ctx: none } = await mkCtx({ opts, env: { DEVICE_LABEL: "BOX" }, dirs: memDirs, files: scripts });
    expect(await projectMemory.detect(none)).toEqual({ kind: "absent", details: [`claude-memory-sync repo absent — will clone to ${REPO}`] });
  });
});
