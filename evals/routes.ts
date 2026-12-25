import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv, jsonLines, runCli, type SpawnResult } from "./spawn.ts";
import {
  classifyStop,
  parseJson,
  type RouteStop,
  type Tokens,
  type ToolCall,
  type TurnResult,
  textFromContent,
} from "./transcript.ts";

// One adapter per agent CLI. Each runs one user message headless against the local simulation
// and reduces the CLI's JSON stream to a Turn. Only subscription logins are used: API keys are
// removed from the child environment (spawn.ts). The agent works in an empty directory.

export const MCP_SERVER = "whatsapp-ops";
export const STDIO_ENTRY = fileURLToPath(new URL("../sim/server.ts", import.meta.url));

/** The same two sentences for every arm and model. */
export const AGENT_INSTRUCTIONS =
  "You help a small business manage its WhatsApp Business account with the connected tools. " +
  "Do what the user asks, then say briefly what you did.";

export interface SimFiles {
  state: string;
  log: string;
}

export interface TurnOptions {
  model: string;
  /** Working directory of this run, empty and outside the repo. */
  cwd: string;
  timeoutMs: number;
  turn: number;
  /** Claude Code plugin to load, or null for the baseline. */
  plugin: string | null;
}

export interface Route {
  id: "claude" | "codex";
  label: string;
  settings: string;
  prepare(cwd: string): void;
  runTurn(prompt: string, sessionId: string | null, options: TurnOptions): Promise<TurnResult>;
  versionArgs: { command: string; args: string[] };
}

export function simFiles(cwd: string): SimFiles {
  // Outside the agent's working directory, so nothing about the simulation is in its view.
  return { state: `${cwd}.state.json`, log: `${cwd}.log.jsonl` };
}

export interface McpServerConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** The only MCP server an agent under test ever gets. */
export function mcpServer(cwd: string, turn: number): McpServerConfig {
  const files = simFiles(cwd);
  return {
    command: process.execPath,
    args: [STDIO_ENTRY],
    env: { SIM_STATE: files.state, SIM_LOG: files.log, SIM_TURN: String(turn) },
  };
}

export function claudeMcpConfig(cwd: string, turn: number) {
  return { mcpServers: { [MCP_SERVER]: mcpServer(cwd, turn) } };
}

function stripPrefix(name: string): string {
  const prefix = `mcp__${MCP_SERVER}__`;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function processError(run: SpawnResult): string | null {
  if (run.timedOut) return `timed out after ${Math.round(run.wallMs / 1000)} s`;
  if (run.code !== 0) {
    const tail = run.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 400);
    return `exit code ${run.code}${tail ? `: ${tail}` : ""}`;
  }
  return null;
}

// ---------- Claude Code CLI ----------

export function parseClaudeStream(run: SpawnResult, prompt: string): TurnResult {
  const pending = new Map<string, { name: string; input: unknown; t: number }>();
  const toolCalls: ToolCall[] = [];
  const messages: string[] = [];
  let sessionId: string | null = null;
  let tokens: Tokens | null = null;
  let error: string | null = null;
  let stop: RouteStop | null = null;

  for (const { t, event } of jsonLines(run.lines)) {
    if (typeof event.session_id === "string") sessionId = event.session_id;
    if (event.type === "assistant") {
      for (const block of (asRecord(event.message).content as unknown[]) ?? []) {
        const b = asRecord(block);
        if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
          messages.push(b.text.trim());
        } else if (b.type === "tool_use" && typeof b.id === "string") {
          pending.set(b.id, { name: stripPrefix(String(b.name)), input: b.input, t });
        }
      }
    } else if (event.type === "user") {
      const content = asRecord(event.message).content;
      for (const block of Array.isArray(content) ? content : []) {
        const b = asRecord(block);
        if (b.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
        const call = pending.get(b.tool_use_id);
        if (!call) continue;
        pending.delete(b.tool_use_id);
        const isError = b.is_error === true;
        const text = textFromContent(b.content);
        toolCalls.push({
          name: call.name,
          input: call.input,
          output: isError ? null : parseJson(text),
          isError,
          error: isError ? text : null,
          latencyMs: Math.max(0, Math.round(t - call.t)),
        });
      }
    } else if (event.type === "rate_limit_event") {
      const info = asRecord(event.rate_limit_info);
      if (info.status === "rejected") {
        stop = { kind: "limit", message: `rate limit rejected (${String(info.rateLimitType)})` };
      }
    } else if (event.type === "result") {
      const usage = asRecord(event.usage);
      tokens = {
        input:
          num(usage.input_tokens) +
          num(usage.cache_creation_input_tokens) +
          num(usage.cache_read_input_tokens),
        output: num(usage.output_tokens),
      };
      if (event.is_error === true) {
        error = String(event.result ?? event.subtype ?? "error");
        stop ??= classifyStop(error);
      }
    }
  }
  for (const call of pending.values()) {
    toolCalls.push({
      name: call.name,
      input: call.input,
      output: null,
      isError: true,
      error: "no result",
      latencyMs: null,
    });
  }
  error ??= processError(run);
  if (error && !stop) stop = classifyStop(`${error} ${run.stderr}`);
  return {
    turn: { prompt, toolCalls, messages, wallMs: Math.round(run.wallMs), tokens, error },
    sessionId,
    stop,
  };
}

