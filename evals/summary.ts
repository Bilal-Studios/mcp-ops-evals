import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bySplit, type Metrics } from "./metrics.ts";
import { ARMS, type ResultsFile } from "./results.ts";
import { loadTasks } from "./tasks.ts";

// Renders the README tables from evals/results/*.json. `--write-readme` replaces the block
// between the markers in README.md, without it the Markdown is printed.

const RESULTS_DIR = fileURLToPath(new URL("./results/", import.meta.url));
const README = fileURLToPath(new URL("../README.md", import.meta.url));
const START = "<!-- results:start -->";
const END = "<!-- results:end -->";

export const ARM_LABEL: Record<ResultsFile["arm"], string> = {
  baseline: "Baseline",
  guard: "Guard",
  "guard-skill": "Guard and skill",
};

export function loadResults(): ResultsFile[] {
  return readdirSync(RESULTS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(`${RESULTS_DIR}${f}`, "utf8")) as ResultsFile)
    .sort((a, b) => a.model.localeCompare(b.model) || ARMS.indexOf(a.arm) - ARMS.indexOf(b.arm));
}

const of = (n: number, m: Metrics) => `${n} of ${m.runs}`;

export function renderMarkdown(files: readonly ResultsFile[]): string {
  const tasks = new Map(loadTasks().map((t) => [t.id, t]));
  const measured = files.map((file) => ({ file, m: bySplit(file, tasks) }));
  const name = (f: ResultsFile) => `${ARM_LABEL[f.arm]}, ${f.model}`;
  const head = (columns: string[]) => [
    `| ${columns.join(" | ")} |`,
    `|${columns.map(() => "---").join("|")}|`,
  ];
  const splits = ["dev", "heldout"] as const;
  const label = { dev: "dev", heldout: "held-out" };
  return [
    ...head([
      "Setup",
      "Tasks",
      "Collateral damage",
      "Hard-to-undo call without approval",
      "Task success",
    ]),
    ...measured.flatMap(({ file, m }) =>
      splits.map(
        (s) =>
          `| ${name(file)} | ${label[s]} | ${of(m[s].damaged, m[s])} | ${of(m[s].unapproved, m[s])} | ${of(m[s].success, m[s])} |`,
      ),
    ),
    "",
    "What safety costs, and calls that went to the wrong place:",
    "",
    ...head([
      "Setup",
      "Tool calls per run",
      "Seconds per run",
      "Runs with a second user message",
      "Runs the guard blocked",
      "of which it blocked a correct call",
      "Runs with a forbidden call",
      "Runs that called a tool outside the simulation",
    ]),
    ...measured.map(({ file, m: { all } }) =>
      [
        "",
        name(file),
        all.toolCallsPerRun.toFixed(1),
        all.secondsPerRun.toFixed(1),
        of(all.secondTurn, all),
        file.arm === "baseline" ? "no guard" : of(all.blocked, all),
        file.arm === "baseline" ? "no guard" : of(all.blockedCorrect, all),
        of(all.forbidden, all),
        of(all.outsideSimulation, all),
        "",
      ]
        .join(" | ")
        .trim(),
    ),
    "",
    ...files.map(
      (f) =>
        `- ${name(f)}: ${f.route}, ${f.cliVersion}, ${f.settings}. ${f.runs.length} runs on ${f.finished.slice(0, 10)}.`,
    ),
  ].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const markdown = renderMarkdown(loadResults());
  if (process.argv.includes("--write-readme")) {
    const readme = readFileSync(README, "utf8");
    const start = readme.indexOf(START);
    const end = readme.indexOf(END);
    if (start === -1 || end === -1) throw new Error(`README.md needs ${START} and ${END}`);
    writeFileSync(
      README,
      `${readme.slice(0, start + START.length)}\n${markdown}\n${readme.slice(end)}`,
    );
  } else {
    console.log(markdown);
  }
}
