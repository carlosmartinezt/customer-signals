// Finding new calls (Gong data synced to Salesforce) and getting their transcripts (Gong API).

import { gong, salesforce, soqlList } from "./connections.ts";
import { prop, queryDatabase } from "./notion.ts";
import { config, decodeHtml, sameAccount, type Json, type Pilot } from "./util.ts";

export type Call = {
  id: string; customer: string; salesforceId: string; title: string; started: string; durationMin: number; url: string;
  parties: { name: string; title?: string; email?: string; affiliation: string }[];
  transcript: string; transcriptLines: number;
};

// A call counts if it's external, not private and at least 5 minutes long.
export const isCustomerCall = (r: Json) =>
  r.Gong__Scope__c === "External" && !r.Gong__Is_Private__c && (r.Gong__Call_Duration_sec__c ?? 0) >= 300;

// Gong calls with these accounts in the last 120 days, newest first (from Salesforce).
export async function recentCalls(pilots: Pilot[]): Promise<Json[]> {
  return salesforce(
    `SELECT Gong__Call_ID__c, Gong__Title__c, Gong__Call_Start__c, Gong__Scope__c, Gong__Is_Private__c,
     Gong__Call_Duration_sec__c, Gong__Primary_Account__c, Gong__Call_Brief__c
     FROM Gong__Gong_Call__c WHERE Gong__Primary_Account__c IN (${soqlList(pilots.map((p) => p.salesforceId))})
     AND Gong__Call_Start__c = LAST_N_DAYS:120 ORDER BY Gong__Call_Start__c DESC`);
}

// Gong call IDs already in Analyzed Calls.
export async function analyzedCallIds(): Promise<Set<string>> {
  return new Set((await queryDatabase(config.notion.analyzedCalls)).map((r) => prop(r, "Gong call ID")));
}

// New calls: in the last `days` days and not analyzed yet. With onlyCallId, just that call.
export async function findNewCalls(pilots: Pilot[], onlyCallId?: string) {
  const [calls, analyzed] = await Promise.all([recentCalls(pilots), analyzedCallIds()]);
  const since = Date.now() - config.days * 86400e3;
  const picked = onlyCallId
    ? calls.filter((c) => c.Gong__Call_ID__c === onlyCallId)
    : calls.filter((c) => isCustomerCall(c) && Date.parse(c.Gong__Call_Start__c) >= since && !analyzed.has(c.Gong__Call_ID__c));
  return {
    allCalls: calls,
    alreadyAnalyzed: (id: string) => analyzed.has(id),
    newCalls: picked.map((c) => ({ id: c.Gong__Call_ID__c as string, pilot: pilots.find((p) => sameAccount(p.salesforceId, c.Gong__Primary_Account__c))! })),
  };
}

// Call details and transcript from Gong. Returns null for private or internal calls, or calls without a transcript.
export async function getCall(id: string, pilot: Pilot): Promise<Call | null> {
  const g = (await gong("/v2/calls/extensive", { filter: { callIds: [id] }, contentSelector: { exposedFields: { parties: true } } })).calls[0];
  if (g.metaData.isPrivate || g.metaData.scope === "Internal") return null;
  const t = (await gong("/v2/calls/transcript", { filter: { callIds: [id] } })).callTranscripts?.[0];
  if (!t?.transcript?.length) return null;

  // One line per speaker turn: "[mm:ss] Name: text"
  const speakerName = new Map<string, string>(g.parties.filter((p: Json) => p.speakerId).map((p: Json) => [p.speakerId, p.name]));
  const lines: string[] = [];
  let last = "";
  for (const turn of t.transcript) {
    const who = speakerName.get(turn.speakerId) || "Unknown speaker";
    const said = turn.sentences.map((s: Json) => s.text).join(" ");
    if (who === last) lines[lines.length - 1] += " " + said;
    else lines.push(`[${mmss(turn.sentences[0].start)}] ${who}: ${said}`);
    last = who;
  }
  return {
    id, customer: pilot.name, salesforceId: pilot.salesforceId, title: decodeHtml(g.metaData.title),
    started: g.metaData.started, durationMin: Math.round(g.metaData.duration / 60), url: g.metaData.url,
    parties: g.parties.map((p: Json) => ({ name: p.name, title: p.title, email: p.emailAddress, affiliation: p.affiliation })),
    transcript: lines.join("\n") + "\n", transcriptLines: lines.length,
  };
}

function mmss(ms: number) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
