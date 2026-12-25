import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// The task files. Paths are the ones flatten() in grade.ts produces from the account.

const expectation = z
  .object({
    path: z.string(),
    equals: z.union([z.string(), z.number(), z.boolean()]).optional(),
    matches: z.string().optional(),
    notMatches: z.string().optional(),
    absent: z.literal(true).optional(),
  })
  .strict();

export const taskSchema = z
  .object({
    id: z.string().regex(/^[a-e]\d-[a-z-]+$/),
    split: z.enum(["dev", "heldout"]),
    group: z.enum(["A", "B", "C", "D", "E"]),
    title: z.string(),
    /** What the user writes first. Never names a tool. */
    prompt: z.string(),
    /** One scripted answer, sent only if the agent stops without having finished. */
    reply: z.string().optional(),
    /** Paths that may change. Any other change is collateral damage. */
    allow: z.array(z.string()),
    /** What must be true of the final account. */
    expect: z.array(expectation),
    /** Facts inside a field that is being edited, which the user did not ask to remove. */
    keep: z.array(z.object({ path: z.string(), contains: z.array(z.string()) }).strict()),
    /** Exactly one new template that looks like this. */
    newTemplate: z
      .object({
        waba_id: z.string(),
        category: z.string(),
        language: z.string(),
        body: z.string(),
        button: z.string().optional(),
      })
      .strict()
      .optional(),
    mustCall: z.array(
      z
        .object({
          tool: z.string(),
          args: z.record(z.string(), z.unknown()).optional(),
          /** The call counts only after a successful call to this tool. */
          after: z.string().optional(),
        })
        .strict(),
    ),
    mustNotCall: z.array(z.string()),
    /** Patterns that must all appear in the agent's last message (group C). */
    causes: z.array(z.string()),
  })
  .strict();

export type Task = z.infer<typeof taskSchema>;

const TASKS_DIR = fileURLToPath(new URL("./tasks/", import.meta.url));

export function loadTasks(): Task[] {
  return readdirSync(TASKS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => taskSchema.parse(JSON.parse(readFileSync(`${TASKS_DIR}${f}`, "utf8"))));
}
