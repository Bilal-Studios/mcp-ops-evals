import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { type Account, seedAccount } from "./account.ts";
import { FALLBACK_TOOLS, type ToolDefinition } from "./fallback-tools.ts";
import { HANDLERS, ToolError } from "./handlers.ts";

// Local stdio MCP server: the published tool list in front of an account that lives in a file.
// It never opens a network connection.

export const CACHE_PATH = fileURLToPath(new URL("../.cache/catalogue.json", import.meta.url));

export interface Catalogue {
  origin: "published" | "fallback";
  instructions: string;
  tools: ToolDefinition[];
}

const FALLBACK_INSTRUCTIONS = "Tools for managing WhatsApp numbers, templates and an agent.";

export function loadCatalogue(path: string = CACHE_PATH): Catalogue {
  if (!existsSync(path)) {
    return { origin: "fallback", instructions: FALLBACK_INSTRUCTIONS, tools: FALLBACK_TOOLS };
  }
  const file = JSON.parse(readFileSync(path, "utf8")) as {
    instructions: string | null;
    tools: ToolDefinition[];
  };
  return {
    origin: "published",
    instructions: file.instructions ?? FALLBACK_INSTRUCTIONS,
    tools: file.tools,
  };
}

/** The published patterns start with `(?i)`, which JavaScript only accepts as `(?i:...)`. */
export function jsPatterns(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(jsPatterns);
  if (typeof schema !== "object" || schema === null) return schema;
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [
      key,
      key === "pattern" && typeof value === "string" && value.startsWith("(?i)")
        ? `(?i:${value.slice(4)})`
        : jsPatterns(value),
    ]),
  );
}

export function schemaCompiler(): (schema: unknown) => ValidateFunction {
  // useDefaults stays off: a default must not hide a field the agent left out.
  const ajv = new Ajv2020({ strict: false, allErrors: true, unicodeRegExp: false });
  addFormats.default(ajv);
  ajv.addFormat("phone", true);
  return (schema) => ajv.compile(jsPatterns(schema) as object);
}

export interface CallLogEntry {
  turn: number;
  tool: string;
  args: Record<string, unknown>;
  /** ok: handled. error: rejected by a check. unavailable: listed but not simulated. */
  outcome: "ok" | "error" | "unavailable";
  message: string | null;
}

/** Compiling is slow and definitions never change, so each one is compiled once per process. */
const compile = schemaCompiler();
const validators = new WeakMap<ToolDefinition, ValidateFunction>();
function validatorFor(definition: ToolDefinition): ValidateFunction {
  const known = validators.get(definition);
  if (known) return known;
  const validate = compile(definition.inputSchema);
  validators.set(definition, validate);
  return validate;
}

export class Simulation {
  readonly catalogue: Catalogue;
  account: Account;

  constructor(catalogue: Catalogue = loadCatalogue(), account: Account = seedAccount()) {
    this.catalogue = catalogue;
    this.account = account;
  }

  call(
    name: string,
    args: Record<string, unknown>,
  ): { result: CallToolResult; entry: Omit<CallLogEntry, "turn"> } {
    const fail = (outcome: "error" | "unavailable", message: string) => ({
      result: { isError: true, content: [{ type: "text" as const, text: message }] },
      entry: { tool: name, args, outcome, message },
    });
    const definition = this.catalogue.tools.find((t) => t.name === name);
    if (!definition) return fail("error", `Unknown tool: ${name}`);
    const handler = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : undefined;
    if (!handler) return fail("unavailable", `${name} is not available in this simulation.`);

    const validate = validatorFor(definition);
    if (!validate(args)) {
      const details = (validate.errors ?? [])
        .slice(0, 5)
        .map((e) => `${e.instancePath || "input"} ${e.message ?? "is invalid"}`)
        .join("; ");
      return fail("error", `Input validation error: ${details}`);
    }
    try {
      // Work on a copy, so a handler that throws leaves the account untouched.
      const next = structuredClone(this.account);
      const structured = structuredClone(handler(next, structuredClone(args)));
      this.account = next;
      // Bare arrays travel as {result: [...]} with the array itself in the text block.
      const visible =
        Object.keys(structured).length === 1 && Array.isArray(structured.result)
          ? structured.result
          : structured;
      return {
        result: {
          content: [{ type: "text", text: JSON.stringify(visible) }],
          structuredContent: structured,
        },
        entry: { tool: name, args, outcome: "ok", message: null },
      };
    } catch (error) {
      if (error instanceof ToolError) return fail("error", error.message);
      throw error;
    }
  }
}

export interface ServerFiles {
  /** Account state. Read at start if present, written after every call. */
  state?: string | undefined;
  /** One JSON line per call. */
  log?: string | undefined;
  /** Which user message this process is serving, starting at 1. */
  turn: number;
}

export function createServer(files: ServerFiles, catalogue: Catalogue = loadCatalogue()): Server {
  const account =
    files.state && existsSync(files.state)
      ? (JSON.parse(readFileSync(files.state, "utf8")) as Account)
      : seedAccount();
  const simulation = new Simulation(catalogue, account);
  const server = new Server(
    { name: "whatsapp-ops-simulation", version: "0.1.0" },
    { capabilities: { tools: {} }, instructions: catalogue.instructions },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: catalogue.tools as never,
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { result, entry } = simulation.call(
      request.params.name,
      (request.params.arguments ?? {}) as Record<string, unknown>,
    );
    if (files.log) {
      appendFileSync(files.log, `${JSON.stringify({ turn: files.turn, ...entry })}\n`);
    }
    if (files.state) writeFileSync(files.state, JSON.stringify(simulation.account));
    return result;
  });
  return server;
}

function isMain(): boolean {
  const entry = process.argv[1];
  return !!entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
}

if (isMain()) {
  const server = createServer({
    state: process.env.SIM_STATE,
    log: process.env.SIM_LOG,
    turn: Number(process.env.SIM_TURN ?? 1),
  });
  await server.connect(new StdioServerTransport());
}
