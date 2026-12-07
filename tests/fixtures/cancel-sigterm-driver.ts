// Cancels an exec whose child either ignores SIGTERM ("ignore") or exits on it ("exit"). Prints one JSON line on stdout:
// the child's pid and every signal RealIo sent it, then exits 130 once the exec has resolved (as the cancelled CLI does).
import { ChildProcess } from "node:child_process";
import { RealIo } from "../../src/engine/io.ts";

const mode = process.argv[2] ?? "ignore";
const sent: string[] = [];
let pid: number | undefined;
const realKill = ChildProcess.prototype.kill;
ChildProcess.prototype.kill = function (this: ChildProcess, sig?: NodeJS.Signals | number) {
  pid = this.pid;
  sent.push(String(sig ?? "SIGTERM"));
  return realKill.call(this, sig);
};

// `exec` keeps the TERM-ignoring shell and its sleep one process, so SIGKILL leaves nothing behind.
const script = mode === "ignore" ? `trap '' TERM; exec sleep 6` : `exec sleep 6`;
const io = new RealIo();
const pending = io.exec("sh", ["-c", script]);
setTimeout(() => {
  io.killLive();
  pending.then(() => {
    console.log(JSON.stringify({ pid, sent }));
    process.exitCode = 130;
  });
}, 400);
