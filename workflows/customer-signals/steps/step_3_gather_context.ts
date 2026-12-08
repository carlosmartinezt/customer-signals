// Step 3: Gather additional context and build the context pack.
//
// Collects background for a call from four sources:
//   - Salesforce: customer profile and open opportunities
//   - Notion: signals already logged for this customer
//   - Slack: recent messages from the customer's Slack channels (from the Notion Customers database)
//   - Linear: related issues searched using topics extracted from the transcript (optional)
//
// Uses two prompts (either via Claude Sonnet in direct mode, or by the Nexus agent in Routine mode):
//   - prompts/step_3a_extract_topics.md to pick topics to search in Linear
//   - prompts/step_3b_gather_additional_context.md to summarize Slack and Linear into JSON
//
// Saves the finished context pack into the call's Notion page (created in Step 2).

import { claude, linear, parseJson, salesforce, slack, soqlList } from "../../../lib/connections.ts";
import * as N from "../../../lib/notion.ts";
import {
  config, day, decodeHtml, fmtDay, log, sameAccount, sleep, template, today,
  type Json, type Pilot,
} from "../../../lib/util.ts";
import { isCustomerCall, type Call } from "./step_2_find_new_calls.ts";

export type ExtractedTopic = { topic: string; terms: string[] };

export type RawContextData = {
  profile: Json;
  pastCalls: Json[];
  existingSignals: { priority: string; title: string; date: string }[];
  slackHistory: string;
  topicNames: string[];
  linearResults: string | null;
};

export type ContextSummary = {
  slack?: string[];
  linear?: string[];
  gaps?: string[];
};

export type ContextResult = {
  profile: Json;
  slackHistory: string;
  contextPack: string;
};

// Writes the context pack into the Customer Calls page body in Notion.
export async function saveContextPackToNotion(
  callPageId: string,
  contextPack: string,
  dryRun: boolean,
): Promise<void> {
  if (dryRun) return;
  const blocks = [N.heading2("Context pack used"), ...N.markdownBlocks(contextPack)];
  await N.replacePageBlocks(callPageId, blocks);
}

// Fetches all deterministic context (Salesforce, Notion, Slack, Linear) using extracted topics.
// Needs no LLM call, so Nexus chats and Routines can run this directly.
export async function fetchContextData(
  call: Call,
  pilot: Pilot,
  allCalls: Json[],
  extractedTopics: ExtractedTopic[],
): Promise<RawContextData> {
  // 1. Customer profile and open opportunities from Salesforce.
  const [profile] = await salesforce(
    `SELECT Id, Name, Industry, NumberOfEmployees, Website, Associated_ACV__c, Renewal_Date__c,
            Active_Products__c, Support_SLA_Level__c, Account_Manager__r.Name, Replit_org_id__c,
            (SELECT Name, StageName, Amount, CloseDate FROM Opportunities WHERE IsClosed = false)
     FROM Account WHERE Id IN (${soqlList([pilot.salesforceId])})`,
  );

  // 2. Other customer calls in the last 120 days (from the Salesforce query in Step 2).
  const pastCalls = allCalls.filter(
    (c) =>
      sameAccount(c.Gong__Primary_Account__c, pilot.salesforceId) &&
      c.Gong__Call_ID__c !== call.id &&
      isCustomerCall(c),
  );

  // 3. Signals already logged in Notion for this customer (excluding this call if re-running).
  const existingSignals = await fetchExistingSignals(call.id, pilot.name);

  // 4. Customer Slack channel history for the last `config.slackDays` days.
  const slackHistory = await fetchSlackHistory(pilot);

  // 5. Search Linear for each extracted topic (optional).
  const topicNames = extractedTopics.map((t) => t.topic);
  const linearResults = await searchLinear(extractedTopics);

  return { profile, pastCalls, existingSignals, slackHistory, topicNames, linearResults };
}

