// Step 2: Find new calls, get their transcripts, and create each call row in Notion.
//
// Reads Gong calls synced to Salesforce for all Customer accounts with ACV >= config.minAcv,
// checks Notion (Customer Calls) to skip calls that already have "Analyzed at" set, fetches
// the full metadata and speaker-labeled transcript from Gong, and creates the Customer Calls row.
// If an unfinished row (no "Analyzed at") already exists from an earlier run, it is reused.

import { gong, salesforce } from "../../../lib/connections.ts";
import * as N from "../../../lib/notion.ts";
import { config, decodeHtml, type Json, type Pilot } from "../../../lib/util.ts";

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

// Finds new calls in the last `config.days` days for Customer accounts with ACV >= `config.minAcv`
// that are not yet analyzed in Customer Calls.
// A call counts as analyzed once its Customer Calls row has "Analyzed at" set.
// When `onlyCallId` is passed, returns just that call (even if older, below minAcv, or already analyzed).
export async function findNewCalls(onlyCallId?: string) {
  const [recentCalls, callRows] = await Promise.all([
    fetchRecentCallsFromSalesforce(onlyCallId),
    fetchExistingCallRowsFromNotion(),
  ]);

  const cutoffMs = Date.now() - config.days * 86400e3;
  const matchedCalls = onlyCallId
    ? recentCalls.filter((c) => c.Gong__Call_ID__c === onlyCallId)
    : recentCalls.filter(
        (c) =>
          isCustomerCall(c) &&
          Date.parse(c.Gong__Call_Start__c) >= cutoffMs &&
          !callRows.analyzedIds.has(c.Gong__Call_ID__c),
      );

  return {
    allCalls: recentCalls,
    alreadyAnalyzed: (id: string) => callRows.analyzedIds.has(id),
    newCalls: matchedCalls.map((c) => {
      const id = c.Gong__Call_ID__c as string;
      const pilot: Pilot = {
        name: c.Gong__Primary_Account__r?.Name || "Unknown customer",
        salesforceId: c.Gong__Primary_Account__c,
        active: true,
      };
      return {
        id,
        pilot,
        // Reuse an unfinished Customer Calls row if a previous run stopped before Step 5.
        pendingPageId: callRows.pendingPageByGongId.get(id),
      };
    }),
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

// Creates the Customer Calls row in Notion with the call's basic details.
// Reuses `existingPageId` when retrying a call that stopped before Step 5.
export async function saveCallToNotion(
  call: Call,
  dryRun: boolean,
  existingPageId?: string,
): Promise<string> {
  if (dryRun) return "dry-run";
  if (existingPageId) return existingPageId;

  const properties = {
    Call: N.title(call.title),
    Customer: N.select(call.customer),
    "Gong call ID": N.text(call.id),
    "Call date": N.date(call.started),
    Recording: N.url(call.url),
  };

  const page = await N.createPage(config.notion.calls, properties);
  return page.id;
}

// Gong calls with Customer accounts (ACV >= config.minAcv) from the last 120 days, newest first.
// When onlyCallId is given, fetches that call's account history regardless of minAcv.
async function fetchRecentCallsFromSalesforce(onlyCallId?: string): Promise<Json[]> {
  if (onlyCallId) {
    const safeId = onlyCallId.replace(/'/g, "\\'");
    const target = await salesforce(
      `SELECT Gong__Primary_Account__c FROM Gong__Gong_Call__c WHERE Gong__Call_ID__c = '${safeId}' LIMIT 1`,
    );
    if (!target.length) return [];
    const acctId = target[0].Gong__Primary_Account__c;
    return salesforce(
      `SELECT Gong__Call_ID__c, Gong__Title__c, Gong__Call_Start__c, Gong__Scope__c, Gong__Is_Private__c,
              Gong__Call_Duration_sec__c, Gong__Primary_Account__c, Gong__Primary_Account__r.Name, Gong__Call_Brief__c
       FROM Gong__Gong_Call__c
       WHERE Gong__Primary_Account__c = '${acctId}'
         AND Gong__Call_Start__c = LAST_N_DAYS:120
       ORDER BY Gong__Call_Start__c DESC`,
    );
  }

  const minAcv = Number(config.minAcv ?? 0);
  const acvClause = minAcv > 0 ? `AND Gong__Primary_Account__r.Associated_ACV__c >= ${minAcv}` : "";
  return salesforce(
    `SELECT Gong__Call_ID__c, Gong__Title__c, Gong__Call_Start__c, Gong__Scope__c, Gong__Is_Private__c,
            Gong__Call_Duration_sec__c, Gong__Primary_Account__c, Gong__Primary_Account__r.Name, Gong__Call_Brief__c
     FROM Gong__Gong_Call__c
     WHERE Gong__Primary_Account__r.Type = 'Customer'
       ${acvClause}
       AND Gong__Call_Start__c = LAST_N_DAYS:120
     ORDER BY Gong__Call_Start__c DESC`,
  );
}

// Reads Customer Calls from Notion and separates completed rows from unfinished rows.
async function fetchExistingCallRowsFromNotion() {
  const rows = await N.queryDatabase(config.notion.calls);
  const analyzedIds = new Set<string>();
  const pendingPageByGongId = new Map<string, string>();

  for (const row of rows) {
    const gongId = N.prop(row, "Gong call ID");
    if (!gongId) continue;
    if (N.prop(row, "Analyzed at")) {
      analyzedIds.add(gongId);
    } else if (!pendingPageByGongId.has(gongId)) {
      pendingPageByGongId.set(gongId, row.id);
    }
  }

  return { analyzedIds, pendingPageByGongId };
}

function formatTimestamp(ms: number) {
  const totalSeconds = Math.floor(ms / 1000);
  const mins = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const secs = String(totalSeconds % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}
