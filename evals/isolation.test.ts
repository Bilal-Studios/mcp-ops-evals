import { describe, expect, it } from "vitest";
import { sanitize } from "./results.ts";
import { claudeArgs, claudeMcpConfig, codexConfig, MCP_SERVER, STDIO_ENTRY } from "./routes.ts";
import { BLOCKED_ENV, childEnv } from "./spawn.ts";

describe("the agent under test reaches only the local simulation", () => {
  it("Claude Code gets one stdio server and no remote URL", () => {
    const config = claudeMcpConfig("/work", 1);
    expect(Object.keys(config.mcpServers)).toEqual([MCP_SERVER]);
    expect(config.mcpServers[MCP_SERVER]).toMatchObject({
      command: process.execPath,
      args: [STDIO_ENTRY],
    });
    expect(JSON.stringify(config)).not.toMatch(/https?:|"url"|360dialog/i);
  });

  it("Claude Code ignores every other MCP server and has no file, shell or web tool", () => {
    const args = claudeArgs("hi", null, { model: "m", cwd: "/work", turn: 1, plugin: null });
    expect(args).toContain("--strict-mcp-config");
    expect(args[args.indexOf("--tools") + 1]).toBe("ToolSearch,Skill");
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
    expect(args.join(" ")).not.toMatch(/https?:|360dialog/i);
  });

  it("Codex gets one stdio server and no remote URL", () => {
    const config = codexConfig("/work", 1);
    const servers = config.flatMap((c) => c.match(/^mcp_servers\.([^.]+)\./)?.[1] ?? []);
    expect(new Set(servers)).toEqual(new Set([MCP_SERVER]));
    expect(config.join("\n")).not.toMatch(/https?:|\.url=|360dialog/i);
  });

  it("removes API keys and the parent agent session from the environment", () => {
    for (const key of BLOCKED_ENV) process.env[key] = "test-value";
    process.env.CLAUDE_CODE_SESSION_ID = "parent";
    try {
      const env = childEnv({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
      for (const key of BLOCKED_ENV) expect(env[key]).toBeUndefined();
      expect(env.CLAUDE_CODE_SESSION_ID).toBeUndefined();
      expect(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
    } finally {
      for (const key of [...BLOCKED_ENV, "CLAUDE_CODE_SESSION_ID"]) delete process.env[key];
    }
  });
});

describe("sanitize", () => {
  it("removes addresses, paths and ids but keeps the synthetic ones", () => {
    const text =
      "me@mail.test /home/someone/x 0b0e7f3e-1c1d-4d5e-8a55-0123456789ab nora@example.com";
    expect(sanitize({ text })).toEqual({ text: "[email] [path] [id] nora@example.com" });
  });

  it("removes the published schema that the CLI adds to a failed call", () => {
    const text = `Error. The input schema is: {"a":{"description":"x {y}"}}\nCorrect it.`;
    expect(sanitize({ text })).toEqual({
      text: "Error. The input schema is: [removed]\nCorrect it.",
    });
  });
});
