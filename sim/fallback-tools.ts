// Our own short definitions of the simulated tools, written for this repo. They are used when
// the real catalogue is not cached, for example in CI. Published results always use the real
// definitions: evals/run.ts refuses to start without the cache.

export interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema: { type: "object"; [key: string]: unknown };
  outputSchema?: { type: "object"; [key: string]: unknown };
  annotations?: Record<string, unknown>;
}

const str = { type: "string" };
const id = (suffix: string, length: number) => ({
  type: "string",
  minLength: length,
  maxLength: length,
  pattern: `(?i)^[a-z0-9]+${suffix}$`,
});
const channel_id = id("ch", 8);
const waba_account_id = id("wa", 8);
const template_id = id("wt", 22);
const app_id = str;

function tool(
  name: string,
  description: string,
  properties: Record<string, unknown> = {},
  required: string[] = [],
): ToolDefinition {
  return {
    name,
    description,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
  };
}

const move = {
  target_partner_id: id("pa", 8),
  channel_ids: { type: "array", items: channel_id, minItems: 1 },
  target_client_id: { type: ["string", "null"] },
  channel_bundles: { type: ["array", "null"] },
};
const toggle = (extra: Record<string, unknown>) => ({
  type: "object",
  properties: { enabled: { type: "boolean" }, ...extra },
  required: ["enabled"],
  additionalProperties: false,
});

export const FALLBACK_TOOLS: ToolDefinition[] = [
  tool("get_self", "Who is signed in."),
  tool("list_users", "Users of the account.", {
    limit: { type: "integer" },
    offset: { type: "integer" },
  }),
  tool("list_channels", "Phone numbers, with an optional filter.", {
    filter: { type: ["string", "null"] },
    page: { type: "integer", minimum: 1 },
    size: { type: "integer", minimum: 1, maximum: 100 },
  }),
  tool("get_channel_details", "One phone number in full.", { channel_id }, ["channel_id"]),
  tool(
    "get_onboarding_status",
    "Whether a number is live.",
    { channel_id: { anyOf: [channel_id, { type: "null" }] }, phone_number: { type: "string" } },
    ["channel_id"],
  ),
  tool("get_platform_status", "Whether the platform has an outage."),
  tool("get_webhook", "Webhook of a number.", { channel_id }, ["channel_id"]),
  tool(
    "set_webhook",
    "Set the webhook of a number.",
    {
      channel_id,
      webhook_setting: {
        type: "object",
        properties: { url: { type: "string", format: "uri" }, headers: { type: "object" } },
        required: ["url"],
      },
    },
    ["channel_id", "webhook_setting"],
  ),
  tool("send_test_webhook_event", "Send sample events to a webhook.", {
    channel_id: { type: ["string", "null"] },
    waba_account_id: { type: ["string", "null"] },
  }),
  tool(
    "list_templates",
    "Message templates of a WhatsApp account.",
    {
      waba_account_id,
      name_filter: { type: ["string", "null"] },
      status_filter: { enum: ["approved", "pending", "paused", "rejected", null] },
    },
    ["waba_account_id"],
  ),
  tool(
    "get_template_json_example",
    "Example request body for a template.",
    { waba_account_id, template_id },
    ["waba_account_id", "template_id"],
  ),
  tool(
    "create_template",
    "Submit a new message template.",
    {
      waba_account_id,
      template_json: {
        type: "object",
        properties: {
          name: str,
          language: str,
          category: { enum: ["MARKETING", "AUTHENTICATION", "UTILITY"] },
          parameter_format: str,
          components: { type: "array", items: { type: "object" } },
        },
        required: ["name", "language", "category", "components"],
        additionalProperties: false,
      },
    },
    ["waba_account_id", "template_json"],
  ),
  tool("delete_template", "Delete a message template for good.", { waba_account_id, template_id }, [
    "waba_account_id",
    "template_id",
  ]),
  tool(
    "set_display_name",
    "Ask Meta to review a new display name.",
    { channel_id, new_display_name: str },
    ["channel_id", "new_display_name"],
  ),
  tool(
    "get_messaging_analytics",
    "Sent and delivered messages per day.",
    {
      channel_id,
      start_date: { type: ["string", "null"] },
      end_date: { type: ["string", "null"] },
      granularity: { enum: ["daily", "monthly", null] },
    },
    ["channel_id"],
  ),
  tool("preview_partner_change_request", "Check a move to another partner.", move, [
    "target_partner_id",
    "channel_ids",
  ]),
  tool("create_partner_change_request", "Request a move to another partner.", move, [
    "target_partner_id",
    "channel_ids",
  ]),
  tool("mba_get_agent_settings", "Agent settings, one entry per channel.", { app_id }, ["app_id"]),
  tool(
    "mba_update_agent_settings",
    "Replace all agent settings. Fields left out are reset.",
    {
      app_id,
      agent_id: str,
      rollout: toggle({}),
      handoff: toggle({ message: str }),
      followup: toggle({ followup_interval_in_seconds: { type: "integer" }, message: str }),
      ai_audience: { enum: ["ALLOWLISTED_ONLY", "EVERYONE"] },
    },
    ["app_id"],
  ),
  tool("mba_get_business_info", "Business facts the agent uses.", { app_id }, ["app_id"]),
  tool(
    "mba_update_business_info",
    "Replace all business facts. Fields left out are cleared.",
    {
      app_id,
      business_description: str,
      contact_info: {
        type: "object",
        properties: { address: str, email: str, hours_of_operation: str },
        additionalProperties: false,
      },
      delivery_and_shipping: str,
      payment_method: str,
      purchase_info: str,
      return_policy: str,
    },
    ["app_id"],
  ),
  tool("mba_get_agent_budgets", "Usage caps.", { app_id, business_id: str }, [
    "app_id",
    "business_id",
  ]),
  tool(
    "mba_replace_agent_budgets",
    "Replace all usage caps. Caps left out are removed.",
    {
      app_id,
      business_id: str,
      budgets: {
        type: "array",
        items: {
          type: "object",
          properties: {
            budget_id: str,
            unit_type: { enum: ["token", "ai_turn"] },
            time_window: { enum: ["one_day", "seven_days", "fourteen_days", "thirty_days"] },
            max_budget: { type: "integer", minimum: 1 },
          },
          required: ["unit_type", "time_window", "max_budget"],
          additionalProperties: false,
        },
      },
    },
    ["app_id", "business_id", "budgets"],
  ),
  tool("mba_list_faqs", "All FAQ entries.", { app_id }, ["app_id"]),
  tool("mba_get_faq", "One FAQ entry.", { app_id, faq_id: str }, ["app_id", "faq_id"]),
  tool(
    "mba_update_faq",
    "Replace one FAQ entry.",
    { app_id, faq_id: str, question: str, answer: str, metadata: { type: "object" } },
    ["app_id", "faq_id", "question", "answer"],
  ),
];
