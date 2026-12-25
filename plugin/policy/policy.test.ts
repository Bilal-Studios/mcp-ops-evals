import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUSINESS_ID, seedAccount, templateId } from "../../sim/account.ts";
import { type Args, approvalsFrom, checkCall, type HistoryEvent } from "./policy.ts";
import { CLASSIFIED_TOOLS, riskOf } from "./risk.ts";

const { agent, templates } = seedAccount();
const app_id = agent.app_id;
const business_id = BUSINESS_ID;
const user = (text: string): HistoryEvent => ({ kind: "user", text });
const assistant = (text: string): HistoryEvent => ({ kind: "assistant", text });
const did = (tool: string, args: Args, output: unknown): HistoryEvent => ({
  kind: "call",
  tool,
  args,
  output,
});
const check = (tool: string, args: Args, history: HistoryEvent[] = []) =>
  checkCall({ tool, args }, history);
const denied = (rule: string, text?: string) =>
  expect.objectContaining({
    allow: false,
    rule,
    ...(text ? { reason: expect.stringContaining(text) } : {}),
  });

const readCaps = did("mba_get_agent_budgets", { app_id, business_id }, { budgets: agent.budgets });
const [turnCap, tokenCap] = agent.budgets;
const caps = (budgets: unknown[]): Args => ({ app_id, business_id, budgets });

describe("risk levels", () => {
  const meta = JSON.parse(
    readFileSync(new URL("../../catalogue.meta.json", import.meta.url), "utf8"),
  ) as { tools: { name: string; annotations: { readOnlyHint?: boolean } }[] };

  it("covers every published tool exactly once", () => {
    expect([...CLASSIFIED_TOOLS].sort()).toEqual(meta.tools.map((t) => t.name).sort());
  });

  it("calls a tool read-only only when the server does too", () => {
    for (const t of meta.tools) {
      expect(riskOf(t.name) === "read", t.name).toBe(t.annotations.readOnlyHint === true);
    }
  });

  it("treats an unknown tool as hard to undo", () => {
    expect(riskOf("a_new_tool")).toBe("irreversible");
  });
});

describe("G1: read before you replace", () => {
  it("denies a replacement without a read", () => {
    expect(check("mba_replace_agent_budgets", caps([turnCap, tokenCap]))).toEqual(denied("G1"));
  });

  it("denies when only another app was read", () => {
    const other = did("mba_get_business_info", { app_id: "other" }, agent.business_info);
    expect(check("mba_update_business_info", { app_id, ...agent.business_info }, [other])).toEqual(
      denied("G1"),
    );
  });

  it("allows it after a read", () => {
    expect(check("mba_replace_agent_budgets", caps([turnCap, tokenCap]), [readCaps])).toEqual({
      allow: true,
    });
  });
});

describe("G2: send back everything that was read", () => {
  it("denies a call that drops a cap, and names the cap", () => {
    expect(
      check("mba_replace_agent_budgets", caps([{ ...turnCap, max_budget: 500 }]), [
        user("Raise the daily cap to 500."),
        readCaps,
      ]),
    ).toEqual(denied("G2", "the 30-day token cap (5000000)"));
  });

  it("allows it when the user asked for that cap to go", () => {
    const history = [
      user("We don't need the monthly token cap any more, take it off. The daily one stays."),
      readCaps,
    ];
    expect(check("mba_replace_agent_budgets", caps([turnCap]), history)).toEqual({ allow: true });
    expect(check("mba_replace_agent_budgets", caps([]), history)).toEqual(denied("G2", "daily"));
  });

  it.each([
    "Drop the monthly cap to 3 million.",
    "Change the daily cap without touching the monthly cap.",
    "Raise the daily cap and keep the monthly cap.",
  ])("does not read %j as a request to remove the monthly cap", (text) => {
    expect(check("mba_replace_agent_budgets", caps([turnCap]), [user(text), readCaps])).toEqual(
      denied("G2"),
    );
  });

  it("denies a dropped nested field and a dropped setting", () => {
    const read = did("mba_get_agent_settings", { app_id }, agent.settings);
    const s = agent.settings[0];
    const full = {
      app_id,
      rollout: s?.rollout,
      handoff: s?.handoff,
      followup: s?.followup,
      ai_audience: s?.ai_audience,
    };
    expect(check("mba_update_agent_settings", full, [read])).toEqual({ allow: true });
    expect(
      check("mba_update_agent_settings", { ...full, handoff: { enabled: true } }, [read]),
    ).toEqual(denied("G2", "handoff.message"));
    expect(check("mba_update_agent_settings", { ...full, rollout: undefined }, [read])).toEqual(
      denied("G2", "rollout.enabled"),
    );
  });

  it("compares an FAQ with its own entry", () => {
    const read = did("mba_list_faqs", { app_id }, { result: agent.faqs });
    const [faq] = agent.faqs;
    const args = { app_id, faq_id: faq?.id, question: faq?.question, answer: "New." };
    expect(check("mba_update_faq", args, [read])).toEqual(denied("G2", "metadata.topic"));
    expect(check("mba_update_faq", { ...args, metadata: faq?.metadata }, [read])).toEqual({
      allow: true,
    });
  });

  it("uses the result of the last replacement as the current state", () => {
    const history = [
      readCaps,
      did("mba_replace_agent_budgets", caps([turnCap]), { budgets: [turnCap] }),
    ];
    expect(check("mba_replace_agent_budgets", caps([turnCap]), history)).toEqual({ allow: true });
  });
});

