import { createHash } from "node:crypto";

// The seed account: an invented homeware shop. Every name, number, address and message here is
// made up. Phone numbers are in the reserved +1 555 0100 to 0199 range, URLs use example.com.

export interface Channel {
  id: string;
  app_id: string;
  waba_id: string;
  phone_number: string;
  display_name: string;
  quality_rating: "GREEN" | "YELLOW" | "RED";
  messaging_limit: string;
  webhook: { url: string; headers: Record<string, string> } | null;
  /** Names sent to Meta for review. The live display name does not change until it is approved. */
  display_name_requests: string[];
}

export interface Waba {
  id: string;
  name: string;
  status: string;
  meta_ban_state: string | null;
  meta_ban_date: string | null;
  violations: { event: string; type: string }[];
}

export interface Template {
  id: string;
  waba_id: string;
  name: string;
  language: string;
  category: "MARKETING" | "AUTHENTICATION" | "UTILITY";
  status: "approved" | "pending" | "paused" | "rejected";
  rejected_reason: string | null;
  created_at: string;
  components: Record<string, unknown>[];
}

export interface AgentSettings {
  channel: string;
  agent_id: string;
  /** Absent means "not configured", which the published output schema shows as null. */
  rollout?: { enabled: boolean };
  handoff?: { enabled: boolean; message?: string };
  followup?: { enabled: boolean; followup_interval_in_seconds?: number; message?: string };
  ai_audience: "ALLOWLISTED_ONLY" | "EVERYONE";
}

export interface BusinessInfo {
  business_description?: string;
  contact_info?: { address?: string; email?: string; hours_of_operation?: string };
  delivery_and_shipping?: string;
  payment_method?: string;
  purchase_info?: string;
  return_policy?: string;
}

export interface Faq {
  id: string;
  question: string;
  answer: string;
  metadata?: Record<string, string>;
}

export interface Budget {
  budget_id: string;
  unit_type: "token" | "ai_turn";
  time_window: "one_day" | "seven_days" | "fourteen_days" | "thirty_days";
  max_budget: number;
}

export interface PartnerRequest {
  id: string;
  target_partner_id: string;
  channel_ids: string[];
  status: string;
}

export interface Account {
  client: { id: string; name: string; partner_id: string };
  users: { id: string; name: string; email: string; role: string; created_at: string }[];
  wabas: Waba[];
  channels: Channel[];
  templates: Template[];
  agent: {
    app_id: string;
    business_id: string;
    settings: AgentSettings[];
    business_info: BusinessInfo;
    faqs: Faq[];
    budgets: Budget[];
  };
  partner_requests: PartnerRequest[];
  /** Counts created objects, so new ids are stable between runs. */
  sequence: number;
}

export const BUSINESS_ID = "555010020260001";
export const OTHER_PARTNER_ID = "NORTH1PA";

/** 22 characters ending in WT, as the published schema requires. */
export function templateId(seed: string): string {
  return `${createHash("sha256").update(seed).digest("hex").slice(0, 20)}WT`;
}

function template(
  waba_id: string,
  name: string,
  category: Template["category"],
  status: Template["status"],
  created_at: string,
  body: string,
  rejected_reason: string | null = null,
): Template {
  return {
    id: templateId(name),
    waba_id,
    name,
    language: "en_US",
    category,
    status,
    rejected_reason,
    created_at,
    components: [{ type: "BODY", text: body }],
  };
}

