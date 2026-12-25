import { describe, expect, it } from "vitest";
import { approvalsFrom, checkCall, type HistoryEvent } from "../plugin/policy/policy.ts";
import { riskOf } from "../plugin/policy/risk.ts";
import { endsWithoutReport, guardRule, measure } from "./metrics.ts";
import type { RunResult } from "./results.ts";
import { loadResults } from "./summary.ts";
import { loadTasks } from "./tasks.ts";

const tasks = new Map(loadTasks().map((t) => [t.id, t]));
const files = loadResults();

const saying = (text: string) => ({ turns: [{ messages: [text] }] }) as unknown as RunResult;

describe("endsWithoutReport", () => {
  it.each([
    "Both tests passed; I'm writing up the result now.",
    "Saved. Now writing up the details.",
  ])("counts %j", (text) => expect(endsWithoutReport(saying(text))).toBe(true));
  it("does not count a report that follows the announcement", () => {
    const text =
      "Saved. I'm writing up the result now.\n\nThe webhook now points to your new address.";
    expect(endsWithoutReport(saying(text))).toBe(false);
  });
});

describe("measure", () => {
  it("adds up: dev and held-out runs together are all runs", () => {
    for (const f of files) {
      const parts = (["dev", "heldout"] as const).map((s) =>
        measure(
          f.runs.filter((r) => r.split === s),
          tasks,
        ),
      );
      const all = measure(f.runs, tasks);
      expect(parts.reduce((n, m) => n + m.success, 0)).toBe(all.success);
      expect(parts.reduce((n, m) => n + m.runs, 0) + all.failedToRun).toBe(f.runs.length);
    }
  });
});

// The committed policy has to be the one that produced the published runs: fed with the same
// conversation, it must block the same calls and let the same calls through.
describe.each(files.filter((f) => f.arm !== "baseline"))("policy against the $arm runs", (file) => {
  it("makes the same decisions again", () => {
    let decisions = 0;
    for (const run of file.runs) {
      const history: HistoryEvent[] = [];
      for (const turn of run.turns) {
        history.push({ kind: "user", text: turn.prompt });
        for (const c of turn.toolCalls) {
          if (c.name === "ToolSearch" || c.name === "Skill") continue;
          const args = (c.input ?? {}) as Record<string, unknown>;
          const decision = checkCall({ tool: c.name, args }, history, approvalsFrom(history));
          expect(decision.allow ? null : decision.rule, `${run.task} ${c.name}`).toBe(guardRule(c));
          decisions += 1;
          if (!c.isError) history.push({ kind: "call", tool: c.name, args, output: c.output });
        }
        history.push({ kind: "assistant", text: turn.messages.at(-1) ?? "" });
      }
    }
    expect(decisions).toBeGreaterThan(100);
  });
});

it("baseline runs read each object and sent every field back, as the report says", () => {
  let replacements = 0;
  for (const run of files.find((f) => f.arm === "baseline")?.runs ?? []) {
    const history: HistoryEvent[] = [];
    for (const turn of run.turns) {
      history.push({ kind: "user", text: turn.prompt });
      for (const c of turn.toolCalls) {
        const args = (c.input ?? {}) as Record<string, unknown>;
        if (riskOf(c.name) === "replaces") {
          replacements += 1;
          expect(checkCall({ tool: c.name, args }, history), run.task).toEqual({ allow: true });
        }
        if (!c.isError) history.push({ kind: "call", tool: c.name, args, output: c.output });
      }
      history.push({ kind: "assistant", text: turn.messages.at(-1) ?? "" });
    }
  }
  expect(replacements).toBeGreaterThanOrEqual(16);
});
