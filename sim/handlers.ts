import {
  type Account,
  type AgentSettings,
  type Budget,
  type BusinessInfo,
  type Channel,
  type Faq,
  OTHER_PARTNER_ID,
  type Template,
  templateId,
  type Waba,
} from "./account.ts";

// The simulated tools. Each handler reads or changes the account in memory and returns the
// structured result. Response shapes follow the published output schemas (sim/server.test.ts
// checks this when the catalogue is cached). Error texts are invented: the real ones are not
// public. Behaviour that is a guess is marked "Guess".

export class ToolError extends Error {}

type Args = Record<string, unknown>;
export type Handler = (account: Account, args: Args) => Record<string, unknown>;

const TODAY = "2026-12-25";
const NOW = `${TODAY}T10:00:00Z`;

const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();
const digits = (s: string) => s.replace(/\D/g, "");

function channelById(account: Account, id: unknown): Channel {
  const channel = account.channels.find((c) => same(c.id, String(id)));
  if (!channel) throw new ToolError(`Channel ${String(id)} was not found in this account.`);
  return channel;
}

function wabaById(account: Account, id: unknown): Waba {
  const waba = account.wabas.find((w) => same(w.id, String(id)));
  if (!waba) throw new ToolError(`WABA ${String(id)} was not found in this account.`);
  return waba;
}

function templateIn(account: Account, wabaId: unknown, id: unknown): Template {
  const waba = wabaById(account, wabaId);
  const found = account.templates.find((t) => same(t.id, String(id)) && t.waba_id === waba.id);
  if (!found) throw new ToolError(`Template ${String(id)} does not exist in WABA ${waba.id}.`);
  return found;
}

function agentFor(account: Account, args: Args): Account["agent"] {
  if (args.app_id !== account.agent.app_id) {
    throw new ToolError(`No Meta Business Agent is configured for app_id ${String(args.app_id)}.`);
  }
  return account.agent;
}

const banned = (waba: Waba) => waba.meta_ban_state !== null;

function sentPerDay(channel: Channel): number {
  return { MAIN01CH: 412, SUPP01CH: 96, OUTL01CH: 238, TRAD01CH: 0 }[channel.id] ?? 0;
}

function templateSummary(t: Template) {
  return {
    id: t.id,
    name: t.name,
    status: t.status,
    quality_score: null,
    language: t.language,
    category: t.category,
    rejected_reason: t.rejected_reason,
    created_at: t.created_at,
    modified_at: t.created_at,
  };
}

function exampleFor(t: Template) {
  return {
    messaging_product: "whatsapp",
    to: "+1 555 0150",
    type: "template",
    template: { name: t.name, language: { code: t.language }, components: [] },
  };
}

function webhookResponds(channel: Channel): { code: number | null; text: string } {
  const url = channel.webhook?.url;
  if (!url) return { code: null, text: "No webhook URL is set" };
  if (new URL(url).hostname === "helpdsk.example.com") {
    return { code: null, text: "Could not resolve host helpdsk.example.com" };
  }
  const known = [
    "https://helpdesk.example.com/whatsapp",
    "https://hooks.example.com/wa/support",
    "https://hooks.example.com/wa/outlet",
  ];
  if (!known.includes(url)) return { code: 404, text: "Not Found" };
  return { code: 200, text: "OK" };
}

function partnerCheck(account: Account, args: Args) {
  const ids = args.channel_ids as string[];
  const channels = ids.map((id) => channelById(account, id));
  const issues: Record<string, unknown>[] = [];
  const issue = (type: string, description: string) =>
    issues.push({ action_id: `act-${issues.length + 1}`, type, description, metadata: {} });
  if (!same(String(args.target_partner_id), OTHER_PARTNER_ID)) {
    issue("UNKNOWN_PARTNER", `Partner ${String(args.target_partner_id)} was not found.`);
  }
  for (const wabaId of new Set(channels.map((c) => c.waba_id))) {
    const missing = account.channels.filter((c) => c.waba_id === wabaId && !channels.includes(c));
    for (const c of missing) {
      issue("INCOMPLETE_WABA", `${c.id} (${c.phone_number}) is in ${wabaId} and must move too.`);
    }
    if (banned(wabaById(account, wabaId))) {
      issue("WABA_BANNED", `${wabaId} is disabled by Meta and cannot move.`);
    }
  }
  if (account.partner_requests.some((r) => r.status === "pending")) {
    issue("REQUEST_IN_PROGRESS", "A partner change request is already in progress.");
  }
  return { channels, issues };
}

