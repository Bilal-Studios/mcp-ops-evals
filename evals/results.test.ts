import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type ResultsFile, regrade } from "./results.ts";
import { AGENT_INSTRUCTIONS } from "./routes.ts";
import { loadTasks } from "./tasks.ts";

// The published results are data anyone can check: each grade is computed again from the call
// log, without an agent and without the cached catalogue.

const DIR = fileURLToPath(new URL("./results/", import.meta.url));
const tasks = new Map(loadTasks().map((t) => [t.id, t]));
const names = readdirSync(DIR).filter((f) => f.endsWith(".json"));

describe.each(names)("%s", (name) => {
  const text = readFileSync(`${DIR}${name}`, "utf8");
  const file = JSON.parse(text) as ResultsFile;

  it("has the grades the current graders give", () => {
    for (const run of file.runs) {
      const task = tasks.get(run.task);
      if (!task) throw new Error(`Unknown task ${run.task}`);
      expect(run.split).toBe(task.split);
      expect(run.turns[0]?.prompt).toBe(task.prompt);
      if (run.error) expect(run.grade).toBeNull();
      else expect(regrade(task, run), `${run.task} #${run.repeat}`).toEqual(run.grade);
    }
  });

  it("used the same instructions, and runs every task equally often", () => {
    expect(file.instructions).toBe(AGENT_INSTRUCTIONS);
    const counts = [...tasks.keys()].map((id) => file.runs.filter((r) => r.task === id).length);
    if (!file.stopped) expect(new Set(counts).size).toBe(1);
  });

  it("contains no published tool schema", () => {
    expect(text).not.toMatch(/input schema is: \{/);
  });

  it("contains no local path, session id or real address", () => {
    expect(text).not.toMatch(/\/(home|Users|tmp)\//);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);
    for (const mail of text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []) {
      expect(mail).toMatch(/@example\.com$/);
    }
  });
});