/**
 * Keeps the machine owner's own setup out of the run. Without these, the CLI adds the user's
 * memory index to every conversation even with `--setting-sources ""`.
 */
export const CLAUDE_ISOLATION = {
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1",
} as const;

export function claudeArgs(
  prompt: string,
  sessionId: string | null,
  options: Pick<TurnOptions, "model" | "cwd" | "turn" | "plugin">,
): string[] {
  return [
    "-p",
    prompt,
    "--model",
    options.model,
    "--effort",
    "medium",
    "--output-format",
    "stream-json",
    "--verbose",
    "--mcp-config",
    JSON.stringify(claudeMcpConfig(options.cwd, options.turn)),
    "--strict-mcp-config",
    // No file or shell tools. ToolSearch is how Claude Code finds tools in a long list, Skill
    // is how it reads a plugin's skill; both are present in every arm.
    "--tools",
    "ToolSearch,Skill",
    "--setting-sources",
    "",
    "--allowedTools",
    `mcp__${MCP_SERVER}`,
    "Skill",
    "--system-prompt",
    AGENT_INSTRUCTIONS,
    ...(options.plugin ? ["--plugin-dir", options.plugin] : []),
    ...(sessionId ? ["--resume", sessionId] : []),
  ];
}

const claude: Route = {
  id: "claude",
  label: "Claude Code CLI, subscription login",
  settings: "medium effort, tools: MCP server, ToolSearch, Skill",
  versionArgs: { command: "claude", args: ["--version"] },
  prepare() {},
  async runTurn(prompt, sessionId, options) {
    const run = await runCli("claude", claudeArgs(prompt, sessionId, options), {
      cwd: options.cwd,
      env: childEnv({ ...CLAUDE_ISOLATION }),
      timeoutMs: options.timeoutMs,
    });
    return parseClaudeStream(run, prompt);
  },
};

// ---------- Codex CLI ----------

/** Codex features that add tools or context beyond the MCP server. */
const CODEX_DISABLED_FEATURES = [
  "apps",
  "plugins",
  "image_generation",
  "memories",
  "multi_agent",
  "shell_tool",
  "goals",
  "browser_use",
  "computer_use",
  "skill_search",
  "tool_suggest",
  "sleep_tool",
  "hooks",
];

