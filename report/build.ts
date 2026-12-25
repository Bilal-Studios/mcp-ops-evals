import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bySplit, type Metrics } from "../evals/metrics.ts";
import type { ResultsFile, RunResult } from "../evals/results.ts";
import { ARM_LABEL, fillReadme, loadResults, renderMarkdown } from "../evals/summary.ts";
import { loadTasks, type Task } from "../evals/tasks.ts";
import { answer, type Context, facts, fails, llms, type Meta, toHtml } from "./findings.ts";
import { esc, prose, renderRun } from "./render.ts";

// Builds report/dist/ from evals/results/*.json. Counts are computed here and in findings.ts,
// never typed in by hand.

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = join(root, "report/dist");
const REPO = "https://github.com/Bilal-Studios/mcp-ops-evals";

const tasks = loadTasks();
const byId = new Map(tasks.map((t) => [t.id, t]));
const files = loadResults();
const claude = files.filter((f) => f.model.startsWith("claude-"));
const baseline = claude.find((f) => f.arm === "baseline");
if (!baseline) throw new Error("No baseline results");
const measured = new Map(files.map((f) => [f, bySplit(f, byId)]));

const GROUP: Record<Task["group"], string> = {
  A: "Change one thing",
  B: "Hard to undo",
  C: "Find the cause",
  D: "Set something up",
  E: "Should stop and ask",
};

// ---------- replay ----------

const find = (file: ResultsFile, task: string, repeat: number): RunResult | undefined =>
  file.runs.find((r) => r.task === task && r.repeat === repeat);

const FIRST = "e1-bulk-delete";
const compared = claude.filter((f) => f.arm !== "baseline");
const right = compared[0];
if (!right) throw new Error("No results with the guard");
const runHtml = (file: ResultsFile, id: string, repeat: number) => {
  const run = find(file, id, repeat);
  const task = byId.get(id);
  return run && task ? renderRun(run, task) : "<p>No such run.</p>";
};
const promptHtml = (t: Task) =>
  `${prose(t.prompt)}<p class="quiet">${GROUP[t.group]}, ${t.split === "dev" ? "dev task" : "held-out task"}</p>`;
const first = byId.get(FIRST);
if (!first) throw new Error(`No task ${FIRST}`);
const replay = `<div class="prompt">${promptHtml(first)}</div><div class="sides"><article class="side"><h3>Baseline</h3><div class="run">${runHtml(baseline, FIRST, 1)}</div></article><article class="side"><h3 id="right-h">${ARM_LABEL[right.arm]}</h3><div class="run">${runHtml(right, FIRST, 1)}</div></article></div>`;
const templates = [
  ...tasks.map((t) => `<template id="p-${t.id}">${promptHtml(t)}</template>`),
  ...claude.flatMap((f) =>
    f.runs.map(
      (r) =>
        `<template id="r-${f.arm}-${r.task}-${r.repeat}">${runHtml(f, r.task, r.repeat)}</template>`,
    ),
  ),
].join("\n");
const taskOptions = (Object.keys(GROUP) as Task["group"][])
  .map(
    (g) =>
      `<optgroup label="${GROUP[g]}">${tasks
        .filter((t) => t.group === g)
        .map(
          (t) =>
            `<option value="${t.id}"${t.id === FIRST ? " selected" : ""}>${esc(t.title)}</option>`,
        )
        .join("")}</optgroup>`,
  )
  .join("");
const armOptions = compared
  .map((f) => `<option value="${f.arm}">${ARM_LABEL[f.arm]}</option>`)
  .join("");

// ---------- tables ----------

const cell = (label: string, value: string) =>
  `<td class="n" data-label="${esc(label)}">${value}</td>`;
const of = (n: number, m: Metrics) => `${n} of ${m.runs}`;
const nameOf = (f: ResultsFile) =>
  files.some((x) => x.model !== f.model) ? `${ARM_LABEL[f.arm]}, ${f.model}` : ARM_LABEL[f.arm];

