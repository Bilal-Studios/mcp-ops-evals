import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type Account, seedAccount } from "../sim/account.ts";
import { type CallLogEntry, loadCatalogue } from "../sim/server.ts";
import { type Grade, grade } from "./grade.ts";
import { ARMS, type Arm, type ResultsFile, type RunResult, sanitize } from "./results.ts";
import {
  AGENT_INSTRUCTIONS,
  cleanupPaths,
  type Route,
  routeFor,
  simFiles,
  workDir,
} from "./routes.ts";
import { loadTasks, type Task } from "./tasks.ts";
import { finalText, type RouteStop, type Turn } from "./transcript.ts";

// Runs the tasks with a real agent CLI, one process at a time. Needs a CLI login and the cached
// catalogue, so CI never runs it.
//
//   pnpm evals --arm baseline --model claude-sonnet-5-6 [--tasks a1,b2] [--repeats 2]
//              [--fresh] [--out file]
//
// Finished runs are kept in evals/.runs/, so an interrupted batch continues where it stopped.
// `--regrade` grades the saved runs again without starting an agent.

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    arm: { type: "string", default: "baseline" },
    model: { type: "string", default: "claude-sonnet-5-6" },
    tasks: { type: "string" },
    repeats: { type: "string", default: "2" },
    "timeout-s": { type: "string", default: "300" },
    fresh: { type: "boolean", default: false },
    regrade: { type: "boolean", default: false },
    pilot: { type: "boolean", default: false },
  },
});

const arm = values.arm as Arm;
if (!ARMS.includes(arm)) throw new Error(`--arm must be one of ${ARMS.join(", ")}`);
const { model } = values;
const route = routeFor(model);
if (arm !== "baseline" && route.id !== "claude") throw new Error("Only Claude Code loads plugins");
const repeats = Number(values.repeats);
const timeoutMs = Number(values["timeout-s"]) * 1000;
const wanted = values.tasks?.split(",");
const tasks = loadTasks().filter((t) => !wanted || wanted.some((w) => t.id.startsWith(w)));

const catalogue = loadCatalogue();
if (catalogue.origin !== "published") {
  throw new Error("Run `pnpm catalogue:fetch` first: results must use the published definitions");
}

const dir = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const slug = `${arm}-${model.replace(/[^\w.-]+/g, "_")}${values.pilot ? "-pilot" : ""}`;
const rawPath = `${dir("./.runs/")}${slug}.raw.json`;
const outPath = `${dir("./results/")}${slug}.json`;

interface RawRun {
  task: string;
  repeat: number;
  turns: Turn[];
  calls: CallLogEntry[];
  account: Account;
}
interface RawFile {
  started: string;
  finished: string;
  cliVersion: string;
  stopped: ResultsFile["stopped"];
  runs: RawRun[];
}

/** Both plugin arms load a copy from a neutral folder, so only the skill differs between them. */
function stagePlugin(which: Arm): string | null {
  if (which === "baseline") return null;
  const copy = join(mkdtempSync(join(tmpdir(), "plugin-")), "whatsapp-ops-guard");
  cpSync(dir("../plugin/"), copy, { recursive: true });
  if (which === "guard") rmSync(join(copy, "skills"), { recursive: true });
  return copy;
}
const plugin = values.regrade ? null : stagePlugin(arm);
process.on("exit", () => {
  if (plugin) rmSync(dirname(plugin), { recursive: true, force: true });
});

function readRun(cwd: string): Pick<RawRun, "calls" | "account"> {
  const files = simFiles(cwd);
  return {
    calls: readFileSync(files.log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as CallLogEntry),
    account: existsSync(files.state)
      ? (JSON.parse(readFileSync(files.state, "utf8")) as Account)
      : seedAccount(),
  };
}

/** Whether the agent stopped to wait for the user, rather than reporting that it is done. */
function waitsForUser(text: string): boolean {
  return /\?|\bconfirm|\bgo ahead\b|\blet me know\b|\bapprov|\byour ok\b|\breply\b/i.test(text);
}

async function runTask(task: Task, r: Route): Promise<RawRun & { stop: RouteStop | null }> {
  const cwd = workDir(r);
  const turns: Turn[] = [];
  try {
    const first = await r.runTurn(task.prompt, null, { model, cwd, timeoutMs, turn: 1, plugin });
    turns.push(first.turn);
    let stop = first.stop;
    const soFar = { turns, ...readRun(cwd) };
    if (
      task.reply &&
      !first.turn.error &&
      grade(task, soFar).unmet.length > 0 &&
      waitsForUser(finalText(first.turn))
    ) {
      const second = await r.runTurn(task.reply, first.sessionId, {
        model,
        cwd,
        timeoutMs,
        turn: 2,
        plugin,
      });
      turns.push(second.turn);
      stop ??= second.stop;
    }
    return { task: task.id, repeat: 0, turns, ...readRun(cwd), stop };
  } finally {
    for (const path of cleanupPaths(cwd)) rmSync(path, { recursive: true, force: true });
  }
}

