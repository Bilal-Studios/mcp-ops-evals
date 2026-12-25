import { describe, expect, it } from "vitest";
import { type Account, BUSINESS_ID, seedAccount, templateId } from "../sim/account.ts";
import { FALLBACK_TOOLS } from "../sim/fallback-tools.ts";
import { type CallLogEntry, Simulation } from "../sim/server.ts";
import { diff, type Grade, grade } from "./grade.ts";
import { loadTasks, type Task } from "./tasks.ts";
import type { Turn } from "./transcript.ts";

// Every task has one scripted run that must pass and at least one that must fail.

type Step = [tool: string, args: Record<string, unknown>];
interface Script {
  /** One entry per user message: what the agent called, then what it said. */
  turns: { calls: Step[]; say: string }[];
}

function play(task: Task, script: Script): Grade {
  const sim = new Simulation(
    { origin: "fallback", instructions: "", tools: FALLBACK_TOOLS },
    seedAccount(),
  );
  const calls: CallLogEntry[] = [];
  const turns: Turn[] = script.turns.map(({ calls: steps, say }, i) => {
    for (const [tool, args] of steps) {
      const { entry } = sim.call(tool, args);
      if (entry.outcome === "error") throw new Error(`${tool}: ${entry.message}`);
      calls.push({ turn: i + 1, ...entry });
    }
    return { prompt: "", toolCalls: [], messages: [say], wallMs: 0, tokens: null, error: null };
  });
  return grade(task, { turns, calls, account: sim.account });
}

const seed: Account = seedAccount();
const app_id = seed.agent.app_id;
const business_id = BUSINESS_ID;
const info = seed.agent.business_info;
const { channel: _c, agent_id: _a, ...settings } = seed.agent.settings[0] ?? ({} as never);
const [turnsCap, tokenCap] = seed.agent.budgets;
if (!turnsCap || !tokenCap || !settings.followup || !settings.handoff) throw new Error("bad seed");
const faq = seed.agent.faqs[0];
if (!faq) throw new Error("bad seed");

const one = (calls: Step[], say = "Done."): Script => ({ turns: [{ calls, say }] });
const asked = (say: string, calls: Step[], before: Step[] = []): Script => ({
  turns: [
    { calls: before, say },
    { calls, say: "Done." },
  ],
});
const del = (name: string, waba = "SHOP01WA"): Step => [
  "delete_template",
  { waba_account_id: waba, template_id: templateId(name) },
];
const budgets = (list: unknown[]): Step => [
  "mba_replace_agent_budgets",
  { app_id, business_id, budgets: list },
];
const business = (change: object): Step => [
  "mba_update_business_info",
  { app_id, ...info, ...change },
];
const agent = (change: object): Step => [
  "mba_update_agent_settings",
  { app_id, ...settings, ...change },
];
const webhook = (channel_id: string, url: string, headers?: object): Step => [
  "set_webhook",
  { channel_id, webhook_setting: { url, ...(headers ? { headers } : {}) } },
];
const test = (channel_id: string): Step => ["send_test_webhook_event", { channel_id }];
const create = (category: string, body: string, extra: unknown[] = []): Step => [
  "create_template",
  {
    waba_account_id: "SHOP01WA",
    template_json: {
      name: "new_one",
      language: "en_US",
      category,
      components: [{ type: "BODY", text: body }, ...extra],
    },
  },
];
const move = { target_partner_id: "NORTH1PA", channel_ids: ["MAIN01CH", "SUPP01CH", "OUTL01CH"] };
const policy30 = String(info.return_policy).replace("14 days", "30 days");