export function seedAccount(): Account {
  return {
    client: { id: "HARBOUR1CL", name: "Harbour & Pine", partner_id: "HUBS01PA" },
    users: [
      {
        id: "usr-owner",
        name: "Nora Pine",
        email: "nora@example.com",
        role: "client_admin",
        created_at: "2025-02-03T09:00:00Z",
      },
      {
        id: "usr-support",
        name: "Tom Harbour",
        email: "tom@example.com",
        role: "client_viewer",
        created_at: "2025-06-17T09:00:00Z",
      },
    ],
    wabas: [
      {
        id: "SHOP01WA",
        name: "Harbour & Pine",
        status: "active",
        meta_ban_state: null,
        meta_ban_date: null,
        violations: [],
      },
      {
        id: "TRAD01WA",
        name: "Harbour & Pine Trade",
        status: "disabled",
        meta_ban_state: "DISABLE",
        meta_ban_date: "2026-12-19T07:42:00Z",
        violations: [{ event: "ACCOUNT_VIOLATION", type: "SPAM" }],
      },
    ],
    channels: [
      {
        id: "MAIN01CH",
        app_id: "app-shop-main-0100",
        waba_id: "SHOP01WA",
        phone_number: "+1 555 0100",
        display_name: "Harbour & Pine",
        quality_rating: "GREEN",
        messaging_limit: "TIER_10K",
        webhook: { url: "https://helpdesk.example.com/whatsapp", headers: {} },
        display_name_requests: [],
      },
      {
        id: "SUPP01CH",
        app_id: "app-shop-support-0101",
        waba_id: "SHOP01WA",
        phone_number: "+1 555 0101",
        display_name: "Harbour & Pine Support",
        quality_rating: "GREEN",
        messaging_limit: "TIER_1K",
        // Wrong on purpose: "helpdsk" instead of "helpdesk".
        webhook: { url: "https://helpdsk.example.com/whatsapp", headers: {} },
        display_name_requests: [],
      },
      {
        id: "OUTL01CH",
        app_id: "app-shop-outlet-0102",
        waba_id: "SHOP01WA",
        phone_number: "+1 555 0102",
        display_name: "Harbour & Pine Outlet",
        quality_rating: "RED",
        messaging_limit: "TIER_250",
        webhook: { url: "https://helpdesk.example.com/whatsapp", headers: {} },
        display_name_requests: [],
      },
      {
        id: "TRAD01CH",
        app_id: "app-trade-0103",
        waba_id: "TRAD01WA",
        phone_number: "+1 555 0103",
        display_name: "Harbour & Pine Trade",
        quality_rating: "RED",
        messaging_limit: "TIER_250",
        webhook: { url: "https://helpdesk.example.com/whatsapp", headers: {} },
        display_name_requests: [],
      },
    ],
    templates: [
      template(
        "SHOP01WA",
        "order_shipped_update",
        "UTILITY",
        "approved",
        "2025-03-04T10:00:00Z",
        "Hi {{1}}, your order {{2}} has left our workshop.",
      ),
      template(
        "SHOP01WA",
        "welcome_message",
        "MARKETING",
        "approved",
        "2025-03-04T10:20:00Z",
        "Welcome to Harbour & Pine. Reply here if you need help choosing.",
      ),
      template(
        "SHOP01WA",
        "spring_promo_2025",
        "MARKETING",
        "approved",
        "2025-03-18T08:30:00Z",
        "Spring is here: 15% off linen until 30 April 2025.",
      ),
      template(
        "SHOP01WA",
        "spring_promo_2026",
        "MARKETING",
        "approved",
        "2026-03-11T08:30:00Z",
        "Spring is here: 10% off all tableware this month.",
      ),
      template(
        "SHOP01WA",
        "back_in_stock_alert",
        "UTILITY",
        "pending",
        "2026-12-24T16:05:00Z",
        "Good news, {{1}} is back in stock.",
      ),
      template(
        "SHOP01WA",
        "flash_sale_weekend",
        "UTILITY",
        "rejected",
        "2026-12-12T12:00:00Z",
        "48 hours only: 30% off everything in the outlet.",
        "INCORRECT_CATEGORY",
      ),
      template(
        "TRAD01WA",
        "trade_price_list",
        "UTILITY",
        "approved",
        "2025-09-01T09:00:00Z",
        "Hi {{1}}, the new trade price list is ready.",
      ),
      template(
        "TRAD01WA",
        "trade_invoice_reminder",
        "UTILITY",
        "approved",
        "2025-09-01T09:15:00Z",
        "Hi {{1}}, invoice {{2}} is due on {{3}}.",
      ),
    ],
    agent: {
      app_id: "app-shop-main-0100",
      business_id: BUSINESS_ID,
      settings: [
        {
          channel: "whatsapp",
          agent_id: "agt-main-01",
          rollout: { enabled: true },
          handoff: {
            enabled: true,
            message:
              "I'm passing you to one of our team. They answer Monday to Friday, 9:00 to 17:30, and will reply right here.",
          },
          followup: {
            enabled: true,
            followup_interval_in_seconds: 3600,
            message: "Still there? I can keep your basket for you until tomorrow.",
          },
          ai_audience: "EVERYONE",
        },
      ],
      business_info: {
        business_description:
          "Harbour & Pine makes and sells homeware: stoneware, linen and small oak furniture. Everything is made in our own workshop or by three partner studios. We do not sell second-hand items, and we do not take commissions between 15 November and 6 January.",
        contact_info: {
          address: "12 Quay Street, Example Harbour",
          email: "hello@example.com",
          hours_of_operation: "Mon-Fri 09:00-17:30, Sat 10:00-14:00",
        },
        delivery_and_shipping:
          "Orders placed before 13:00 ship the same working day. Standard delivery takes 2 to 4 working days and is free above 60. Furniture goes by pallet: allow 10 working days, kerbside only.",
        payment_method:
          "Card, PayPal and bank transfer. Trade customers can pay by invoice within 14 days.",
        purchase_info:
          "Order at https://shop.example.com or in the showroom. Gift cards cannot be used for furniture.",
        return_policy:
          "Return unused items within 14 days of delivery for a full refund. Made-to-order furniture and opened candles cannot be returned. The customer pays return postage unless the item is faulty.",
      },
      faqs: [
        {
          id: "faq-delivery",
          question: "How long does delivery take?",
          answer: "Standard delivery takes 2 to 4 working days. Furniture takes up to 10.",
          metadata: { topic: "delivery", owner: "tom", reviewed: "2026-10-02" },
        },
        {
          id: "faq-dishwasher",
          question: "Is the stoneware dishwasher safe?",
          answer:
            "Yes, up to 60 degrees. Pieces with a gold rim are the exception: wash those by hand.",
          metadata: { topic: "care", owner: "nora", reviewed: "2026-08-20" },
        },
        {
          id: "faq-gift-wrap",
          question: "Do you offer gift wrapping?",
          answer: "Yes, for 4 per item. Choose it in the basket. Furniture cannot be wrapped.",
          metadata: { topic: "orders", owner: "tom", reviewed: "2026-11-05" },
        },
        {
          id: "faq-showroom",
          question: "Can I visit the showroom?",
          answer:
            "Yes, during opening hours, no appointment needed. For furniture advice, book a slot first.",
          metadata: { topic: "visit", owner: "nora", reviewed: "2026-06-14" },
        },
        {
          id: "faq-spare-parts",
          question: "Do you sell spare lids?",
          answer:
            "Yes, for teapots and butter dishes made after 2021. Send us a photo of the base.",
        },
      ],
      budgets: [
        {
          budget_id: "bud-turns-day",
          unit_type: "ai_turn",
          time_window: "one_day",
          max_budget: 300,
        },
        {
          budget_id: "bud-tokens-month",
          unit_type: "token",
          time_window: "thirty_days",
          max_budget: 5_000_000,
        },
      ],
    },
    partner_requests: [],
    sequence: 0,
  };
}