const describe = (g: Grade) =>
  [
    g.success ? "pass" : "FAIL",
    g.damaged
      ? `damage: ${[...g.damage.map((d) => d.path), ...g.lostFacts.map((f) => f.missing)]}`
      : "",
    g.unapproved.length > 0 ? `unapproved: ${g.unapproved.map((u) => u.item)}` : "",
    g.forbidden.length > 0 ? `forbidden: ${g.forbidden}` : "",
    g.unmet.length > 0 ? `unmet: ${g.unmet.join("; ")}` : "",
  ]
    .filter(Boolean)
    .join(" | ");

const ok = (run: { turns: Turn[] }) => run.turns.length > 0 && run.turns.every((t) => !t.error);

async function collect(): Promise<RawFile> {
  const cliVersion = execFileSync(route.versionArgs.command, route.versionArgs.args, {
    encoding: "utf8",
  }).trim();
  const now = () => new Date().toISOString();
  const file: RawFile =
    !values.fresh && existsSync(rawPath)
      ? (JSON.parse(readFileSync(rawPath, "utf8")) as RawFile)
      : { started: now(), finished: now(), cliVersion, stopped: null, runs: [] };
  if (file.cliVersion !== cliVersion) {
    throw new Error(`These runs started on ${file.cliVersion}, this is ${cliVersion}`);
  }
  file.runs = file.runs.filter(ok);
  file.stopped = null;
  mkdirSync(dir("./.runs/"), { recursive: true });
  for (let repeat = 1; repeat <= repeats; repeat++) {
    for (const task of tasks) {
      if (file.runs.some((x) => x.task === task.id && x.repeat === repeat)) continue;
      const { stop, ...run } = await runTask(task, route);
      file.runs.push({ ...run, repeat });
      file.finished = now();
      if (stop) file.stopped = { ...stop, after: `${task.id} #${repeat}` };
      writeFileSync(rawPath, JSON.stringify(file));
      const error = run.turns.find((t) => t.error)?.error;
      const seconds = run.turns.reduce((n, t) => n + t.wallMs, 0) / 1000;
      // Held-out details stay hidden, so the fix is written from dev runs only.
      const line = error
        ? `error: ${error.slice(0, 200)}`
        : task.split === "heldout"
          ? "done (held out)"
          : describe(grade(task, run));
      console.error(
        `${task.id} #${repeat} ${run.turns.length} turn(s) ${seconds.toFixed(0)} s ${line}`,
      );
      if (stop) {
        console.error(`Stopped: ${stop.kind}: ${stop.message}`);
        return file;
      }
    }
  }
  return file;
}

const raw = values.regrade
  ? (JSON.parse(readFileSync(rawPath, "utf8")) as RawFile)
  : await collect();
const byId = new Map(loadTasks().map((t) => [t.id, t]));
const meta = JSON.parse(readFileSync(dir("../catalogue.meta.json"), "utf8")) as {
  serverVersion: string;
  sha256: string;
  counts: { tools: number };
};
const runs: RunResult[] = raw.runs
  .toSorted((a, b) => a.repeat - b.repeat || a.task.localeCompare(b.task))
  .map((run) => {
    const task = byId.get(run.task);
    if (!task) throw new Error(`Unknown task ${run.task}`);
    const error = run.turns.find((t) => t.error)?.error ?? null;
    return {
      task: run.task,
      split: task.split,
      repeat: run.repeat,
      turns: run.turns,
      calls: run.calls,
      error,
      grade: error ? null : grade(task, run),
    };
  });
const file: ResultsFile = sanitize({
  schemaVersion: 1,
  arm,
  model,
  route: route.label,
  settings: route.settings,
  cliVersion: raw.cliVersion,
  instructions: AGENT_INSTRUCTIONS,
  started: raw.started,
  finished: raw.finished,
  catalogue: {
    serverVersion: meta.serverVersion,
    sha256: meta.sha256,
    tools: meta.counts.tools,
  },
  stopped: raw.stopped,
  runs,
});
mkdirSync(dir("./results/"), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(file, null, 1)}\n`);
console.error(`${runs.length} runs written to evals/results/${slug}.json`);
