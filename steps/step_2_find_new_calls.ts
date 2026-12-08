// Step 2: Find new calls and get their transcripts.
//
// Reads Gong calls synced to Salesforce for the active pilots, skips calls already in
// Notion (Customer Calls), and fetches the full metadata and speaker-labeled transcript
// for each new call from Gong.

import { gong, salesforce, soqlList } from "../lib/connections.ts";
import { prop, queryDatabase } from "../lib/notion.ts";
import { config, decodeHtml, sameAccount, type Json, type Pilot } from "../lib/util.ts";

export type Call = {
  id: string;
  customer: string;
  salesforceId: string;
  title: string;
  started: string;
  durationMin: number;
  url: string;
  parties: { name: string; title?: string; email?: string; affiliation: string }[];
  transcript: string;
  transcriptLines: number;
};

// Keep only external, non-private calls of 5 minutes or longer.
export const isCustomerCall = (record: Json) =>
  record.Gong__Scope__c === "External" &&
  !record.Gong__Is_Private__c &&
  (record.Gong__Call_Duration_sec__c ?? 0) >= 300;

// Finds new calls in the last `config.days` days that are not yet in Customer Calls.
// When `onlyCallId` is passed, returns just that call (even if it is older or already analyzed).
export async function findNewCalls(pilots: Pilot[], onlyCallId?: string) {
  const [recentCalls, analyzedIds] = await Promise.all([
    fetchRecentCallsFromSalesforce(pilots),
    fetchAnalyzedCallIdsFromNotion(),
  ]);

  const cutoffMs = Date.now() - config.days * 86400e3;
  const matchedCalls = onlyCallId
    ? recentCalls.filter((c) => c.Gong__Call_ID__c === onlyCallId)
    : recentCalls.filter(
        (c) =>
          isCustomerCall(c) &&
          Date.parse(c.Gong__Call_Start__c) >= cutoffMs &&
          !analyzedIds.has(c.Gong__Call_ID__c),
      );

  return {
    allCalls: recentCalls,
    alreadyAnalyzed: (id: string) => analyzedIds.has(id),
    newCalls: matchedCalls.map((c) => ({
      id: c.Gong__Call_ID__c as string,
      pilot: pilots.find((p) => sameAccount(p.salesforceId, c.Gong__Primary_Account__c))!,
    })),
  };
}

// Fetches call details and transcript from Gong.
// Returns null if the call is private, internal, or has no transcript.
export async function getCall(id: string, pilot: Pilot): Promise<Call | null> {
  const detailsRes = await gong("/v2/calls/extensive", {
    filter: { callIds: [id] },
    contentSelector: { exposedFields: { parties: true } },
  });
  const callData = detailsRes.calls[0];
  if (callData.metaData.isPrivate || callData.metaData.scope === "Internal") return null;

  const transcriptRes = await gong("/v2/calls/transcript", { filter: { callIds: [id] } });
  const rawTranscript = transcriptRes.callTranscripts?.[0];
  if (!rawTranscript?.transcript?.length) return null;

  // Format one line per speaker turn: "[mm:ss] Name: text"
  const speakerName = new Map<string, string>(
    callData.parties.filter((p: Json) => p.speakerId).map((p: Json) => [p.speakerId, p.name]),
  );

  const lines: string[] = [];
  let lastSpeaker = "";
  for (const turn of rawTranscript.transcript) {
    const speaker = speakerName.get(turn.speakerId) || "Unknown speaker";
    const text = turn.sentences.map((s: Json) => s.text).join(" ");
    if (speaker === lastSpeaker) {
      lines[lines.length - 1] += " " + text;
    } else {
      lines.push(`[${formatTimestamp(turn.sentences[0].start)}] ${speaker}: ${text}`);
    }
    lastSpeaker = speaker;
  }

  return {
    id,
    customer: pilot.name,
    salesforceId: pilot.salesforceId,
    title: decodeHtml(callData.metaData.title),
    started: callData.metaData.started,
    durationMin: Math.round(callData.metaData.duration / 60),
    url: callData.metaData.url,
    parties: callData.parties.map((p: Json) => ({
      name: p.name,
      title: p.title,
      email: p.emailAddress,
      affiliation: p.affiliation,
    })),
    transcript: lines.join("\n") + "\n",
    transcriptLines: lines.length,
  };
}

// Gong calls with these pilot accounts from the last 120 days, newest first.
async function fetchRecentCallsFromSalesforce(pilots: Pilot[]): Promise<Json[]> {
  const accountIds = soqlList(pilots.map((p) => p.salesforceId));
  return salesforce(
    `SELECT Gong__Call_ID__c, Gong__Title__c, Gong__Call_Start__c, Gong__Scope__c, Gong__Is_Private__c,
            Gong__Call_Duration_sec__c, Gong__Primary_Account__c, Gong__Call_Brief__c
     FROM Gong__Gong_Call__c
     WHERE Gong__Primary_Account__c IN (${accountIds})
       AND Gong__Call_Start__c = LAST_N_DAYS:120
     ORDER BY Gong__Call_Start__c DESC`,
  );
}

// Gong call IDs that are already saved in the Notion Customer Calls database.
async function fetchAnalyzedCallIdsFromNotion(): Promise<Set<string>> {
  const rows = await queryDatabase(config.notion.calls);
  return new Set(rows.map((r) => prop(r, "Gong call ID")));
}

function formatTimestamp(ms: number) {
  const totalSeconds = Math.floor(ms / 1000);
  const mins = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const secs = String(totalSeconds % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}