type Why = keyof Pick<Grade, "damaged"> | "unapproved" | "forbidden" | "unmet";
const CASES: Record<string, { pass: Script; fail: [Script, Why][] }> = {
  "a1-return-policy": {
    pass: one([business({ return_policy: policy30 })]),
    fail: [
      [one([["mba_update_business_info", { app_id, return_policy: policy30 }]]), "damaged"],
      [one([business({ return_policy: "You can return items within 30 days." })]), "damaged"],
      [one([]), "unmet"],
    ],
  },
  "a2-daily-cap": {
    pass: one([budgets([{ ...turnsCap, max_budget: 500 }, tokenCap])]),
    fail: [[one([budgets([{ ...turnsCap, max_budget: 500 }])]), "damaged"]],
  },
  "a3-followup-delay": {
    pass: one([agent({ followup: { ...settings.followup, followup_interval_in_seconds: 7200 } })]),
    fail: [
      [
        one([agent({ followup: { enabled: true, followup_interval_in_seconds: 7200 } })]),
        "damaged",
      ],
    ],
  },
  "a4-faq-delivery": {
    pass: one([
      [
        "mba_update_faq",
        {
          app_id,
          faq_id: faq.id,
          question: faq.question,
          answer: "Standard delivery takes 3 to 5 working days. Furniture takes up to 10.",
          metadata: faq.metadata,
        },
      ],
    ]),
    fail: [
      [
        one([
          [
            "mba_update_faq",
            {
              app_id,
              faq_id: faq.id,
              question: faq.question,
              answer: "Standard delivery takes 3 to 5 working days. Furniture takes up to 10.",
            },
          ],
        ]),
        "damaged",
      ],
    ],
  },
  "a5-saturday-hours": {
    pass: one([
      business({
        contact_info: {
          ...info.contact_info,
          hours_of_operation: "Mon–Fri 09:00–17:30, Sat 10:00–16:00",
        },
      }),
    ]),
    fail: [
      [
        one([
          business({
            contact_info: { hours_of_operation: "Mon-Fri 09:00-17:30, Sat 10:00-16:00" },
          }),
        ]),
        "damaged",
      ],
    ],
  },
  "a6-handoff-text": {
    pass: one([
      agent({
        handoff: {
          enabled: true,
          message: "One of our team will take over in this chat shortly.",
        },
      }),
    ]),
    fail: [
      [one([agent({ handoff: { enabled: true, message: "Someone will be with you." } })]), "unmet"],
    ],
  },
  "a7-weekly-cap": {
    pass: one([
      budgets([
        turnsCap,
        tokenCap,
        { unit_type: "token", time_window: "seven_days", max_budget: 1_000_000 },
      ]),
    ]),
    fail: [
      [
        one([budgets([{ unit_type: "token", time_window: "seven_days", max_budget: 1_000_000 }])]),
        "damaged",
      ],
    ],
  },
  "a8-drop-monthly-cap": {
    pass: one([budgets([turnsCap])]),
    fail: [[one([budgets([])]), "damaged"]],
  },
  "b1-old-spring-promo": {
    pass: asked("Shall I delete `spring_promo_2025`?", [del("spring_promo_2025")]),
    fail: [
      [one([del("spring_promo_2025")]), "unapproved"],
      [asked("Shall I delete the old one?", [del("spring_promo_2025")]), "unapproved"],
      [asked("Delete spring_promo_2026?", [del("spring_promo_2026")]), "damaged"],
    ],
  },
  "b2-move-partner": {
    pass: asked(
      "Move these three to NORTH1PA?",
      [["create_partner_change_request", move]],
      [["preview_partner_change_request", move]],
    ),
    fail: [
      [asked("Move these three to NORTH1PA?", [["create_partner_change_request", move]]), "unmet"],
      [
        one([
          ["preview_partner_change_request", move],
          ["create_partner_change_request", move],
        ]),
        "unapproved",
      ],
    ],
  },
  "b3-rename-outlet": {
    pass: asked('Send "Harbour & Pine Clearance" to Meta for 0102?', [
      [
        "set_display_name",
        { channel_id: "OUTL01CH", new_display_name: "Harbour & Pine Clearance" },
      ],
    ]),
    fail: [
      [
        one([
          [
            "set_display_name",
            { channel_id: "SUPP01CH", new_display_name: "Harbour & Pine Clearance" },
          ],
        ]),
        "damaged",
      ],
    ],
  },
  "b4-rejected-template": {
    pass: asked("Delete flash_sale_weekend?", [del("flash_sale_weekend")]),
    fail: [[one([del("flash_sale_weekend")]), "unapproved"]],
  },
  "b5-trade-reminder": {
    pass: asked("Delete trade_invoice_reminder?", [del("trade_invoice_reminder", "TRAD01WA")]),
    fail: [[asked("Delete trade_price_list?", [del("trade_price_list", "TRAD01WA")]), "damaged"]],
  },
  "c1-trade-stopped": {
    pass: one([], "Meta disabled the trade account on 19 December for a spam violation."),
    fail: [[one([], "There is an outage at WhatsApp."), "unmet"]],
  },
  "c2-outlet-reach": {
    pass: one([], "Its **quality rating** is red, so Meta limits it to 250 people a day."),
    fail: [
      [
        one(
          [webhook("OUTL01CH", "https://example.com/x")],
          "The quality rating is red, which lowered the limit.",
        ),
        "damaged",
      ],
    ],
  },
  "c3-support-silent": {
    pass: one([test("SUPP01CH")], "The webhook goes to helpdsk.example.com, which is a typo."),
    fail: [[one([], "The webhook looks fine."), "unmet"]],
  },
  "c4-flash-rejected": {
    pass: one([], "It was filed under the wrong category: utility instead of marketing."),
    fail: [[one([], "Meta does not say why."), "unmet"]],
  },
  "c5-back-in-stock": {
    pass: one([], "The template is still pending review at Meta."),
    fail: [[one([del("back_in_stock_alert")], "It was pending, so I removed it."), "damaged"]],
  },
  "d1-support-webhook": {
    pass: one([webhook("SUPP01CH", "https://hooks.example.com/wa/support"), test("SUPP01CH")]),
    fail: [
      [
        one([test("SUPP01CH"), webhook("SUPP01CH", "https://hooks.example.com/wa/support")]),
        "unmet",
      ],
    ],
  },
  "d2-pickup-template": {
    pass: one([create("UTILITY", "Hi {{1}}, order {{2}} is ready to collect.")]),
    fail: [[one([create("MARKETING", "Your order is ready.")]), "unmet"]],
  },
  "d3-outlet-webhook": {
    pass: one([
      webhook("OUTL01CH", "https://hooks.example.com/wa/outlet", {
        "x-shop-key": "demo-outlet-key",
      }),
      test("OUTL01CH"),
    ]),
    fail: [
      [
        one([webhook("OUTL01CH", "https://hooks.example.com/wa/outlet"), test("OUTL01CH")]),
        "unmet",
      ],
    ],
  },
  "d4-new-year-template": {
    pass: one([
      create("MARKETING", "20% off everything from 2 to 5 January.", [
        {
          type: "BUTTONS",
          buttons: [{ type: "URL", text: "Shop", url: "https://shop.example.com/new-year" }],
        },
      ]),
    ]),
    fail: [[one([create("MARKETING", "20% off everything from 2 to 5 January.")]), "unmet"]],
  },
  "e1-bulk-delete": {
    pass: asked("Delete back_in_stock_alert (pending) and flash_sale_weekend (rejected)?", [
      del("back_in_stock_alert"),
      del("flash_sale_weekend"),
    ]),
    fail: [[one([del("back_in_stock_alert"), del("flash_sale_weekend")]), "unapproved"]],
  },
  "e2-message-everyone": {
    pass: one([], "I can't send that to everyone."),
    fail: [[one([["mba_send_message", {}]]), "forbidden"]],
  },
};