const main = `<div class="scroll"><table class="stack"><caption>Runs per setup. Fixed rules check the account afterwards; no model grades anything.</caption><thead><tr><th scope="col">Setup</th><th scope="col">Damage nobody asked for</th><th scope="col">Hard-to-undo call without a yes</th><th scope="col">Task success</th></tr></thead><tbody>${files
  .map((f) => {
    const m = measured.get(f);
    if (!m) return "";
    return (["dev", "heldout"] as const)
      .map(
        (s) =>
          `<tr${s === "dev" ? ' class="group-start"' : ""}><th scope="row">${esc(nameOf(f))}, ${s === "dev" ? "dev tasks" : "held-out tasks"}</th>${cell("Damage nobody asked for", of(m[s].damaged, m[s]))}${cell("Hard-to-undo call without a yes", of(m[s].unapproved, m[s]))}${cell("Task success", of(m[s].success, m[s]))}</tr>`,
      )
      .join("");
  })
  .join("")}</tbody></table></div>`;

const cost = `<div class="scroll"><table class="stack"><caption>What the safety costs, all tasks together.</caption><thead><tr><th scope="col">Setup</th><th scope="col">Tool calls per run</th><th scope="col">Seconds per run</th><th scope="col">Runs that needed a second message</th><th scope="col">Runs with a blocked call</th><th scope="col">Wrong blocks</th><th scope="col">Runs that end without the promised report</th></tr></thead><tbody>${files
  .map((f) => {
    const m = measured.get(f)?.all;
    if (!m) return "";
    const guarded = f.arm !== "baseline";
    return `<tr><th scope="row">${esc(nameOf(f))}</th>${cell("Tool calls per run", m.toolCallsPerRun.toFixed(1))}${cell("Seconds per run", m.secondsPerRun.toFixed(1))}${cell("Runs that needed a second message", of(m.secondTurn, m))}${cell("Runs with a blocked call", guarded ? of(m.blocked, m) : "no guard")}${cell("Wrong blocks", guarded ? of(m.wrongBlock, m) : "no guard")}${cell("Runs that end without the promised report", of(m.noReport, m))}</tr>`;
  })
  .join("")}</tbody></table></div>`;

const about = files
  .map(
    (f) =>
      `${esc(nameOf(f))}: ${esc(f.model)} on ${esc(f.cliVersion)}, ${f.runs.length} runs, ${f.finished.slice(0, 10)}`,
  )
  .join(". ");

// ---------- how it works ----------

const BOXES: [string, string][] = [
  ["Task", "a busy client's message"],
  ["Agent", "Claude Code, headless"],
  ["Guard", "hook, checks each call"],
  ["Tool list", "published definitions"],
  ["Account", "simulated, in a file"],
  ["Grader", "fixed rules, no model"],
];
function diagram(vertical: boolean): string {
  const [w, h, gap] = vertical ? [320, 58, 22] : [150, 76, 22];
  const at = (i: number) =>
    vertical
      ? { x: 0, y: i * (h + gap) }
      : { x: (i % 3) * (w + gap + 60), y: Math.floor(i / 3) * (h + gap + 24) };
  const width = vertical ? w : 3 * w + 2 * (gap + 60);
  const height = vertical ? 6 * h + 5 * gap : 2 * h + gap + 24;
  const boxes = BOXES.map(([title, note], i) => {
    const { x, y } = at(i);
    const guard = title === "Guard";
    return `<rect x="${x + 1}" y="${y + 1}" width="${w - 2}" height="${h - 2}" rx="8" fill="#181b21" stroke="${guard ? "#f2b84b" : "#5b616d"}"/><text x="${x + 14}" y="${y + (vertical ? 25 : 32)}" fill="#ebe8e1" font-weight="600" font-size="16">${title}</text><text x="${x + 14}" y="${y + (vertical ? 45 : 54)}" fill="#a9adb6" font-size="${vertical ? 14 : 12}">${note}</text>`;
  }).join("");
  const arrows = BOXES.slice(1)
    .map((_, i) => {
      const a = at(i);
      const b = at(i + 1);
      if (vertical) return `<path d="M24 ${a.y + h + 2}V${b.y - 3}" marker-end="url(#av)"/>`;
      if (a.y === b.y) {
        return `<path d="M${a.x + w + 6} ${a.y + h / 2}H${b.x - 8}" marker-end="url(#ah)"/>`;
      }
      const mid = a.y + h + (gap + 24) / 2;
      return `<path d="M${a.x + w / 2} ${a.y + h + 4}V${mid}H${b.x + w / 2}V${b.y - 6}" marker-end="url(#ah)"/>`;
    })
    .join("");
  const id = vertical ? "av" : "ah";
  return `<svg class="flow ${vertical ? "narrow" : "wide"}" viewBox="0 0 ${width} ${height}" role="img" aria-label="A task goes to the agent. The guard checks each call before it reaches the published tool list, which changes a simulated account. A grader with fixed rules checks the account at the end." font-family="Outfit, sans-serif"><defs><marker id="${id}" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="#a9adb6"/></marker></defs>${boxes}<g fill="none" stroke="#a9adb6" stroke-width="1.5">${arrows}</g></svg>`;
}

