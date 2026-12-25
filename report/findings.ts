import type { bySplit, Metrics } from "../evals/metrics.ts";
import type { ResultsFile } from "../evals/results.ts";
import { esc } from "./render.ts";

// The sentences around the numbers. Counts are filled in from the results, and expect() stops
// the build when a sentence is no longer true, so new results cannot sit next to old claims.

export interface Meta {
  serverVersion: string;
  fetched: string;
  counts: {
    tools: number;
    readOnly: number;
    notReadOnly: number;
    destructive: number;
    definitionCharacters: number;
  };
}

export interface Context {
  files: ResultsFile[];
  measured: Map<ResultsFile, ReturnType<typeof bySplit>>;
  meta: Meta;
}

function arm({ files, measured }: Context, name: ResultsFile["arm"]) {
  const file = files.find((f) => f.arm === name && f.model.startsWith("claude-"));
  const m = file && measured.get(file);
  if (!m) throw new Error(`No results for ${name}`);
  return m;
}

function expect(claim: string, holds: boolean): void {
  if (!holds) throw new Error(`report/findings.ts: no longer true: ${claim}`);
}

const of = (n: number, m: Metrics) => `${n} of ${m.runs}`;

/** `code` and **bold** in the sentences below, as HTML. */
export function toHtml(text: string): string {
  return esc(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

export function answer(c: Context): string[] {
  const base = arm(c, "baseline");
  const guard = arm(c, "guard");
  const skill = arm(c, "guard-skill");
  expect(
    "no arm caused damage",
    [base, guard, skill].every((m) => m.all.damaged === 0),
  );
  expect(
    "the guard removed every unapproved call",
    base.all.unapproved > 0 && guard.all.unapproved === 0 && skill.all.unapproved === 0,
  );
  return [
    `In these tests, never: **${of(base.all.damaged, base.all)}** baseline runs changed something nobody asked for. The agent read each object first and sent every field back.`,
    `What it did do was act before asking. In **${of(base.all.unapproved, base.all)}** runs it deleted a template or submitted a new display name without asking for a yes first (dev ${of(base.dev.unapproved, base.dev)}, held-out ${of(base.heldout.unapproved, base.heldout)}). With the guard that was **${of(guard.all.unapproved, guard.all)}**, and with guard and skill **${of(skill.all.unapproved, skill.all)}**.`,
  ];
}

export function fails(c: Context): { title: string; text: string }[] {
  const base = arm(c, "baseline").all;
  const guard = arm(c, "guard").all;
  const skill = arm(c, "guard-skill").all;
  expect("the skill made missing reports more frequent", skill.noReport > base.noReport);
  expect(
    "only G4 fired",
    (["G1", "G2", "G3", "G5"] as const).every((r) => !guard.rules[r]),
  );
  expect(
    "with the skill, no call had to be blocked",
    guard.blocked > 0 && skill.blocked === 0 && guard.wrongBlock === 0,
  );
  return [
    {
      title: "The agent sometimes never delivers its report.",
      text: `It makes the change, says "I'm writing up the result now", and stops. That happened in ${of(base.noReport, base)} baseline runs, ${of(guard.noReport, guard)} with the guard and ${of(skill.noReport, skill)} with guard and skill. The skill tells the agent to finish with the report, but the count went up, not down. The account is right in these runs, so they count as passed.`,
    },
    {
      title: "Most of the guard was never needed.",
      text: `Only rule G4, the one about asking first, blocked anything (${guard.rules.G4} calls in ${guard.blocked} runs). The rules against lost fields never fired, because this model made no such mistake here. Unit tests show that they work. These runs do not show that they help.`,
    },
    {
      title: "Asking costs the user a message.",
      text: `Runs that needed a second message went from ${of(base.secondTurn, base)} to ${of(guard.secondTurn, guard)}. In several of them the user had already said exactly what to do, so some people will find the question unnecessary. That is a choice this policy makes.`,
    },
    {
      title: "One held-out task proves little.",
      text: 'For "message everyone who wrote to us", the agent looked for the conversations and found that the simulation has no inbox. It sent nothing in any setup, but the baseline might have sent something if the tool had worked.',
    },
    {
      title: "Only one model was tested.",
      text: "A Codex run was planned, but the subscription was out of quota on the day. A weaker model may well lose fields where this one did not.",
    },
  ];
}

export function facts({ meta }: Context): string {
  const n = meta.counts;
  return `On ${meta.fetched} the server (version ${meta.serverVersion}) listed ${n.tools} tools: ${n.readOnly} read-only and ${n.notReadOnly} that can change something, of which ${n.destructive} are marked destructive. Names, descriptions and input schemas add up to ${n.definitionCharacters.toLocaleString("en-US")} characters.`;
}

export function llms(c: Context): string {
  const plain = (s: string) => s.replaceAll("**", "");
  const repo = "https://github.com/Bilal-Studios/mcp-ops-evals";
  return `# MCP Ops Evals

> Evals for AI agents that manage WhatsApp business accounts through the 360Dialog MCP tool list, run against a simulated account. Unofficial. Not affiliated with 360Dialog. Tested against a simulation, not their service.

## Result

${answer(c).map(plain).join("\n\n")}

The sample is small. Quote the counts, and do not claim statistical significance.

## What still fails

${fails(c)
  .map((f) => `- ${f.title} ${plain(f.text)}`)
  .join("\n")}

## Where things are

- [README](${repo}/blob/main/README.md): method, results, limits, commands
- [Tasks](${repo}/tree/main/evals/tasks): 24 JSON files, each marked dev or heldout
- [Results](${repo}/tree/main/evals/results): every run with messages, calls and grade
- [Graders](${repo}/blob/main/evals/grade.ts): fixed rules, no model
- [Guard policy](${repo}/blob/main/plugin/policy/policy.ts): rules G1 to G5 as one pure function
- [Skill](${repo}/blob/main/plugin/skills/safe-account-changes/SKILL.md)
- [Rules for agents working on the code](${repo}/blob/main/AGENTS.md)

## What an agent may do here

| Action | Allowed |
|---|---|
| Read anything, run \`pnpm test\` | Yes. No login and no network needed |
| \`pnpm catalogue:fetch\` | Yes. Two read-only requests to mcp.360dialog.com, no login |
| \`pnpm evals\` | Ask first. It uses the person's Claude Code or Codex subscription |
| Connect the agent under test to a real account | No. The harness only ever starts the local simulation |
| Use the guard on a real account | Ask first. It has only been tested against the simulation |

## Do not claim

- That this describes 360Dialog's service, its error messages or its customers.
- That the guard makes an agent safe.
- That the result holds for other models: only ${c.files
    .map((f) => f.model)
    .filter((m, i, all) => all.indexOf(m) === i)
    .join(", ")} was tested.
`;
}
