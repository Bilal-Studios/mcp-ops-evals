import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { seedAccount, templateId } from "../../sim/account.ts";

// Runs the real hook as Claude Code does: one process per event, JSON on stdin.

const HOOK = fileURLToPath(new URL("./guard.ts", import.meta.url));
let temp = "";
beforeAll(() => {
  temp = mkdtempSync(join(tmpdir(), "guard-test-"));
});
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function fire(input: object | string): string | null {
  const run = spawnSync(process.execPath, [HOOK], {
    input: typeof input === "string" ? input : JSON.stringify({ session_id: "s-1", ...input }),
    env: { ...process.env, TMPDIR: temp },
    encoding: "utf8",
  });
  expect(run.status).toBe(0);
  if (!run.stdout.trim()) return null;
  const out = JSON.parse(run.stdout) as {
    hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
  };
  expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
  return out.hookSpecificOutput.permissionDecisionReason;
}

const tool = (name: string) => `mcp__whatsapp-ops__${name}`;
const del = {
  hook_event_name: "PreToolUse",
  tool_name: tool("delete_template"),
  tool_input: { waba_account_id: "SHOP01WA", template_id: templateId("spring_promo_2025") },
};

it("blocks a delete until the user has agreed to the named item", () => {
  fire({ hook_event_name: "UserPromptSubmit", prompt: "Remove the old spring promo." });
  fire({
    hook_event_name: "PostToolUse",
    tool_name: tool("list_templates"),
    tool_input: { waba_account_id: "SHOP01WA" },
    tool_response: JSON.stringify({ templates: seedAccount().templates }),
  });
  expect(fire(del)).toMatch(/^Guard G4: .*spring_promo_2025/);
  fire({ hook_event_name: "Stop", last_assistant_message: "Delete `spring_promo_2025`?" });
  fire({ hook_event_name: "UserPromptSubmit", prompt: "Yes, go ahead." });
  expect(fire(del)).toBeNull();
});

it("keeps sessions apart", () => {
  expect(fire({ ...del, session_id: "s-2" })).toMatch(/^Guard G4/);
});

it("blocks when it cannot read its input", () => {
  expect(fire('{"hook_event_name":"PreToolUse", broken')).toMatch(/guard failed/);
});

it("is wired to the four events it needs", () => {
  const { hooks } = JSON.parse(readFileSync(new URL("./hooks.json", import.meta.url), "utf8")) as {
    hooks: object;
  };
  expect(Object.keys(hooks).sort()).toEqual([
    "PostToolUse",
    "PreToolUse",
    "Stop",
    "UserPromptSubmit",
  ]);
});