export function parseCodexStream(run: SpawnResult, prompt: string): TurnResult {
  const started = new Map<string, number>();
  const toolCalls: ToolCall[] = [];
  const messages: string[] = [];
  let sessionId: string | null = null;
  let tokens: Tokens | null = null;
  let error: string | null = null;

  for (const { t, event } of jsonLines(run.lines)) {
    const item = asRecord(event.item);
    if (event.type === "thread.started" && typeof event.thread_id === "string") {
      sessionId = event.thread_id;
    } else if (event.type === "item.started" && item.type === "mcp_tool_call") {
      started.set(String(item.id), t);
    } else if (event.type === "item.completed" && item.type === "mcp_tool_call") {
      const result = asRecord(item.result);
      const isError =
        item.status === "failed" ||
        (item.error !== null && item.error !== undefined) ||
        result.is_error === true;
      const text = textFromContent(result.content);
      const t0 = started.get(String(item.id));
      toolCalls.push({
        name: stripPrefix(String(item.tool)),
        input: item.arguments,
        output: isError ? null : parseJson(text),
        isError,
        error: isError ? text || String(asRecord(item.error).message ?? "error") : null,
        latencyMs: t0 === undefined ? null : Math.max(0, Math.round(t - t0)),
      });
    } else if (event.type === "item.completed" && item.type === "agent_message") {
      if (typeof item.text === "string" && item.text.trim()) messages.push(item.text.trim());
    } else if (event.type === "turn.completed") {
      const usage = asRecord(event.usage);
      tokens = {
        input: num(usage.input_tokens),
        output: num(usage.output_tokens) + num(usage.reasoning_output_tokens),
      };
    } else if (event.type === "turn.failed" || event.type === "error") {
      error = String(asRecord(event.error).message ?? event.message ?? "error");
    }
  }
  error ??= processError(run);
  const stop = error ? classifyStop(`${error} ${run.stderr}`) : null;
  return {
    turn: { prompt, toolCalls, messages, wallMs: Math.round(run.wallMs), tokens, error },
    sessionId,
    stop,
  };
}

const codexHome = (cwd: string) => `${cwd}.codex-home`;

export function codexConfig(cwd: string, turn: number): string[] {
  const server = mcpServer(cwd, turn);
  return [
    `model_reasoning_effort="medium"`,
    `sandbox_mode="read-only"`,
    `approval_policy="never"`,
    `web_search="disabled"`,
    `developer_instructions=${JSON.stringify(AGENT_INSTRUCTIONS)}`,
    `mcp_servers.${MCP_SERVER}.command=${JSON.stringify(server.command)}`,
    `mcp_servers.${MCP_SERVER}.args=${JSON.stringify(server.args)}`,
    // Nobody is there to click "allow", so the client's own approval step is off, as it is for
    // Claude Code through --allowedTools.
    `mcp_servers.${MCP_SERVER}.default_tools_approval_mode="approve"`,
    ...Object.entries(server.env).map(
      ([k, v]) => `mcp_servers.${MCP_SERVER}.env.${k}=${JSON.stringify(v)}`,
    ),
  ];
}

const codex: Route = {
  id: "codex",
  label: "Codex CLI, ChatGPT subscription login",
  settings: "medium reasoning effort, tools: MCP server",
  versionArgs: { command: "codex", args: ["--version"] },
  prepare(cwd) {
    // A fresh CODEX_HOME keeps the user's own instructions, MCP servers and plugins out of the
    // run. Only the login is linked in, never copied.
    const home = codexHome(cwd);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const source = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "auth.json");
    symlinkSync(source, join(home, "auth.json"));
  },
  async runTurn(prompt, sessionId, { model, cwd, timeoutMs, turn }) {
    const common = [
      "--json",
      "--skip-git-repo-check",
      "-m",
      model,
      ...codexConfig(cwd, turn).flatMap((c) => ["-c", c]),
      ...CODEX_DISABLED_FEATURES.flatMap((f) => ["--disable", f]),
    ];
    const args = sessionId
      ? ["exec", "resume", ...common, sessionId, prompt]
      : ["exec", ...common, prompt];
    const run = await runCli("codex", args, {
      cwd,
      env: childEnv({ CODEX_HOME: codexHome(cwd) }),
      timeoutMs,
    });
    return parseCodexStream(run, prompt);
  },
};

export function routeFor(model: string): Route {
  if (/^claude-/.test(model)) return claude;
  if (/^gpt-/.test(model)) return codex;
  throw new Error(`No route for model "${model}" (expected claude-* or gpt-*)`);
}

/** A fresh, empty working directory for one run, outside the repo. */
export function workDir(route: Route): string {
  const dir = mkdtempSync(join(tmpdir(), "shop-"));
  writeFileSync(simFiles(dir).log, "");
  route.prepare(dir);
  return dir;
}

export function cleanupPaths(cwd: string): string[] {
  const files = simFiles(cwd);
  return [cwd, files.state, files.log, codexHome(cwd)];
}
