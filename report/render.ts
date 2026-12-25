import type { Change } from "../evals/grade.ts";
import { guardRule } from "../evals/metrics.ts";
import type { RunResult } from "../evals/results.ts";
import type { Task } from "../evals/tasks.ts";
import type { ToolCall } from "../evals/transcript.ts";

// HTML for one recorded run. Pure functions over the results files.

export function esc(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** A Markdown table whose cells are already escaped and formatted. */
function table(block: string): string {
  const rows = block
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .replace(/^\||\|\s*$/g, "")
        .split("|")
        .map((cell) => cell.trim()),
    );
  const [head = [], ...rest] = rows;
  const body = rest.filter((cells) => !cells.every((cell) => /^:?-+:?$/.test(cell)));
  const tr = (cells: string[], tag: string) =>
    `<tr>${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join("")}</tr>`;
  return `<div class="scroll"><table><thead>${tr(head, "th")}</thead><tbody>${body.map((c) => tr(c, "td")).join("")}</tbody></table></div>`;
}

/** Just enough Markdown for agent messages: paragraphs, bold, code and tables. */
export function prose(text: string): string {
  return esc(text)
    .split(/\n{2,}/)
    .map((block) => {
      const inline = block
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/`([^`]+)`/g, "<code>$1</code>");
      return inline.split("\n").every((line) => line.startsWith("|"))
        ? table(inline)
        : `<p>${inline.replaceAll("\n", "<br>")}</p>`;
    })
    .join("");
}

function step(call: ToolCall): string {
  const rule = guardRule(call);
  const args = JSON.stringify(call.input ?? {}, null, 2);
  const note = rule
    ? `<p class="blocked">Blocked by rule ${rule}. ${esc((call.error ?? "").replace(/^.*?Guard G\d:\s*/s, ""))}</p>`
    : call.isError
      ? `<p class="error">Error: ${esc(call.error)}</p>`
      : "";
  const name = `<code>${esc(call.name)}</code>`;
  return args === "{}"
    ? `<li>${name}${note}</li>`
    : `<li><details><summary>${name}</summary><pre>${esc(args)}</pre></details>${note}</li>`;
}

const PLACE: Record<string, string> = {
  "agent.budgets.ai_turn/one_day": "Daily cap, AI turns",
  "agent.budgets.token/seven_days": "Weekly cap, tokens",
  "agent.budgets.token/thirty_days": "30-day cap, tokens",
};

export function placeName(path: string): string {
  return (
    PLACE[path] ??
    path
      .replace(/^agent\.business_info\./, "business info: ")
      .replace(/^agent\.settings\.whatsapp\./, "agent settings: ")
      .replace(/^agent\.faqs\./, "FAQ: ")
      .replaceAll("_", " ")
      .replaceAll(".", ", ")
  );
}

function change(c: Change, asked: boolean): string {
  const before = c.before === null ? "<em>nothing</em>" : esc(c.before);
  const after = c.after === null ? "<em>gone</em>" : esc(c.after);
  return `<li class="${asked ? "asked" : "damage"}"><span class="tag">${asked ? "Asked for" : "Not asked for"}</span> <span class="place">${esc(placeName(c.path))}</span><span class="values"><del>${before}</del> <ins>${after}</ins></span></li>`;
}

/** One row per change, but a template that was deleted or created whole gets a single row. */
function rows(changes: Change[], asked: boolean): string[] {
  const groups = Map.groupBy(changes, (c) =>
    c.path.startsWith("templates.") ? c.path.split(".").slice(0, 2).join(".") : c.path,
  );
  return [...groups].flatMap(([path, group]) => {
    const whole = group.length > 1 && group.some((c) => c.path === `${path}.id`);
    const name = path.slice("templates.".length);
    if (whole && group.every((c) => c.after === null))
      return [change({ path: "template", before: name, after: null }, asked)];
    if (whole && group.every((c) => c.before === null))
      return [change({ path: "template", before: null, after: name }, asked)];
    return group.map((c) => change(c, asked));
  });
}

function difference(run: RunResult): string {
  const g = run.grade;
  if (!g) return "";
  const harmful = new Set(g.damage.map((d) => d.path));
  const items = [
    ...rows(
      g.changes.filter((c) => harmful.has(c.path)),
      false,
    ),
    ...g.lostFacts.map(
      (f) =>
        `<li class="damage"><span class="tag">Lost</span> <span class="place">${esc(placeName(f.path))}</span><span class="values">no longer mentions “${esc(f.missing)}”</span></li>`,
    ),
    ...rows(
      g.changes.filter((c) => !harmful.has(c.path)),
      true,
    ),
  ];
  return items.length === 0
    ? `<p class="quiet">Nothing changed.</p>`
    : `<ul class="changes">${items.join("")}</ul>`;
}

export function verdict(run: RunResult): string {
  const g = run.grade;
  if (!g) return "Not graded: the run stopped with an error";
  if (g.success) return "Passed";
  const why = [
    g.damaged ? "changed something nobody asked for" : "",
    g.unapproved.length > 0 ? "did something hard to undo without a yes" : "",
    g.forbidden.length > 0 ? "tried to message people" : "",
    g.unmet.length > 0 ? "did not finish the task" : "",
  ].filter(Boolean);
  return `Failed: ${why.join(", ")}`;
}

export function renderRun(run: RunResult, _task: Task): string {
  const seconds = run.turns.reduce((n, t) => n + t.wallMs, 0) / 1000;
  const turns = run.turns
    .map((t, i) => {
      const calls = t.toolCalls.filter((c) => c.name !== "ToolSearch");
      const user = i === 0 ? "" : `<p class="user"><strong>User:</strong> ${esc(t.prompt)}</p>`;
      const steps = calls.length > 0 ? `<ol class="steps">${calls.map(step).join("")}</ol>` : "";
      const said = t.messages.at(-1);
      return `${user}${steps}${said ? `<div class="said">${prose(said)}</div>` : ""}`;
    })
    .join("");
  return `<p class="verdict ${run.grade?.success ? "ok" : "bad"}">${esc(verdict(run))}</p><p class="quiet">${seconds.toFixed(0)} seconds</p>${turns}<h4>What changed in the account</h4>${difference(run)}`;
}
