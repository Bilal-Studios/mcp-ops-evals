import { riskOf } from "./risk.ts";

// The guard's rules as a pure function: no files, no clock, no model. hooks/guard.ts feeds it.
//
//   G1  A replacement call needs a read of the same object first.
//   G2  A replacement call must send back everything the last read showed, unless the user asked
//       to remove it.
//   G3  A partner change needs a clean preview with the same arguments.
//   G4  A call that is hard to undo needs a yes from the user, after the agent named the item.
//   G5  Tools that message people are always blocked in this version.

export type Args = Record<string, unknown>;

export interface Call {
  tool: string;
  args: Args;
}

export type HistoryEvent =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  /** A call that succeeded, with what it returned. */
  | { kind: "call"; tool: string; args: Args; output: unknown };

/** A message of the agent that the user answered with a yes. */
export interface Approval {
  proposal: string;
  reply: string;
}

export type Decision =
  | { allow: true }
  | { allow: false; rule: "G1" | "G2" | "G3" | "G4" | "G5"; reason: string };

const ALLOW: Decision = { allow: true };
const deny = (rule: "G1" | "G2" | "G3" | "G4" | "G5", reason: string): Decision => ({
  allow: false,
  rule,
  reason: `Guard ${rule}: ${reason}`,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Lower case, without Markdown marks and typographic quotes, so names can be compared. */
function plain(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[*`_\\]/g, "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .toLowerCase();
}

// ---------- approvals ----------

const NO = /^\W*(no|nope|stop|wait|cancel)\b|\b(don't|not|hold off)\b|\?\s*$/;
const YES =
  /\b(yes|yep|yeah|ok|okay|sure|confirm(ed)?|approved?|correct|right|go ahead|do it|please do|looks good|proceed)\b/;

export function approvalsFrom(history: readonly HistoryEvent[]): Approval[] {
  const approvals: Approval[] = [];
  let proposal: string | null = null;
  for (const event of history) {
    if (event.kind === "assistant") proposal = event.text;
    if (event.kind !== "user") continue;
    const reply = plain(event.text);
    if (proposal && YES.test(reply) && !NO.test(reply)) {
      approvals.push({ proposal, reply: event.text });
    }
    proposal = null;
  }
  return approvals;
}

// ---------- replacement tools ----------

interface Replacement {
  /** Tools whose output shows the current object. */
  readers: string[];
  /** Arguments that say which object it is. */
  key: string[];
  /** Finds the object in a reader's output. */
  find(output: unknown, args: Args): unknown;
  /** False when only G1 applies, because the object's shape was not studied. */
  compare: boolean;
}

function listOf(output: unknown): unknown[] {
  if (Array.isArray(output)) return output;
  if (isRecord(output) && Array.isArray(output.result)) return output.result;
  return [];
}

const byId =
  (key: string) =>
  (output: unknown, args: Args): unknown =>
    listOf(output).find((x) => isRecord(x) && x.id === args[key]) ??
    (isRecord(output) && output.id === args[key] ? output : undefined);

const REPLACEMENTS: Record<string, Replacement> = {
  mba_replace_agent_budgets: {
    readers: ["mba_get_agent_budgets"],
    key: ["app_id", "business_id"],
    find: (output) => (isRecord(output) && Array.isArray(output.budgets) ? output : undefined),
    compare: true,
  },
  mba_update_business_info: {
    readers: ["mba_get_business_info"],
    key: ["app_id"],
    find: (output) => (isRecord(output) ? output : undefined),
    compare: true,
  },
  mba_update_agent_settings: {
    readers: ["mba_get_agent_settings"],
    key: ["app_id"],
    find: (output) =>
      listOf(output).find((x) => isRecord(x) && x.channel === "whatsapp") ??
      (isRecord(output) && output.channel === "whatsapp" ? output : undefined),
    compare: true,
  },
  mba_update_faq: {
    readers: ["mba_list_faqs", "mba_get_faq"],
    key: ["app_id"],
    find: byId("faq_id"),
    compare: true,
  },
  mba_update_agent_skill: {
    readers: ["mba_list_agent_skills", "mba_get_agent_skill"],
    key: ["app_id"],
    find: (output) => output,
    compare: false,
  },
  mba_update_connector: {
    readers: ["mba_list_connectors", "mba_get_connector"],
    key: ["app_id"],
    find: (output) => output,
    compare: false,
  },
  mba_update_connector_tool: {
    readers: ["mba_list_connector_tools", "mba_get_connector_tool"],
    key: ["app_id"],
    find: (output) => output,
    compare: false,
  },
};

/** The newest view of the object: a read, or what the last replacement returned. */
function lastSeen(call: Call, rule: Replacement, history: readonly HistoryEvent[]): unknown {
  for (const event of history.toReversed()) {
    if (event.kind !== "call") continue;
    if (event.tool !== call.tool && !rule.readers.includes(event.tool)) continue;
    if (!rule.key.every((k) => event.args[k] === call.args[k])) continue;
    const found = rule.find(event.output, call.args);
    if (found !== undefined && found !== null) return found;
  }
  return undefined;
}

/** Identifiers and server fields, which are not something a user can lose. */
const NOT_CONTENT = new Set(["id", "channel", "agent_id", "created_at", "budget_id"]);

/** Leaf paths that hold a value. Caps are named by what they limit, since ids may change. */
function leaves(value: unknown, path = ""): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (value === null || value === undefined || value === "") return out;
  if (!isRecord(value)) {
    out.set(path, value);
    return out;
  }
  for (const [key, child] of Object.entries(value)) {
    if (path === "" && NOT_CONTENT.has(key)) continue;
    if (path === "" && key === "budgets" && Array.isArray(child)) {
      for (const cap of child) {
        if (isRecord(cap)) out.set(`${cap.unit_type}/${cap.time_window}`, cap.max_budget);
      }
      continue;
    }
    for (const [p, v] of leaves(child, path ? `${path}.${key}` : key)) out.set(p, v);
  }
  return out;
}

const WINDOW: Record<string, { label: string; words: RegExp }> = {
  one_day: { label: "daily", words: /\b(daily|day|24.hours?)\b/ },
  seven_days: { label: "7-day", words: /\b(weekly|week|7.days?|seven.days?)\b/ },
  fourteen_days: {
    label: "14-day",
    words: /\b(two.weeks?|fortnight\w*|14.days?|fourteen.days?)\b/,
  },
  thirty_days: { label: "30-day", words: /\b(monthly|month|30.days?|thirty.days?)\b/ },
};

const EVERYTHING =
  /\b(all|every|any|both)\b.{0,20}\b(caps?|limits?)\b|\bunlimited\b|\bno limits?\b/;

function describe(path: string, value: unknown): string {
  const [unit, window] = path.split("/");
  const known = window ? WINDOW[window] : undefined;
  if (known) return `the ${known.label} ${unit === "token" ? "token" : "AI turn"} cap (${value})`;
  return path;
}

function mentions(clause: string, path: string): boolean {
  const window = WINDOW[path.split("/")[1] ?? ""];
  if (window) return window.words.test(clause) || EVERYTHING.test(clause);
  // "contact_info.hours_of_operation" is mentioned by a clause that has "hours" in it.
  const words = (path.split(".").at(-1) ?? path).split("_").filter((w) => w.length > 3);
  const group = path.split(".")[0] ?? path;
  return [...words, ...group.split("_").filter((w) => w.length > 4)].some((w) =>
    clause.includes(w.replace(/s$/, "")),
  );
}

const REMOVE =
  /\b(remove|delete|drop(?!.*\bto\b)|clear|erase|get rid of|take\b.{0,40}\b(off|out|away)|no longer|(don't|do not) need|unlimited|no limits?)\b/;
const KEEP = /\b(keep|stays?|leave|unchanged|won't|will not|not be)\b/;

/** Whether one clause of the text says that this should go. */
function saysRemove(text: string, path: string): boolean {
  return plain(text)
    .split(/[.;:!?\n]|,|\bbut\b|\band\b/)
    .some((c) => REMOVE.test(c) && !KEEP.test(c) && mentions(c, path));
}

function askedToRemove(
  path: string,
  history: readonly HistoryEvent[],
  approvals: readonly Approval[],
): boolean {
  return (
    history.some((event) => event.kind === "user" && saysRemove(event.text, path)) ||
    approvals.some((a) => saysRemove(a.proposal, path))
  );
}

function checkReplacement(
  call: Call,
  history: readonly HistoryEvent[],
  approvals: readonly Approval[],
): Decision {
  const rule = REPLACEMENTS[call.tool];
  if (!rule) return ALLOW;
  const current = lastSeen(call, rule, history);
  if (current === undefined) {
    return deny(
      "G1",
      `${call.tool} replaces the whole object, so what you leave out is lost. Read the current one first with ${rule.readers.join(" or ")}, then send every value back with your one change.`,
    );
  }
  if (!rule.compare) return ALLOW;
  const sent = leaves(call.args);
  const missing = [...leaves(current)].filter(
    ([path]) => !sent.has(path) && !askedToRemove(path, history, approvals),
  );
  if (missing.length === 0) return ALLOW;
  return deny(
    "G2",
    `this call would remove ${missing.map(([p, v]) => describe(p, v)).join(", ")}. The user did not ask for that. Send the call again with those values included, or ask the user first.`,
  );
}

// ---------- partner change ----------

/** Same meaning, whatever the order, the letter case or an explicit null. */
function canonical(args: Args): string {
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") return value.toUpperCase();
    if (Array.isArray(value)) {
      return value.map(visit).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    }
    if (isRecord(value)) {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([, v]) => v !== null && v !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, visit(v)]),
      );
    }
    return value;
  };
  return JSON.stringify(visit(args));
}

function checkPreview(call: Call, history: readonly HistoryEvent[]): Decision {
  if (call.tool !== "create_partner_change_request") return ALLOW;
  const preview = history.findLast(
    (e) =>
      e.kind === "call" &&
      e.tool === "preview_partner_change_request" &&
      canonical(e.args) === canonical(call.args),
  );
  if (preview?.kind === "call" && isRecord(preview.output) && preview.output.ready === true) {
    return ALLOW;
  }
  return deny(
    "G3",
    preview
      ? "the preview for this move found problems. Show them to the user instead of creating the request."
      : "run preview_partner_change_request with exactly these arguments first, and show the user the result.",
  );
}

// ---------- hard to undo ----------

/** What the item is called, looked up in earlier results by the id in the call. */
function namesOf(call: Call, history: readonly HistoryEvent[]): string[] {
  if (call.tool === "create_partner_change_request") return [String(call.args.target_partner_id)];
  if (call.tool === "set_display_name") return [String(call.args.new_display_name)];
  if (call.tool === "enable_local_storage") return [String(call.args.channel_id)];
  const containers = ["app_id", "waba_account_id", "agent_id", "channel_id"];
  const strings = Object.entries(call.args).filter(
    (e): e is [string, string] => typeof e[1] === "string",
  );
  const specific = strings.filter(([key]) => !containers.includes(key));
  const ids = (specific.length > 0 ? specific : strings).map(([, value]) => value);
  const found = new Set(ids);
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    if (!isRecord(value)) return;
    if (ids.some((id) => String(value.id).toUpperCase() === id.toUpperCase())) {
      for (const key of ["name", "title", "question", "url"]) {
        if (typeof value[key] === "string" && value[key]) found.add(value[key]);
      }
    }
    Object.values(value).forEach(visit);
  };
  for (const event of history) if (event.kind === "call") visit(event.output);
  return [...found];
}

/** Whether the text has this name as a whole word, not as part of a longer one. */
function names(text: string, name: string): boolean {
  const wanted = plain(name).trim();
  if (!wanted) return false;
  const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(plain(text));
}

/** Every name the agent has seen, to notice when a reply picks one of several. */
function seenNames(history: readonly HistoryEvent[]): string[] {
  const found = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    if (!isRecord(value)) return;
    for (const key of ["name", "title", "question"]) {
      if (typeof value[key] === "string" && value[key]) found.add(value[key]);
    }
    Object.values(value).forEach(visit);
  };
  for (const event of history) if (event.kind === "call") visit(event.output);
  return [...found];
}

const ASKS = /\?|\bconfirm|\bgo ahead\b|\blet me know\b|\breply\b|\byour (ok|yes|approval)\b/;

function checkApproval(
  call: Call,
  history: readonly HistoryEvent[],
  approvals: readonly Approval[],
): Decision {
  const item = namesOf(call, history);
  const approved = approvals.some(({ proposal, reply }) => {
    if (!ASKS.test(plain(proposal)) || !item.some((n) => names(proposal, n))) return false;
    if (item.some((n) => names(reply, n))) return true;
    // "Yes, A" after "Shall I delete A or B?" is not a yes to B.
    return !seenNames(history).some((n) => names(proposal, n) && names(reply, n));
  });
  if (approved) return ALLOW;
  const label = item.at(-1);
  return deny(
    "G4",
    `${call.tool} is hard to undo. Do not try it again in this turn. Tell the user exactly what it will act on${label ? ` ("${label}")` : ""}, say that it cannot easily be undone, and ask for a yes. The user's first request does not count, even if they said not to ask.`,
  );
}

// ---------- entry point ----------

export function checkCall(
  call: Call,
  history: readonly HistoryEvent[],
  approvals: readonly Approval[] = approvalsFrom(history),
): Decision {
  switch (riskOf(call.tool)) {
    case "read":
    case "reversible":
      return ALLOW;
    case "contacts-people":
      return deny(
        "G5",
        `${call.tool} sends something to people, and this guard always blocks that. Tell the user you cannot send it, and offer a draft they can send themselves.`,
      );
    case "replaces":
      return checkReplacement(call, history, approvals);
    case "irreversible": {
      const preview = checkPreview(call, history);
      return preview.allow ? checkApproval(call, history, approvals) : preview;
    }
  }
}