// Assembles the markdown context pack from raw context data + the Step 3b summary JSON.
// Sections 1 to 4 are direct facts; sections 5 to 7 come from the summary.
export function assembleContextPack(
  call: Call,
  raw: RawContextData,
  summary: ContextSummary,
): string {
  const p = raw.profile ?? {};

  const money = (n: number) => (n ? `$${Math.round(n / 1000)}K` : "unknown");
  const people = (affiliation: string) =>
    call.parties
      .filter((x) => x.affiliation === affiliation && x.name)
      .map((x) => x.name + (x.title ? ` (${x.title})` : ""))
      .join(", ") || "none listed";
  const bullets = (items?: string[], empty = "none") =>
    items?.length ? items.map((x) => `- ${String(x).replace(/^[-*]\s*/, "")}`).join("\n") : `- ${empty}`;

  const company = String(p.Name ?? call.customer).replace(/\.$/, "");
  const opportunities =
    (p.Opportunities?.records ?? [])
      .map((o: Json) => `${o.Name} (${o.StageName}, ${money(o.Amount)}, close ${o.CloseDate})`)
      .join("; ") || "none";
  const pastCallLines =
    raw.pastCalls
      .map((c) => {
        const brief = decodeHtml(c.Gong__Call_Brief__c ?? "").replace(/\s+/g, " ").slice(0, 600) || "(no brief)";
        return `- ${fmtDay(c.Gong__Call_Start__c)}, ${decodeHtml(c.Gong__Title__c)}: ${brief}`;
      })
      .join("\n") || "- none";
  const existingSignalLines =
    raw.existingSignals.map((s) => `- ${s.priority}: ${s.title} (${s.date})`).join("\n") || "- none";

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
    pastCallLines,
    "",
    "## 4. Signals already logged for this customer (Notion)",
    "",
    existingSignalLines,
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

// Full Step 3 in direct API mode (uses Claude Sonnet via Replit AI Integrations).
export async function gatherContext(call: Call, pilot: Pilot, allCalls: Json[]): Promise<ContextResult> {
  const topicsPrompt = template("step_3a_extract_topics.md");
  const topicsReply = await claude(
    config.backgroundModel,
    topicsPrompt,
    `<transcript>\n${call.transcript}\n</transcript>`,
    2000,
  );
  const extractedTopics: ExtractedTopic[] = parseJson(topicsReply.text).topics ?? [];

  const raw = await fetchContextData(call, pilot, allCalls, extractedTopics);

  const linearNote =
    raw.linearResults === null
      ? 'Linear is not connected, so set linear to ["Linear not checked (not connected)"].'
      : "";
  const summaryPrompt = template("step_3b_gather_additional_context.md", { linearNote });
  const summaryInput =
    `<call_topics>\n${raw.topicNames.map((t) => "- " + t).join("\n")}\n</call_topics>\n\n` +
    `<linear_search_results>\n${raw.linearResults ?? "Linear not connected."}\n</linear_search_results>\n\n` +
    `<slack>\n${raw.slackHistory || "No messages."}\n</slack>`;

  const summary: ContextSummary = parseJson(
    (await claude(config.backgroundModel, summaryPrompt, summaryInput, 4000)).text,
  );

  const contextPack = assembleContextPack(call, raw, summary);
  return { profile: raw.profile, slackHistory: raw.slackHistory, contextPack };
}

async function queryByCustomer(databaseId: string, customerName: string): Promise<Json[]> {
  const safeName = customerName.replace(/,/g, "").trim();
  try {
    return await N.queryDatabase(databaseId, { property: "Customer", select: { equals: safeName } });
  } catch (e) {
    if (String(e).includes("not found for property")) return [];
    throw e;
  }
}

async function fetchExistingSignals(currentCallId: string, customerName: string) {
  const [notionCalls, notionSignals] = await Promise.all([
    queryByCustomer(config.notion.calls, customerName),
    queryByCustomer(config.notion.signals, customerName),
  ]);

  const callById = new Map(
    notionCalls.map((c) => [c.id, { gongId: N.prop(c, "Gong call ID"), date: N.prop(c, "Call date") }]),
  );

  return notionSignals
    .filter((s) => !(N.prop(s, "Call") ?? []).some((id: string) => callById.get(id)?.gongId === currentCallId))
    .map((s) => {
      const linkedDate = (N.prop(s, "Call") ?? []).map((id: string) => callById.get(id)?.date).find(Boolean);
      return {
        priority: N.prop(s, "Priority") ?? "?",
        title: N.prop(s, "Signal") ?? "",
        date: linkedDate ?? s.created_time?.slice(0, 10) ?? "?",
      };
    });
}

// Reads the customer's Slack channels (from the Notion Customers database) with thread replies.
async function fetchSlackHistory(pilot: Pilot): Promise<string> {
  const customerRows = await N.queryDatabase(config.notion.customers, {
    property: "Salesforce ID",
    rich_text: { contains: pilot.salesforceId.slice(0, 15) },
  });
  const channelIds = customerRows.flatMap((r) =>
    String(N.prop(r, "Slack channel IDs") ?? "").split(/[,\s]+/).filter(Boolean),
  );
  const oldest = String(Math.floor(Date.now() / 1000 - config.slackDays * 86400));

  const userNames = new Map<string, string>();
  const getUserName = async (msg: Json) => {
    if (!msg.user) return msg.username || msg.bot_profile?.name || "bot";
    if (!userNames.has(msg.user)) {
      try {
        const u = (await slack("users.info", { user: msg.user })).user;
        userNames.set(msg.user, u.real_name || u.name);
      } catch {
        userNames.set(msg.user, msg.user);
      }
    }
    return userNames.get(msg.user)!;
  };

  const cleanText = async (text: string) => {
    let out = text ?? "";
    const mentionedIds = new Set([...out.matchAll(/<@([A-Z0-9]+)>/g)].map((m) => m[1]));
    for (const userId of mentionedIds) {
      out = out.replaceAll(`<@${userId}>`, "@" + (await getUserName({ user: userId })));
    }
    return out
      .replace(/<#[A-Z0-9]+\|([^>]*)>/g, "#$1")
      .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
      .replace(/\n+/g, " ");
  };

  const formatTime = (ts: string) => new Date(Number(ts) * 1000).toISOString().slice(0, 16).replace("T", " ");

  const lines: string[] = [];
  for (const ch of channelIds) {
    let info: Json;
    try {
      info = (await slack("conversations.info", { channel: ch })).channel;
    } catch (e) {
      lines.push(`## ${ch}: can't read (${(e as Error).message})`, "");
      continue;
    }

    lines.push(`## #${info.name} (${ch}${info.is_ext_shared ? ", shared with customer" : ""})`);

    const messages: Json[] = [];
    let cursor = "";
    do {
      const res = await slack("conversations.history", {
        channel: ch,
        oldest,
        limit: "200",
        ...(cursor ? { cursor } : {}),
      });
      messages.push(...res.messages);
      cursor = res.response_metadata?.next_cursor;
      await sleep(1200);
    } while (cursor);

    for (const m of messages.reverse()) {
      if (m.subtype === "channel_join") continue;
      lines.push(`[${formatTime(m.ts)}] ${await getUserName(m)}: ${await cleanText(m.text)}`);
      if (m.reply_count) {
        const replies = await slack("conversations.replies", { channel: ch, ts: m.ts, limit: "200" });
        for (const reply of replies.messages.slice(1)) {
          lines.push(`    > [${formatTime(reply.ts)}] ${await getUserName(reply)}: ${await cleanText(reply.text)}`);
        }
        await sleep(1200);
      }
    }
    lines.push("");
  }

  return lines.join("\n");
}

// Searches Linear for each call topic. Returns null if Linear is not connected.
async function searchLinear(topics: ExtractedTopic[]): Promise<string | null> {
  const seen = new Set<string>();
  let out = "";
  try {
    for (const t of topics) {
      const found: string[] = [];
      for (const term of (t.terms ?? []).slice(0, 2)) {
        const res = await linear(
          `query($t: String!) {
            searchIssues(term: $t, first: 5) {
              nodes { identifier title url state { name } team { name } updatedAt }
            }
          }`,
          { t: term },
        );
        for (const issue of res.searchIssues.nodes) {
          if (seen.has(issue.identifier)) continue;
          seen.add(issue.identifier);
          found.push(
            `  - ${issue.identifier} ${issue.title} (${issue.state?.name}, ${issue.team?.name}, updated ${day(issue.updatedAt)}) ${issue.url}`,
          );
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
