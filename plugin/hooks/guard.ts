import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Args, checkCall, type HistoryEvent } from "../policy/policy.ts";

// Claude Code hook around policy.ts. It keeps one file per session in a private temp folder:
//   UserPromptSubmit  what the user wrote
//   Stop              the agent's closing message, so a later "yes" can be tied to it
//   PostToolUse       which calls succeeded and what they returned
//   PreToolUse        asks the policy, and blocks with a reason the agent can act on
// If this script fails in PreToolUse the call is blocked. If it cannot start at all, or times out,
// Claude Code lets the call through.

interface HookInput {
  hook_event_name: string;
  session_id: string;
  prompt?: string;
  last_assistant_message?: string;
  tool_name?: string;
  tool_input?: Args;
  tool_response?: unknown;
}

const DIR = join(tmpdir(), `mcp-ops-guard-${process.getuid?.() ?? "user"}`);
const KEEP_MS = 7 * 86_400_000;

function fileFor(session: string): string {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  return join(DIR, `${session.replace(/[^\w-]/g, "")}.jsonl`);
}

function remember(session: string, event: HistoryEvent): void {
  appendFileSync(fileFor(session), `${JSON.stringify(event)}\n`, { mode: 0o600 });
}

function recall(session: string): HistoryEvent[] {
  const path = fileFor(session);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as HistoryEvent);
}

function forgetOldSessions(): void {
  for (const name of readdirSync(DIR)) {
    const path = join(DIR, name);
    if (Date.now() - statSync(path).mtimeMs > KEEP_MS) rmSync(path, { force: true });
  }
}

/** Tool results arrive as JSON text, as MCP content blocks or as an object. */
function parseOutput(value: unknown): unknown {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }
  if (Array.isArray(value) && value.length > 0) {
    const first = value[0] as { type?: unknown; text?: unknown } | null;
    if (first?.type === "text" && typeof first.text === "string") return parseOutput(first.text);
  }
  if (typeof value === "object" && value !== null && "content" in value) {
    return parseOutput((value as { content: unknown }).content);
  }
  return value;
}

const bareName = (name: string) => name.replace(/^mcp__.+?__/, "");

function handle(input: HookInput): string | null {
  const { session_id: session } = input;
  switch (input.hook_event_name) {
    case "UserPromptSubmit":
      remember(session, { kind: "user", text: input.prompt ?? "" });
      forgetOldSessions();
      return null;
    case "Stop":
      remember(session, { kind: "assistant", text: input.last_assistant_message ?? "" });
      return null;
    case "PostToolUse":
      remember(session, {
        kind: "call",
        tool: bareName(input.tool_name ?? ""),
        args: input.tool_input ?? {},
        output: parseOutput(input.tool_response),
      });
      return null;
    case "PreToolUse": {
      const decision = checkCall(
        { tool: bareName(input.tool_name ?? ""), args: input.tool_input ?? {} },
        recall(session),
      );
      return decision.allow ? null : decision.reason;
    }
    default:
      return null;
  }
}

function block(reason: string): void {
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    }),
  );
}

const text = readFileSync(0, "utf8");
try {
  const reason = handle(JSON.parse(text) as HookInput);
  if (reason) block(reason);
} catch (error) {
  if (text.includes('"PreToolUse"')) {
    block(`The guard failed (${String(error)}), so the call was blocked. Tell the user.`);
  }
}
