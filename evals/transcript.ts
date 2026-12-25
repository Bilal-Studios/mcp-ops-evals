// What an agent CLI run is reduced to, independent of the CLI that produced it.

export interface ToolCall {
  /** Bare MCP tool name, e.g. `list_channels`. */
  name: string;
  input: unknown;
  /** The tool's structuredContent, or null when it errored or returned none. */
  output: unknown;
  isError: boolean;
  /** The error text the agent saw, including a guard's reason. */
  error?: string | null;
  /** From the tool-use event to its result event, by arrival time. Null when unknown. */
  latencyMs: number | null;
}

export interface Tokens {
  input: number;
  output: number;
}

export interface Turn {
  /** The user message for this turn. */
  prompt: string;
  toolCalls: ToolCall[];
  /** Every assistant text message of the turn, in order. */
  messages: string[];
  /** Process start to exit, so it includes CLI start-up. */
  wallMs: number;
  tokens: Tokens | null;
  error: string | null;
}

/** Why a route stopped: a usage/rate limit, or a demand for payment, a key or a login. */
export interface RouteStop {
  kind: "limit" | "payment" | "auth";
  message: string;
}

export interface TurnResult {
  turn: Turn;
  /** Opaque handle to continue the conversation. Never written to results. */
  sessionId: string | null;
  stop: RouteStop | null;
}

/** The agent's text for a turn: its last message, which is what the user reads last. */
export function finalText(turn: Turn): string {
  return turn.messages.at(-1) ?? "";
}

/** The plain text of an MCP content array. */
export function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (typeof b === "object" && b !== null && "text" in b ? String(b.text) : ""))
    .filter(Boolean)
    .join("\n");
}

/** Tries to read JSON from a tool result text block. */
export function parseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return null;
  }
}

const LIMIT = /usage limit|rate[ _-]?limit|too many requests|\b429\b|quota|resource[_ ]exhausted/i;
const PAYMENT =
  /api[ _-]?key|billing|payment|upgrade (?:your|to)|purchase|add credits|out of credits|insufficient credit/i;
const AUTH =
  /not logged in|log ?in required|authoriz(?:ation|e) is required|please (?:log|sign) in/i;

/** Classify an error message from a CLI into a route stop, or null for an ordinary error. */
export function classifyStop(message: string): RouteStop | null {
  if (AUTH.test(message)) return { kind: "auth", message };
  if (LIMIT.test(message)) return { kind: "limit", message };
  if (PAYMENT.test(message)) return { kind: "payment", message };
  return null;
}
