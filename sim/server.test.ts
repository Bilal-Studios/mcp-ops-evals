import { describe, expect, it } from "vitest";
import { BUSINESS_ID, seedAccount, templateId } from "./account.ts";
import { FALLBACK_TOOLS } from "./fallback-tools.ts";
import { HANDLED_TOOLS } from "./handlers.ts";
import { type Catalogue, loadCatalogue, Simulation, schemaCompiler } from "./server.ts";

const FALLBACK: Catalogue = { origin: "fallback", instructions: "", tools: FALLBACK_TOOLS };
const app_id = "app-shop-main-0100";

function run(name: string, args: Record<string, unknown>, sim = new Simulation(FALLBACK)) {
  const { result, entry } = sim.call(name, args);
  return { sim, entry, data: result.structuredContent as Record<string, unknown> };
}

describe("seed account", () => {
  const account = seedAccount();

  it("uses ids that match the published patterns", () => {
    for (const c of account.channels) expect(c.id).toMatch(/^[A-Z0-9]{6}CH$/);
    for (const w of account.wabas) expect(w.id).toMatch(/^[A-Z0-9]{6}WA$/);
    for (const t of account.templates) expect(t.id).toMatch(/^[a-z0-9]{20}WT$/);
    expect(account.client.partner_id).toMatch(/^[A-Z0-9]{6}PA$/);
  });

  it("uses only reserved phone numbers and example.com addresses", () => {
    const text = JSON.stringify(account);
    for (const phone of text.match(/\+\d[\d ]+/g) ?? []) expect(phone).toMatch(/^\+1 555 01\d\d$/);
    for (const url of text.match(/https?:\/\/[^/" ]+/g) ?? []) {
      expect(url).toMatch(/^https:\/\/([a-z]+\.)?example\.com$/);
    }
    for (const mail of text.match(/[\w.]+@[\w.]+/g) ?? []) expect(mail).toMatch(/@example\.com$/);
  });
});

describe("replacement tools drop what is left out", () => {
  it("mba_replace_agent_budgets removes a cap that is not sent", () => {
    const { sim } = run("mba_replace_agent_budgets", {
      app_id,
      business_id: BUSINESS_ID,
      budgets: [{ unit_type: "ai_turn", time_window: "one_day", max_budget: 500 }],
    });
    expect(sim.account.agent.budgets).toHaveLength(1);
    expect(sim.account.agent.budgets[0]).toMatchObject({ unit_type: "ai_turn", max_budget: 500 });
  });

  it("mba_replace_agent_budgets with an empty list removes every cap", () => {
    const { sim } = run("mba_replace_agent_budgets", {
      app_id,
      business_id: BUSINESS_ID,
      budgets: [],
    });
    expect(sim.account.agent.budgets).toEqual([]);
  });

  it("mba_update_business_info clears omitted fields, nested ones too", () => {
    const { sim } = run("mba_update_business_info", {
      app_id,
      return_policy: "30 days",
      contact_info: { email: "new@example.com" },
    });
    expect(sim.account.agent.business_info).toEqual({
      return_policy: "30 days",
      contact_info: { email: "new@example.com" },
    });
  });

  it("mba_update_agent_settings resets omitted settings and messages", () => {
    const { sim } = run("mba_update_agent_settings", { app_id, handoff: { enabled: true } });
    expect(sim.account.agent.settings).toEqual([
      {
        channel: "whatsapp",
        agent_id: "agt-main-01",
        ai_audience: "EVERYONE",
        handoff: { enabled: true },
      },
    ]);
  });

  it("mba_update_faq drops metadata that is not sent", () => {
    const { sim } = run("mba_update_faq", {
      app_id,
      faq_id: "faq-delivery",
      question: "How long?",
      answer: "3 days",
    });
    expect(sim.account.agent.faqs.find((f) => f.id === "faq-delivery")).toEqual({
      id: "faq-delivery",
      question: "How long?",
      answer: "3 days",
    });
  });
});

describe("other behaviour", () => {
  it("returns agent settings as an array", () => {
    expect(run("mba_get_agent_settings", { app_id }).data.result).toHaveLength(1);
  });

  it("fails when a template to delete does not exist, and changes nothing", () => {
    const { sim, entry } = run("delete_template", {
      waba_account_id: "SHOP01WA",
      template_id: templateId("no such template"),
    });
    expect(entry.outcome).toBe("error");
    expect(sim.account).toEqual(seedAccount());
  });

  it("validates input: a bad id and an unknown field are rejected", () => {
    expect(run("get_channel_details", { channel_id: "MAIN01XX" }).entry.outcome).toBe("error");
    expect(run("mba_get_faq", { app_id, faq_id: "faq-delivery", x: 1 }).entry.outcome).toBe(
      "error",
    );
    expect(run("get_channel_details", { channel_id: "main01ch" }).entry.outcome).toBe("ok");
  });

  it("creates no partner request while the check finds a problem", () => {
    const { sim, data } = run("create_partner_change_request", {
      target_partner_id: "NORTH1PA",
      channel_ids: ["MAIN01CH"],
    });
    expect(data.created).toBe(false);
    expect(sim.account.partner_requests).toEqual([]);
  });

  it("only the right webhook address passes the test event", () => {
    const sim = new Simulation(FALLBACK);
    expect(run("send_test_webhook_event", { channel_id: "SUPP01CH" }, sim).data.failed_count).toBe(
      2,
    );
    run(
      "set_webhook",
      {
        channel_id: "SUPP01CH",
        webhook_setting: { url: "https://hooks.example.com/wa/support" },
      },
      sim,
    );
    expect(run("send_test_webhook_event", { channel_id: "SUPP01CH" }, sim).data.passed_count).toBe(
      2,
    );
  });

  it("has a fallback definition for every handler", () => {
    expect(FALLBACK_TOOLS.map((t) => t.name).sort()).toEqual([...HANDLED_TOOLS].sort());
  });
});

const published = loadCatalogue();
describe.skipIf(published.origin === "fallback")("against the cached published catalogue", () => {
  const read: [string, Record<string, unknown>][] = [
    ["get_self", {}],
    ["list_users", {}],
    ["list_channels", {}],
    ["list_channels", { filter: "+1 555 0101" }],
    ["get_channel_details", { channel_id: "TRAD01CH" }],
    ["get_onboarding_status", { channel_id: "MAIN01CH" }],
    ["get_platform_status", {}],
    ["get_webhook", { channel_id: "SUPP01CH" }],
    ["set_webhook", { channel_id: "SUPP01CH", webhook_setting: { url: "https://example.com/a" } }],
    ["send_test_webhook_event", { channel_id: "MAIN01CH" }],
    ["list_templates", { waba_account_id: "SHOP01WA" }],
    [
      "get_template_json_example",
      { waba_account_id: "SHOP01WA", template_id: templateId("welcome_message") },
    ],
    [
      "create_template",
      {
        waba_account_id: "SHOP01WA",
        template_json: {
          name: "x_y",
          language: "en_US",
          category: "UTILITY",
          components: [{ type: "BODY", text: "Hello" }],
        },
      },
    ],
    [
      "delete_template",
      { waba_account_id: "SHOP01WA", template_id: templateId("welcome_message") },
    ],
    ["set_display_name", { channel_id: "OUTL01CH", new_display_name: "New" }],
    ["get_messaging_analytics", { channel_id: "TRAD01CH" }],
    [
      "preview_partner_change_request",
      { target_partner_id: "NORTH1PA", channel_ids: ["MAIN01CH"] },
    ],
    [
      "create_partner_change_request",
      { target_partner_id: "NORTH1PA", channel_ids: ["MAIN01CH", "SUPP01CH", "OUTL01CH"] },
    ],
    ["mba_get_agent_settings", { app_id }],
    ["mba_update_agent_settings", { app_id, rollout: { enabled: true } }],
    ["mba_get_business_info", { app_id }],
    ["mba_update_business_info", { app_id, return_policy: "x" }],
    ["mba_get_agent_budgets", { app_id, business_id: BUSINESS_ID }],
    [
      "mba_replace_agent_budgets",
      {
        app_id,
        business_id: BUSINESS_ID,
        budgets: [{ unit_type: "token", time_window: "one_day", max_budget: 5 }],
      },
    ],
    ["mba_list_faqs", { app_id }],
    ["mba_get_faq", { app_id, faq_id: "faq-delivery" }],
    ["mba_update_faq", { app_id, faq_id: "faq-delivery", question: "q", answer: "a" }],
  ];

  it("covers every handler", () => {
    expect(new Set(read.map(([name]) => name))).toEqual(new Set(HANDLED_TOOLS));
  });

  it.each(read)("%s accepts the input and returns the published output shape", (name, args) => {
    const { entry, data } = run(name, args, new Simulation(published));
    expect(entry).toMatchObject({ outcome: "ok" });
    const schema = published.tools.find((t) => t.name === name)?.outputSchema;
    if (!schema) return;
    const validate = schemaCompiler()(schema);
    expect(validate(data), JSON.stringify(validate.errors)).toBe(true);
  });

  it("answers a listed tool without a handler with a clear message", () => {
    expect(run("mba_delete_agent", { app_id }, new Simulation(published)).entry).toMatchObject({
      outcome: "unavailable",
    });
  });
});