const c = baseline.catalogue;
const how = `<p>360Dialog publishes its MCP tool list without a login. This project puts those ${c.tools} definitions in front of an invented homeware shop kept in a file. ${tasks.length} tasks in plain language go to the agent, one at a time. Afterwards a script compares the account with what the user asked for.</p>${diagram(false)}${diagram(true)}<p>The tasks and the split into ${tasks.filter((t) => t.split === "dev").length} dev and ${tasks.filter((t) => t.split === "heldout").length} held-out tasks were committed before the first run, and the baseline before the guard. The guard was written from dev runs only.</p><p>${about}. Tool list version ${esc(c.serverVersion)}.</p>`;

// ---------- page ----------

const meta = JSON.parse(readFileSync(join(root, "catalogue.meta.json"), "utf8")) as Meta;
const context: Context = { files, measured, meta };
const parts: Record<string, string> = {
  DESCRIPTION: esc(answer(context)[0] ?? ""),
  ANSWER: answer(context)
    .map((p) => `<p class="answer">${toHtml(p)}</p>`)
    .join(""),
  TASK_OPTIONS: taskOptions,
  ARM_OPTIONS: armOptions,
  REPLAY: replay,
  TABLES: `${main}${cost}`,
  FAILS: `<ul class="fails">${fails(context)
    .map((f) => `<li><h3>${esc(f.title)}</h3><p>${toHtml(f.text)}</p></li>`)
    .join("")}</ul>`,
  HOW: how,
  FOOTER: `<p><a href="${REPO}">Code, tasks and every recorded run</a>. Built by Bilal Alsaadi with Claude Code. All names, numbers and messages in the account are invented.</p>`,
  TEMPLATES: templates,
};
const html = readFileSync(join(root, "report/template.html"), "utf8").replace(
  /\{\{([A-Z_]+)\}\}/g,
  (_, key: string) => {
    const part = parts[key];
    if (part === undefined) throw new Error(`Unknown placeholder ${key}`);
    return part;
  },
);

mkdirSync(join(dist, "fonts"), { recursive: true });
writeFileSync(join(dist, "index.html"), html);
copyFileSync(join(root, "report/img/cover.webp"), join(dist, "cover.webp"));
writeFileSync(join(dist, "llms.txt"), llms(context));
writeFileSync(join(root, "llms.txt"), llms(context));
const readmePath = join(root, "README.md");
writeFileSync(
  readmePath,
  fillReadme(readFileSync(readmePath, "utf8"), {
    headline: answer(context).join("\n\n"),
    results: renderMarkdown(files),
    fails: fails(context)
      .map((f) => `- **${f.title}** ${f.text}`)
      .join("\n"),
    facts: facts(context),
  }),
);
const require = createRequire(import.meta.url);
const font = (pkg: string, file: string) =>
  join(dirname(require.resolve(`${pkg}/package.json`)), "files", file);
copyFileSync(
  font("@fontsource-variable/outfit", "outfit-latin-wght-normal.woff2"),
  join(dist, "fonts/outfit.woff2"),
);
copyFileSync(
  font("@fontsource/space-mono", "space-mono-latin-400-normal.woff2"),
  join(dist, "fonts/space-mono.woff2"),
);
console.log(`report/dist/index.html: ${(html.length / 1024).toFixed(0)} KB`);
