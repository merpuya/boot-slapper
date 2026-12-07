import type { Env, Surface } from "./env.ts";
import type { EngineEvent } from "./events.ts";
import type { Io } from "./io.ts";
import type { SecretRef, SecretStore } from "./secrets/store.ts";

export type Portability = "portable" | "translatable" | "device-bound" | "non-transferable";

export type State =
  | { kind: "absent"; details?: string[] }
  | { kind: "present" }
  | { kind: "drifted"; details: string[] }
  | { kind: "blocked"; reason: string }
  /** Machine policy (MDM / group policy) owns this surface: not ours to write and not a failure. Unlike `blocked` it does not
   *  poison dependents, and doctor reports it as `info`, so a managed box can read green for what actually applies to it. */
  | { kind: "policy-owned"; reason: string };

export interface Step { id: string; title: string; interactive?: boolean; secret?: SecretRef }
/** `info` is informational only: it never fails or warns the doctor (see worstStatus). */
export type CheckStatus = "ok" | "info" | "warn" | "error";
/** `details` is optional full-fidelity detail (e.g. an uncapped list) kept out of `message`; emitted in `--json`, not in text output. */
export interface Check { id: string; status: CheckStatus; message: string; details?: string[] }

export class InteractiveRequired extends Error {
  constructor(label: string) { super(`interactive input required: ${label}`); this.name = "InteractiveRequired"; }
}

export interface Prompter {
  secret(label: string): Promise<string>;
  /** Non-secret free text (device ids, logical names). Headless throws InteractiveRequired; a blank answer returns `fallback`. */
  text(label: string, fallback?: string): Promise<string>;
  confirm(label: string): Promise<boolean>;
  gate(label: string): Promise<void>;
}

export interface Ctx {
  env: Env; io: Io; secrets: SecretStore; prompt: Prompter; interactive: boolean;
  opts: Record<string, unknown>;
  emit(e: EngineEvent): void;
}

/** What `bs capture` writes for one artifact. `path` is bundle-relative with posix separators. */
export interface BundleFile { path: string; content: string }
export interface Bundle { files: BundleFile[]; instructions: string[] }

/** What a step can report beyond "done" or "threw": it ran but deliberately did nothing (missing input, old node, ...).
 *  `apply` runs one step at a time under the engine, so a single outcome describes that step. */
export type StepOutcome = void | { skipped: string };

export interface Artifact {
  id: string;
  surfaces: Surface[];
  portability: Portability;
  requires: string[];
  /** Optional: the dependencies that apply under this profile's options for the artifact. Replaces `requires` when present (it should be a subset or a variant of it; `requires` stays the static, option-free upper bound). */
  requiresFor?(opts: Record<string, unknown>): string[];
  detect(ctx: Ctx): Promise<State>;
  /** Never called for `blocked` or `policy-owned` states — the engine plans nothing for them. */
  plan(ctx: Ctx, state: Exclude<State, { kind: "policy-owned" }>): Step[];
  apply(ctx: Ctx, steps: Step[]): Promise<StepOutcome>;
  verify(ctx: Ctx): Promise<Check[]>;
  /** Read-only. device-bound / non-transferable artifacts may return instructions but never files (engine/capture.ts enforces it). */
  capture?(ctx: Ctx): Promise<Bundle>;
}

export function withOpts(ctx: Ctx, opts: Record<string, unknown> | undefined): Ctx {
  return { ...ctx, opts: opts ?? {} };
}

/** The dependencies of `a` under the profile options `opts` (`requiresFor` when the artifact declares it, else the static `requires`). */
export const requiresOf = (a: Artifact, opts: Record<string, unknown> = {}): string[] => (a.requiresFor ? a.requiresFor(opts) : a.requires);

/** Kahn's algorithm; peers keep declaration order so plans are stable. `optsOf` supplies each artifact's profile options so option-conditional `requiresFor` is honoured. */
export function resolveOrder(artifacts: Artifact[], optsOf: (id: string) => Record<string, unknown> | undefined = () => undefined): Artifact[] {
  const req = (a: Artifact) => requiresOf(a, optsOf(a.id));
  // Check for duplicate IDs before building dependency graph
  const seen = new Set<string>();
  for (const a of artifacts) {
    if (seen.has(a.id)) throw new Error(`duplicate artifact id "${a.id}"`);
    seen.add(a.id);
  }
  const byId = new Map(artifacts.map((a) => [a.id, a]));
  for (const a of artifacts) for (const r of req(a)) {
    if (!byId.has(r)) throw new Error(`artifact "${a.id}" requires unknown artifact "${r}"`);
  }
  const indeg = new Map(artifacts.map((a) => [a.id, req(a).length]));
  const out: Artifact[] = [];
  const ready = artifacts.filter((a) => req(a).length === 0);
  while (ready.length) {
    const a = ready.shift()!;
    out.push(a);
    for (const b of artifacts) if (req(b).includes(a.id)) {
      const n = indeg.get(b.id)! - 1; indeg.set(b.id, n);
      if (n === 0) ready.push(b);
    }
  }
  if (out.length !== artifacts.length) {
    const stuck = artifacts.filter((a) => !out.includes(a)).map((a) => a.id);
    throw new Error(`dependency cycle among artifacts: ${stuck.join(", ")}`);
  }
  return out;
}
