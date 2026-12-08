// Background for the context pack: Salesforce profile, past calls, signals already in Notion,
// the customer's Slack channels and related Linear work. Background helps judge what's new. It is never evidence.

import type { Call } from "./calls.ts";
import { isCustomerCall } from "./calls.ts";
import { claude, linear, parseJson, salesforce, slack, soqlList } from "./connections.ts";
import { prop, queryDatabase } from "./notion.ts";
import { config, day, decodeHtml, fmtDay, log, sameAccount, sleep, template, today, type Json, type Pilot } from "./util.ts";

export type Background = {
  profile: Json; pastCalls: Json[];
  existingSignals: { priority: string; title: string; date: string }[];
  slack: string; topics: string[]; linear: string | null;
};

export async function gatherBackground(call: Call, pilot: Pilot, allCalls: Json[]): Promise<Background> {
  const [profile] = await salesforce(
    `SELECT Id, Name, Industry, NumberOfEmployees, Website, Associated_ACV__c, Renewal_Date__c, Active_Products__c,
     Support_SLA_Level__c, Account_Manager__r.Name, Replit_org_id__c,
     (SELECT Name, StageName, Amount, CloseDate FROM Opportunities WHERE IsClosed = false)
     FROM Account WHERE Id IN (${soqlList([pilot.salesforceId])})`);
  const pastCalls = allCalls.filter((c) => sameAccount(c.Gong__Primary_Account__c, pilot.salesforceId) && c.Gong__Call_ID__c !== call.id && isCustomerCall(c));
  const [notionCalls, notionSignals] = await Promise.all([
    queryDatabase(config.notion.calls, { property: "Customer", select: { equals: pilot.name } }),
    queryDatabase(config.notion.signals, { property: "Customer", select: { equals: pilot.name } }),
  ]);
  const callById = new Map(notionCalls.map((c) => [c.id, { gongId: prop(c, "Gong call ID"), date: prop(c, "Call date") }]));
  const existingSignals = notionSignals
    .filter((s) => !(prop(s, "Call") ?? []).some((id: string) => callById.get(id)?.gongId === call.id))
    .map((s) => {
      const linkedDate = (prop(s, "Call") ?? []).map((id: string) => callById.get(id)?.date).find(Boolean);
      return {
        priority: prop(s, "Priority") ?? "?",
        title: prop(s, "Signal") ?? "", date: linkedDate ?? s.created_time?.slice(0, 10) ?? "?",
      };
    });
  const slackText = await slackHistory(pilot);
  const topics = parseJson((await claude(config.backgroundModel, template("step_3a_extract_topics.md"), `<transcript>\n${call.transcript}\n</transcript>`, 2000)).text).topics ?? [];
  return { profile, pastCalls, existingSignals, slack: slackText, topics: topics.map((t: Json) => t.topic), linear: await searchLinear(topics) };
}

// The context pack the analysis sees. Sections 1 to 4 are facts; 5 to 7 are summarized by a model.
export async function buildContextPack(call: Call, bg: Background): Promise<string> {
  const p = bg.profile ?? {};
  const money = (n: number) => (n ? `$${Math.round(n / 1000)}K` : "unknown");
  const people = (side: string) => call.parties.filter((x) => x.affiliation === side && x.name).map((x) => x.name + (x.title ? ` (${x.title})` : "")).join(", ") || "none listed";
  const bullets = (items?: string[], empty = "none") =>
    items?.length ? items.map((x) => `- ${String(x).replace(/^[-*]\s*/, "")}`).join("\n") : `- ${empty}`;

  const summary = parseJson((await claude(config.backgroundModel,
    template("step_3b_gather_additional_context.md", { linearNote: bg.linear === null ? "Linear is not connected, so set linear to [\"Linear not checked (not connected)\"]." : "" }),
    `<call_topics>\n${bg.topics.map((t) => "- " + t).join("\n")}\n</call_topics>\n\n` +
    `<linear_search_results>\n${bg.linear ?? "Linear not connected."}\n</linear_search_results>\n\n<slack>\n${bg.slack || "No messages."}\n</slack>`, 4000)).text);

  const company = String(p.Name ?? call.customer).replace(/\.$/, "");
  const opportunities = (p.Opportunities?.records ?? []).map((o: Json) => `${o.Name} (${o.StageName}, ${money(o.Amount)}, close ${o.CloseDate})`).join("; ") || "none";
  const pastCalls = bg.pastCalls.map((c) => `- ${fmtDay(c.Gong__Call_Start__c)}, ${decodeHtml(c.Gong__Title__c)}: ${decodeHtml(c.Gong__Call_Brief__c ?? "").replace(/\s+/g, " ").slice(0, 600) || "(no brief)"}`).join("\n") || "- none";
  const existingSignals = bg.existingSignals.map((s) => `- ${s.priority}: ${s.title} (${s.date})`).join("\n") || "- none";

  return [
    `# Context pack: ${call.title} (${fmtDay(call.started)})`,
    "",
    `Built ${today()}. Each section lists its source.`,
    "",
    "## 1. The call (Gong)",
    "",
    `- Gong: ${call.url} (${call.durationMin} min)`,
    `- Customer: ${people("External")}`,
    `- Replit: ${people("Internal")}`,
    `- Other or unknown: ${people("Unknown")}`,
    "- Full transcript: below (timestamps mm:ss from call start)",
    "",
    `## 2. Customer profile (Salesforce, ${today()})`,
    "",
    `- ${company}. ${p.Industry ?? "?"}. ${p.NumberOfEmployees ?? "?"} employees. ${p.Website ?? ""}`,
    `- ACV ${money(p.Associated_ACV__c)}. Renewal ${p.Renewal_Date__c ?? "unknown"}. Products: ${p.Active_Products__c ?? "unknown"}. Support: ${p.Support_SLA_Level__c ?? "unknown"}.`,
    `- Account manager: ${p.Account_Manager__r?.Name ?? "unknown"}. Replit org id: ${p.Replit_org_id__c ?? "unknown"}.`,
    `- Open opportunities: ${opportunities}`,
    "",
    "## 3. Other calls with this customer (Gong briefs, last 120 days)",
    "",
    pastCalls,
    "",
    "## 4. Signals already logged for this customer (Notion)",
    "",
    existingSignals,
    "",
    `## 5. Slack (customer channels, last ${config.slackDays} days)`,
    "",
    bullets(summary.slack, "no relevant Slack activity"),
    "",
    "## 6. Replit platform context (Linear)",
    "",
    bullets(summary.linear, "nothing found"),
    "",
    "## 7. Not included (gaps)",
    "",
    bullets(summary.gaps),
    "",
  ].join("\n");
}

