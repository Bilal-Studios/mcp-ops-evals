import { homedir } from "node:os";
import { seedAccount } from "../sim/account.ts";
import { FALLBACK_TOOLS } from "../sim/fallback-tools.ts";
import { type CallLogEntry, Simulation } from "../sim/server.ts";
import { type Grade, grade } from "./grade.ts";
import type { Task } from "./tasks.ts";
import type { Turn } from "./transcript.ts";

// The shape of evals/results/*.json, and the checks that let anyone re-derive the grades.

export const ARMS = ["baseline", "guard", "guard-skill"] as const;
export type Arm = (typeof ARMS)[number];

export interface RunResult {
  task: string;
  split: Task["split"];
  repeat: number;
  turns: Turn[];
  calls: CallLogEntry[];
  /** Set when the CLI failed. Such a run is not graded and not counted. */
  error: string | null;
  grade: Grade | null;
}

export interface ResultsFile {
  schemaVersion: 1;
  arm: Arm;
  model: string;
  route: string;
  settings: string;
  cliVersion: string;
  instructions: string;
  started: string;
  finished: string;
  catalogue: { serverVersion: string; sha256: string; tools: number };
  stopped: { kind: string; message: string; after: string } | null;
  runs: RunResult[];
}

/**
 * Rebuilds the final account by repeating the logged calls. Because the simulation is
 * deterministic, a published result can be re-graded from its call log alone.
 */
export function replay(calls: readonly CallLogEntry[]) {
  const sim = new Simulation(
    { origin: "fallback", instructions: "", tools: FALLBACK_TOOLS },
    seedAccount(),
  );
  for (const call of calls) {
    if (call.outcome !== "ok") continue;
    const { entry } = sim.call(call.tool, call.args);
    if (entry.outcome !== "ok") {
      throw new Error(`Replay of ${call.tool} failed: ${entry.message ?? "unknown"}`);
    }
  }
  return sim.account;
}

export function regrade(task: Task, run: Pick<RunResult, "turns" | "calls">): Grade {
  return grade(task, { turns: run.turns, calls: run.calls, account: replay(run.calls) });
}

/** Removes local paths, session ids and any address that is not example.com. */
export function sanitize<T>(value: T): T {
  const clean = (text: string) =>
    text
      .replaceAll(homedir(), "~")
      // After a failed call the CLI adds the tool's schema, with 360Dialog's descriptions in it.
      .replace(/(The input schema is: )\{.*\}(?=\n|$)/g, "$1[removed]")
      .replace(/\/(?:home|Users|tmp|var|private|run)\/[^\s"'`)]+/g, "[path]")
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "[id]")
      .replace(/[\w.+-]+@(?!example\.com\b)[\w-]+(?:\.[\w-]+)+/g, "[email]");
  const visit = (v: unknown): unknown => {
    if (typeof v === "string") return clean(v);
    if (Array.isArray(v)) return v.map(visit);
    if (typeof v === "object" && v !== null) {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, visit(x)]));
    }
    return v;
  };
  return visit(value) as T;
}