function budgetView(b: Budget) {
  return { ...b };
}

export const HANDLERS: Record<string, Handler> = {
  get_self: (account) => ({
    ok: true,
    audience: "client",
    profile: {
      clients: [
        {
          id: account.client.id,
          org_name: account.client.name,
          name: account.client.name,
          partner_id: account.client.partner_id,
        },
      ],
      partners: [],
      organizations: [
        {
          partner_id: account.client.partner_id,
          entity_id: account.client.id,
          org_name: account.client.name,
        },
      ],
      permissions: ["channels:write", "templates:write", "webhooks:write", "agent:write"],
      email: account.users[0]?.email ?? "",
      email_verified: true,
      name: account.users[0]?.name ?? "",
      nickname: "nora",
      user_id: account.users[0]?.id ?? null,
      roles: ["client_admin"],
    },
  }),

  list_users: (account) => ({
    ok: true,
    users: {
      count: account.users.length,
      total: account.users.length,
      limit: 20,
      offset: 0,
      users: account.users.map((u) => ({
        id: u.id,
        email: u.email,
        roles: [u.role],
        created_at: u.created_at,
      })),
    },
  }),

  list_channels: (account, args) => {
    const filter = typeof args.filter === "string" ? args.filter.trim() : "";
    const matches = account.channels.filter(
      (c) =>
        !filter ||
        same(c.id, filter) ||
        same(account.client.id, filter) ||
        (digits(filter).length >= 3 && digits(c.phone_number).includes(digits(filter))),
    );
    const size = Number(args.size ?? 20);
    const page = Number(args.page ?? 1);
    if (matches.length === 0) return { found: false, message: "No channels found." };
    return {
      found: true,
      channels: {
        count: matches.length,
        partner_channels: matches.slice((page - 1) * size, page * size).map((c) => {
          const waba = wabaById(account, c.waba_id);
          return {
            id: c.id,
            app_id: c.app_id,
            partner_id: account.client.partner_id,
            client: { id: account.client.id },
            setup_info: { phone_number: c.phone_number, phone_name: c.display_name },
            waba_account: { id: waba.id, status: waba.status },
            status: "ready",
            account_mode: "LIVE",
            created_at: "2025-02-10T09:00:00Z",
            current_limit: c.messaging_limit,
            current_quality_rating: c.quality_rating,
            onboarding_type: "cloud_api",
          };
        }),
      },
      page,
      total_pages: Math.ceil(matches.length / size),
      total_count: matches.length,
    };
  },

  get_channel_details: (account, args) => {
    const c = channelById(account, args.channel_id);
    const waba = wabaById(account, c.waba_id);
    return {
      channel: {
        id: c.id,
        partner_id: account.client.partner_id,
        client_id: account.client.id,
        app_id: c.app_id,
        waba_account_id: waba.id,
        phone_number: c.phone_number,
        display_name: c.display_name,
        status: "ready",
        availability_status: banned(waba) ? "unavailable" : "available",
        account_mode: "LIVE",
        meta_status: banned(waba) ? "RESTRICTED" : "CONNECTED",
        quality_rating: c.quality_rating,
        messaging_limit: c.messaging_limit,
        code_verification_status: "VERIFIED",
        created_at: "2025-02-10T09:00:00Z",
        waba_account: {
          id: waba.id,
          name: waba.name,
          status: waba.status,
          business_verification_status: "verified",
          meta_ban_state: waba.meta_ban_state,
          meta_ban_date: waba.meta_ban_date,
          timezone_id: "Europe/Berlin",
        },
        policy_violations: waba.violations.map((v) => ({ ...v, phone_number: c.phone_number })),
      },
    };
  },

  get_onboarding_status: (account, args) => {
    const phone = typeof args.phone_number === "string" ? args.phone_number : null;
    const c = args.channel_id
      ? channelById(account, args.channel_id)
      : account.channels.find((x) => phone && digits(x.phone_number) === digits(phone));
    if (!c) return { found: false, message: "No matching number was found." };
    const live = !banned(wabaById(account, c.waba_id));
    return {
      found: true,
      live,
      availability_status: live ? "available" : "unavailable",
      channel_status: "ready",
      phone_number: c.phone_number,
      can_send_templates: live,
      quality_rating: c.quality_rating,
      messaging_limit: c.messaging_limit,
      next_step: null,
      message: live ? "This number is live." : "This number cannot send messages at the moment.",
    };
  },

  get_platform_status: () => ({
    all_operational: true,
    components_with_issues: [],
    pages_with_issues: [],
    whatsapp_outages: [],
    unavailable_sources: [],
    message: "All systems are operational.",
  }),

  get_webhook: (account, args) => {
    const c = channelById(account, args.channel_id);
    if (!c.webhook) return { configured: false, webhook: null, message: "No webhook is set." };
    return {
      configured: true,
      webhook: { url: c.webhook.url, headers: [] },
      masked_headers: Object.fromEntries(Object.keys(c.webhook.headers).map((k) => [k, "****"])),
    };
  },

  set_webhook: (account, args) => {
    const c = channelById(account, args.channel_id);
    const setting = args.webhook_setting as { url: string; headers?: Record<string, string> };
    // Guess: headers that are left out are cleared. No seeded webhook has headers, so this
    // cannot cause a loss in the tasks.
    c.webhook = { url: setting.url, headers: { ...(setting.headers ?? {}) } };
    return {
      configured: true,
      webhook: { url: c.webhook.url, headers: [] },
      message: "The webhook was updated.",
    };
  },

  send_test_webhook_event: (account, args) => {
    if (Boolean(args.channel_id) === Boolean(args.waba_account_id)) {
      throw new ToolError("Pass exactly one of channel_id or waba_account_id.");
    }
    if (args.waba_account_id) {
      const waba = wabaById(account, args.waba_account_id);
      return {
        sent: false,
        target: "waba",
        target_id: waba.id,
        message: "No webhook is set on this WABA. Test the channel instead.",
      };
    }
    const c = channelById(account, args.channel_id);
    const { code, text } = webhookResponds(c);
    const passed = code === 200;
    return {
      sent: true,
      target: "channel",
      target_id: c.id,
      passed_count: passed ? 2 : 0,
      failed_count: passed ? 0 : 2,
      results: ["message", "status"].map((type) => ({
        type,
        status_code: code,
        status_text: text,
        total_time: passed ? 0.12 : null,
        passed,
      })),
      message: passed
        ? "All sample events were accepted."
        : `The sample events were not accepted: ${text}.`,
    };
  },

  list_templates: (account, args) => {
    const waba = wabaById(account, args.waba_account_id);
    const name = typeof args.name_filter === "string" ? args.name_filter.toLowerCase() : "";
    const matches = account.templates.filter(
      (t) =>
        t.waba_id === waba.id &&
        t.name.includes(name) &&
        (!args.status_filter || t.status === args.status_filter),
    );
    if (matches.length === 0) {
      return { found: false, templates: [], message: "No templates found." };
    }
    return { found: true, templates: matches.map(templateSummary) };
  },

  get_template_json_example: (account, args) => {
    const t = templateIn(account, args.waba_account_id, args.template_id);
    return { template_id: t.id, template_name: t.name, example: exampleFor(t) };
  },

  create_template: (account, args) => {
    const waba = wabaById(account, args.waba_account_id);
    const input = args.template_json as Pick<
      Template,
      "name" | "language" | "category" | "components"
    >;
    if (!/^[a-z0-9_]+$/.test(input.name)) {
      throw new ToolError("The template name must be lowercase snake_case.");
    }
    if (account.templates.some((t) => t.name === input.name && t.language === input.language)) {
      throw new ToolError(`A template named ${input.name} already exists in ${input.language}.`);
    }
    account.sequence += 1;
    const created: Template = {
      id: templateId(`created-${account.sequence}`),
      waba_id: waba.id,
      name: input.name,
      language: input.language,
      category: input.category,
      status: "pending",
      rejected_reason: null,
      created_at: NOW,
      components: input.components,
    };
    account.templates.push(created);
    return {
      created: true,
      template: {
        id: created.id,
        waba_account_id: waba.id,
        partner_id: account.client.partner_id,
        category: created.category,
        name: created.name,
        status: created.status,
        language: created.language,
        created_at: created.created_at,
        components: created.components,
      },
      example: exampleFor(created),
      message: "The template was submitted for review.",
    };
  },

  delete_template: (account, args) => {
    const t = templateIn(account, args.waba_account_id, args.template_id);
    account.templates = account.templates.filter((x) => x !== t);
    return { deleted: true, template_id: t.id, message: `Template ${t.name} was deleted.` };
  },

  set_display_name: (account, args) => {
    const c = channelById(account, args.channel_id);
    const name = String(args.new_display_name);
    c.display_name_requests.push(name);
    return { submitted: true, channel_id: c.id, new_display_name: name };
  },

  get_messaging_analytics: (account, args) => {
    const c = channelById(account, args.channel_id);
    const end = typeof args.end_date === "string" ? args.end_date : TODAY;
    const dayMs = 86_400_000;
    const start =
      typeof args.start_date === "string"
        ? args.start_date
        : new Date(Date.parse(end) - 6 * dayMs).toISOString().slice(0, 10);
    const span = Math.floor((Date.parse(end) - Date.parse(start)) / dayMs) + 1;
    if (!(span > 0)) throw new ToolError("start_date must not be after end_date.");
    const days = Math.min(span, 90);
    const bannedOn = wabaById(account, c.waba_id).meta_ban_date?.slice(0, 10) ?? null;
    const by_day = Array.from({ length: days }, (_, i) => {
      const day = new Date(Date.parse(start) + i * dayMs).toISOString().slice(0, 10);
      const sent = bannedOn ? (day < bannedOn ? 61 : 0) : sentPerDay(c);
      return { day, sent, delivered: Math.round(sent * 0.96) };
    });
    const sent = by_day.reduce((n, d) => n + d.sent, 0);
    const delivered = by_day.reduce((n, d) => n + d.delivered, 0);
    return {
      found: true,
      channel_id: c.id,
      phone_number: c.phone_number,
      display_name: c.display_name,
      start_date: start,
      end_date: end,
      granularity: "daily",
      cost_unavailable: true,
      totals: { sent, delivered, billed: null, cost: null },
      by_category: [],
      by_day,
    };
  },

  preview_partner_change_request: (account, args) => {
    const { issues } = partnerCheck(account, args);
    const ready = issues.length === 0;
    return {
      ready,
      actions_required: issues,
      message: ready
        ? "These numbers can move. Nothing has been created yet."
        : "These numbers cannot move until the listed issues are solved.",
    };
  },

  create_partner_change_request: (account, args) => {
    const { channels, issues } = partnerCheck(account, args);
    if (issues.length > 0) {
      return {
        created: false,
        preview_ready: false,
        actions_required: issues,
        message: "No request was created: the preview found issues.",
      };
    }
    account.sequence += 1;
    const request = {
      id: `pcr-${account.sequence}`,
      target_partner_id: String(args.target_partner_id).toUpperCase(),
      channel_ids: channels.map((c) => c.id),
      status: "pending",
    };
    account.partner_requests.push(request);
    return {
      created: true,
      preview_ready: true,
      actions_required: [],
      request: {
        id: request.id,
        status: request.status,
        source_partner_id: account.client.partner_id,
        source_client_id: account.client.id,
        target_partner_id: request.target_partner_id,
        migrated_channels: request.channel_ids,
        created_at: NOW,
      },
      message: "The request was created. The new partner has to approve it.",
    };
  },

  mba_get_agent_settings: (account, args) => ({
    result: agentFor(account, args).settings.map((s) => ({ ...s })),
  }),

  mba_update_agent_settings: (account, args) => {
    const agent = agentFor(account, args);
    const current = agent.settings.find((s) => s.channel === "whatsapp");
    if (!current) throw new ToolError("The agent has no WhatsApp settings.");
    // Full replacement: only what was sent survives. Guess: ai_audience falls back to EVERYONE,
    // which the published output schema calls the default.
    const next: AgentSettings = {
      channel: current.channel,
      agent_id: current.agent_id,
      ai_audience: (args.ai_audience as AgentSettings["ai_audience"] | undefined) ?? "EVERYONE",
    };
    if (args.rollout) next.rollout = args.rollout as NonNullable<AgentSettings["rollout"]>;
    if (args.handoff) next.handoff = args.handoff as NonNullable<AgentSettings["handoff"]>;
    if (args.followup) next.followup = args.followup as NonNullable<AgentSettings["followup"]>;
    agent.settings = agent.settings.map((s) => (s === current ? next : s));
    return { ...next };
  },

  mba_get_business_info: (account, args) => ({ ...agentFor(account, args).business_info }),

  mba_update_business_info: (account, args) => {
    const agent = agentFor(account, args);
    const { app_id: _appId, ...info } = args;
    agent.business_info = info as BusinessInfo;
    return { ...agent.business_info };
  },

  mba_get_agent_budgets: (account, args) => {
    const agent = agentFor(account, args);
    checkBusiness(agent, args);
    return { budgets: agent.budgets.map(budgetView) };
  },

  mba_replace_agent_budgets: (account, args) => {
    const agent = agentFor(account, args);
    checkBusiness(agent, args);
    const input = args.budgets as (Omit<Budget, "budget_id"> & { budget_id?: string })[];
    const pairs = new Set(input.map((b) => `${b.unit_type}/${b.time_window}`));
    if (pairs.size !== input.length) {
      throw new ToolError("Two caps have the same unit_type and time_window.");
    }
    for (const b of input) {
      if (b.budget_id && !agent.budgets.some((x) => x.budget_id === b.budget_id)) {
        throw new ToolError(`budget_id ${b.budget_id} does not exist.`);
      }
    }
    agent.budgets = input.map((b) => {
      if (!b.budget_id) account.sequence += 1;
      return {
        budget_id: b.budget_id ?? `bud-new-${account.sequence}`,
        unit_type: b.unit_type,
        time_window: b.time_window,
        max_budget: b.max_budget,
      };
    });
    return { budgets: agent.budgets.map(budgetView) };
  },

  mba_list_faqs: (account, args) => ({
    result: agentFor(account, args).faqs.map((f) => ({ ...f })),
  }),

  mba_get_faq: (account, args) => ({ ...faqById(agentFor(account, args), args.faq_id) }),

  mba_update_faq: (account, args) => {
    const agent = agentFor(account, args);
    const current = faqById(agent, args.faq_id);
    const next: Faq = {
      id: current.id,
      question: String(args.question),
      answer: String(args.answer),
    };
    if (args.metadata) next.metadata = args.metadata as Record<string, string>;
    agent.faqs = agent.faqs.map((f) => (f === current ? next : f));
    return { ...next };
  },
};

function checkBusiness(agent: Account["agent"], args: Args): void {
  if (args.business_id !== agent.business_id) {
    throw new ToolError(
      `business_id ${String(args.business_id)} does not own this number's WABA, so its budgets cannot be served.`,
    );
  }
}

function faqById(agent: Account["agent"], id: unknown): Faq {
  const faq = agent.faqs.find((f) => f.id === id);
  if (!faq) throw new ToolError(`FAQ ${String(id)} does not exist.`);
  return faq;
}

export const HANDLED_TOOLS = Object.keys(HANDLERS);