// The customer's Slack channels (from Customer Slack Mapping), last `slackDays` days, with threads.
async function slackHistory(pilot: Pilot): Promise<string> {
  const rows = await queryDatabase(config.notion.mapping, { property: "Salesforce ID", rich_text: { contains: pilot.salesforceId.slice(0, 15) } });
  const channels = rows.flatMap((r) => String(prop(r, "Slack channel IDs") ?? "").split(/[,\s]+/).filter(Boolean));
  const oldest = String(Math.floor(Date.now() / 1000 - config.slackDays * 86400));
  const names = new Map<string, string>();
  const who = async (m: Json) => {
    if (!m.user) return m.username || m.bot_profile?.name || "bot";
    if (!names.has(m.user)) {
      try { const u = (await slack("users.info", { user: m.user })).user; names.set(m.user, u.real_name || u.name); }
      catch { names.set(m.user, m.user); }
    }
    return names.get(m.user)!;
  };
  const clean = async (s: string) => {
    let out = s ?? "";
    for (const u of new Set([...out.matchAll(/<@([A-Z0-9]+)>/g)].map((x) => x[1]))) out = out.replaceAll(`<@${u}>`, "@" + (await who({ user: u })));
    return out.replace(/<#[A-Z0-9]+\|([^>]*)>/g, "#$1").replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)").replace(/\n+/g, " ");
  };
  const time = (ts: string) => new Date(Number(ts) * 1000).toISOString().slice(0, 16).replace("T", " ");

  const out: string[] = [];
  for (const ch of channels) {
    let info: Json;
    try { info = (await slack("conversations.info", { channel: ch })).channel; }
    catch (e) { out.push(`## ${ch}: can't read (${(e as Error).message})`, ""); continue; }
    out.push(`## #${info.name} (${ch}${info.is_ext_shared ? ", shared with customer" : ""})`);
    const messages: Json[] = [];
    let cursor = "";
    do {
      const r = await slack("conversations.history", { channel: ch, oldest, limit: "200", ...(cursor ? { cursor } : {}) });
      messages.push(...r.messages);
      cursor = r.response_metadata?.next_cursor;
      await sleep(1200);
    } while (cursor);
    for (const m of messages.reverse()) {
      if (m.subtype === "channel_join") continue;
      out.push(`[${time(m.ts)}] ${await who(m)}: ${await clean(m.text)}`);
      if (m.reply_count) {
        const replies = await slack("conversations.replies", { channel: ch, ts: m.ts, limit: "200" });
        for (const x of replies.messages.slice(1)) out.push(`    > [${time(x.ts)}] ${await who(x)}: ${await clean(x.text)}`);
        await sleep(1200);
      }
    }
    out.push("");
  }
  return out.join("\n");
}

// Search Linear for each call topic. Returns null if Linear isn't connected.
async function searchLinear(topics: { topic: string; terms: string[] }[]): Promise<string | null> {
  const seen = new Set<string>();
  let out = "";
  try {
    for (const t of topics) {
      const found: string[] = [];
      for (const term of (t.terms ?? []).slice(0, 2)) {
        const r = await linear(`query($t: String!) { searchIssues(term: $t, first: 5) { nodes { identifier title url state { name } team { name } updatedAt } } }`, { t: term });
        for (const i of r.searchIssues.nodes) if (!seen.has(i.identifier)) {
          seen.add(i.identifier);
          found.push(`  - ${i.identifier} ${i.title} (${i.state?.name}, ${i.team?.name}, updated ${day(i.updatedAt)}) ${i.url}`);
        }
      }
      out += `- Topic: ${t.topic}\n${found.join("\n") || "  - no search results"}\n`;
    }
    return out;
  } catch (e) {
    log(`  Linear skipped: ${String((e as Error).message).slice(0, 160)}`);
    return null;
  }
}
