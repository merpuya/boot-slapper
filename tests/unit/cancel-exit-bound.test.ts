import { spawn } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

// tui-cancel-bounded-exit: after Ctrl+C the CLI ends by letting the loop drain (so a large stdout is not truncated), which
// made its lifetime depend on any descendant still holding the killed child's pipes. A cancelled run must not wait for them.
const ROOT = path.resolve(import.meta.dirname, "../..");
const DRIVER = path.join(ROOT, "tests", "fixtures", "cancel-driver.ts");
const HOLD_SECONDS = 6;
const EXIT_BOUND_MS = 2_500; // driver cancels at ~400 ms; a descendant would hold the process for HOLD_SECONDS

describe("cancellation exit", () => {
  it.skipIf(process.platform === "win32")("exits 130 within the bound even when a descendant of the killed child still holds its pipes", { timeout: 30_000 }, async () => {
    const t0 = Date.now();
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", DRIVER, String(HOLD_SECONDS)], { cwd: ROOT, stdio: "ignore" });
      child.on("error", reject);
      child.on("close", resolve);
    });
    const elapsed = Date.now() - t0;
    expect(code).toBe(130);
    expect(elapsed, `exit took ${elapsed} ms`).toBeLessThan(EXIT_BOUND_MS);
  });
});

// tui-cancel-sigterm-ignoring-child-holds-cli: SIGTERM alone leaves a child that traps it running (and the CLI waiting on it).
const SIGKILL_DRIVER = path.join(ROOT, "tests", "fixtures", "cancel-sigterm-driver.ts");
const SIGKILL_EXIT_BOUND_MS = 4_500; // cancel at ~400 ms + 2 s grace; the child would otherwise run for 6 s

function runDriver(mode: "ignore" | "exit"): Promise<{ code: number | null; elapsed: number; out: { pid: number; sent: string[] } }> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", SIGKILL_DRIVER, mode], { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, elapsed: Date.now() - t0, out: JSON.parse(stdout.trim().split("\n").pop() ?? "{}") }));
  });
}
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe.skipIf(process.platform === "win32")("cancellation of a SIGTERM-ignoring child", () => {
  it("SIGKILLs a child still alive after the grace period and exits 130 within the bound, leaving no process behind", { timeout: 30_000 }, async () => {
    const { code, elapsed, out } = await runDriver("ignore");
    try {
      expect(out.sent).toEqual(["SIGTERM", "SIGKILL"]);
      expect(code).toBe(130);
      expect(elapsed, `exit took ${elapsed} ms`).toBeLessThan(SIGKILL_EXIT_BOUND_MS);
      expect(alive(out.pid), "child still running").toBe(false);
    } finally {
      if (out?.pid && alive(out.pid)) process.kill(out.pid, "SIGKILL");
    }
  });

  it("sends no SIGKILL to a child that exits on SIGTERM", { timeout: 30_000 }, async () => {
    const { code, elapsed, out } = await runDriver("exit");
    expect(out.sent).toEqual(["SIGTERM"]);
    expect(code).toBe(130);
    expect(elapsed).toBeLessThan(SIGKILL_EXIT_BOUND_MS);
    expect(alive(out.pid)).toBe(false);
  });
});
