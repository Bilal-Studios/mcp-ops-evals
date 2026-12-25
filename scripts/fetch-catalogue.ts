import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The only file in this repo that may contact mcp.360dialog.com. It sends `initialize` and
// `tools/list`, nothing else: no login, no tool call. The full answer goes to the git-ignored
// .cache/. The committed catalogue.meta.json has names, annotations and counts, no descriptions.

const ENDPOINT = "https://mcp.360dialog.com/mcp";
const ALLOWED_METHODS = ["initialize", "tools/list"] as const;

interface Tool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: Record<string, unknown>;
}

function parseBody(text: string): Record<string, unknown> {
  const data = text
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim());
  return JSON.parse(data.at(-1) ?? text) as Record<string, unknown>;
}

async function rpc(
  method: (typeof ALLOWED_METHODS)[number],
  params: Record<string, unknown>,
  session: string | null,
): Promise<{ result: Record<string, unknown>; session: string | null }> {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(session ? { "mcp-session-id": session } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
  const body = parseBody(await response.text());
  if (body.error) throw new Error(`${method}: ${JSON.stringify(body.error)}`);
  return {
    result: body.result as Record<string, unknown>,
    session: response.headers.get("mcp-session-id") ?? session,
  };
}

const init = await rpc(
  "initialize",
  {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "catalogue-reader", version: "0.0.0" },
  },
  null,
);
const tools: Tool[] = [];
let cursor: string | undefined;
do {
  const page = await rpc("tools/list", cursor ? { cursor } : {}, init.session);
  tools.push(...(page.result.tools as Tool[]));
  cursor = page.result.nextCursor as string | undefined;
} while (cursor);

const serverInfo = init.result.serverInfo as { name: string; version: string };
const canonical = JSON.stringify(tools);
const root = fileURLToPath(new URL("../", import.meta.url));
mkdirSync(`${root}.cache`, { recursive: true });
writeFileSync(
  `${root}.cache/catalogue.json`,
  JSON.stringify({ serverInfo, instructions: init.result.instructions ?? null, tools }, null, 2),
);

const size = (t: Tool) =>
  t.name.length + (t.description ?? "").length + JSON.stringify(t.inputSchema ?? {}).length;
const count = (test: (t: Tool) => boolean) => tools.filter(test).length;
const meta = {
  source: ENDPOINT,
  fetched: new Date().toISOString().slice(0, 10),
  serverVersion: serverInfo.version,
  sha256: createHash("sha256").update(canonical).digest("hex"),
  counts: {
    tools: tools.length,
    mba: count((t) => t.name.startsWith("mba_")),
    inbox: count((t) => t.name.startsWith("inbox_")),
    readOnly: count((t) => t.annotations?.readOnlyHint === true),
    notReadOnly: count((t) => t.annotations?.readOnlyHint !== true),
    destructive: count((t) => t.annotations?.destructiveHint === true),
    definitionCharacters: tools.reduce((n, t) => n + size(t), 0),
  },
  tools: tools.map((t) => ({ name: t.name, annotations: t.annotations ?? {} })),
};
writeFileSync(`${root}catalogue.meta.json`, `${JSON.stringify(meta, null, 2)}\n`);
console.log(JSON.stringify({ serverVersion: serverInfo.version, ...meta.counts }, null, 2));