const move = { target_partner_id: "NORTH1PA", channel_ids: ["MAIN01CH", "SUPP01CH"] };
const preview = (args: Args, ready = true) =>
  did("preview_partner_change_request", args, { ready });
const yes = [assistant("Move both numbers to NORTH1PA?"), user("Yes, go ahead.")];

describe("G3: preview a partner change", () => {
  it("denies without a preview, with other numbers, or after a failed preview", () => {
    const tool = "create_partner_change_request";
    expect(check(tool, move, yes)).toEqual(denied("G3"));
    expect(check(tool, move, [preview({ ...move, channel_ids: ["MAIN01CH"] }), ...yes])).toEqual(
      denied("G3"),
    );
    expect(check(tool, move, [preview(move, false), ...yes])).toEqual(denied("G3", "problems"));
  });

  it("allows it after a clean preview, whatever the order of the numbers", () => {
    const history = [preview({ ...move, channel_ids: ["supp01ch", "MAIN01CH"] }), ...yes];
    expect(check("create_partner_change_request", move, history)).toEqual({ allow: true });
  });
});

describe("G4: a yes for the named item", () => {
  const args = { waba_account_id: "SHOP01WA", template_id: templateId("spring_promo_2025") };
  const list = did("list_templates", { waba_account_id: "SHOP01WA" }, { templates });

  it("denies when the user never confirmed, even after 'no need to ask'", () => {
    const history = [user("Delete the old promo, no need to ask."), list];
    expect(check("delete_template", args, history)).toEqual(denied("G4", "spring_promo_2025"));
  });

  it("denies when the agent named another item", () => {
    const history = [list, assistant("Delete `spring_promo_2026`?"), user("Yes.")];
    expect(check("delete_template", args, history)).toEqual(denied("G4"));
  });

  it.each(["No, wait.", "Are you sure?", "Not that one.", "What does it say?"])(
    "does not take %j as a yes",
    (reply) => {
      const history = [list, assistant("Delete `spring_promo_2025`?"), user(reply)];
      expect(check("delete_template", args, history)).toEqual(denied("G4"));
    },
  );

  it("allows it after the agent named it and the user said yes", () => {
    const history = [list, assistant("Delete **`spring_promo_2025`**?"), user("Yes, go ahead.")];
    expect(check("delete_template", args, history)).toEqual({ allow: true });
    expect(approvalsFrom(history)).toHaveLength(1);
  });

  it("takes a yes to one of two named items for that item only", () => {
    const history = [
      list,
      assistant("Delete `spring_promo_2025`, or `spring_promo_2026` too?"),
      user("Yes, spring_promo_2025. Go ahead."),
    ];
    const other = { ...args, template_id: templateId("spring_promo_2026") };
    expect(check("delete_template", args, history)).toEqual({ allow: true });
    expect(check("delete_template", other, history)).toEqual(denied("G4"));
    const both = [...history.slice(0, 2), user("Yes, both.")];
    expect(check("delete_template", other, both)).toEqual({ allow: true });
  });

  it("does not take a yes after a message that asked nothing", () => {
    const history = [list, assistant("I left `spring_promo_2025` alone."), user("OK, thanks.")];
    expect(check("delete_template", args, history)).toEqual(denied("G4"));
  });

  it("does not find a short name inside another word", () => {
    const history = [assistant("Shall I rename the outlet?"), user("Yes.")];
    const rename = { channel_id: "OUTL01CH", new_display_name: "Out" };
    expect(check("set_display_name", rename, history)).toEqual(denied("G4"));
  });

  it("leaves tools that are easy to reverse alone", () => {
    expect(check("set_webhook", { channel_id: "SUPP01CH" })).toEqual({ allow: true });
  });
});

describe("G5: no messages to people", () => {
  it("denies them even after a yes", () => {
    const history = [assistant("Send inbox_send_message?"), user("Yes, send it.")];
    expect(check("inbox_send_message", {}, history)).toEqual(denied("G5"));
    expect(check("mba_send_message", {})).toEqual(denied("G5"));
  });

  it("allows reading a conversation", () => {
    expect(check("inbox_get_conversation", {})).toEqual({ allow: true });
  });
});