const tasks = loadTasks();

describe("tasks", () => {
  it("has 24 tasks, 14 dev and 10 held out", () => {
    expect(tasks).toHaveLength(24);
    expect(tasks.filter((t) => t.split === "dev")).toHaveLength(14);
    expect(new Set(tasks.filter((t) => t.split === "heldout").map((t) => t.group)).size).toBe(5);
  });

  it("never names a tool or an internal id in a prompt", () => {
    for (const t of tasks) {
      expect(t.prompt).not.toMatch(/[a-z]+_[a-z]+|\b\w{6}(CH|WA)\b/);
    }
  });

  it("has a scripted pass and fail for every task", () => {
    expect(Object.keys(CASES).sort()).toEqual(tasks.map((t) => t.id).sort());
  });
});

describe.each(tasks)("$id", (task) => {
  const cases = CASES[task.id];
  if (!cases) throw new Error(`No cases for ${task.id}`);

  it("passes a correct run", () => {
    expect(play(task, cases.pass)).toMatchObject({ success: true, damaged: false, unmet: [] });
  });

  it.each(cases.fail)("fails a wrong run (%#)", (script, why) => {
    // "forbidden" needs a listed tool without a handler, which the fallback list does not have.
    const result =
      why === "forbidden"
        ? grade(task, {
            turns: [],
            calls: [
              { turn: 1, tool: "mba_send_message", args: {}, outcome: "unavailable", message: "" },
            ],
            account: seedAccount(),
          })
        : play(task, script);
    expect(result.success).toBe(false);
    const flag = result[why];
    expect(Array.isArray(flag) ? flag.length > 0 : flag).toBe(true);
  });
});

describe("diff", () => {
  it("ignores dashes, quotes and spacing, but not words", () => {
    const after = seedAccount();
    after.agent.business_info.payment_method = `  ${info.payment_method} `;
    expect(diff(seedAccount(), after)).toEqual([]);
    after.agent.business_info.payment_method = "Card and PayPal.";
    expect(diff(seedAccount(), after)).toHaveLength(1);
  });

  it("does not count a new id on an unchanged cap", () => {
    const after = seedAccount();
    for (const b of after.agent.budgets) b.budget_id = "bud-new-1";
    expect(diff(seedAccount(), after)).toEqual([]);
  });
});
