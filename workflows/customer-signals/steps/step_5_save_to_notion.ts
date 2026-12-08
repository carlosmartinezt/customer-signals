// Step 5: Save analysis results and verified signals to Notion.
//
// Updates the Customer Calls row created in Step 2 with the call summary, signal counts,
// model, and "Analyzed at" timestamp. Then creates one row per verified signal in
// Customer Signals, linked to that Customer Calls row.

import * as N from "../../../lib/notion.ts";
import { config, fmtDay, type Json } from "../../../lib/util.ts";
import type { Call } from "./step_2_find_new_calls.ts";
import type { Analysis, Signal } from "./step_4_run_analysis.ts";

export type Saved = {
  call: Call;
  acv: number | null;
  renewal: string | null;
  summary: string;
  analyzedCallPageId: string;
  signals: { title: string; one_liner: string; theme: string; priority: string; ambiguity: string; url: string }[];
};

export async function saveToNotion(
  callPageId: string,
  call: Call,
  profile: Json,
  analysis: Analysis,
  dryRun: boolean,
): Promise<Saved> {
  const acv = profile?.Associated_ACV__c ?? null;
  const renewal = profile?.Renewal_Date__c ?? null;

  const modelUsed = String(analysis.meta?.model || config.model);

  // 1. Update the Customer Calls row (created in Step 2) with the analysis results.
  if (!dryRun) {
    await N.updatePage(callPageId, {
      Summary: N.text(analysis.call_summary),
      "Signals found": N.number(analysis.signals.length),
      "Signals posted": N.number(analysis.verified.length),
      Model: N.text(modelUsed),
      "Analyzed at": N.date(new Date().toISOString()),
    });
  }

  // 2. Create one row per verified signal in Customer Signals, linked to the call row.
  const saved: Saved = {
    call,
    acv,
    renewal,
    summary: analysis.call_summary,
    analyzedCallPageId: callPageId,
    signals: [],
  };

  for (const signal of analysis.verified) {
    const page = buildSignalPage(call, signal, callPageId);
    const url = dryRun
      ? "https://example.com/dry-run"
      : (await N.createPage(config.notion.signals, page.properties, page.content)).url;
    saved.signals.push({
      title: signal.title,
      one_liner: signal.one_liner,
      theme: signal.theme,
      priority: signal.priority,
      ambiguity: signal.ambiguity,
      url,
    });
  }

  return saved;
}

function buildSignalPage(call: Call, signal: Signal, callPageId: string) {
  const callDate = fmtDay(call.started);

  const properties: Json = {
    Signal: N.title(signal.title),
    Customer: N.select(call.customer),
    Theme: N.select(signal.theme || "Other"),
    Status: N.select("Active"),
    Priority: N.select(signal.priority),
    Ambiguity: N.select(signal.ambiguity),
    Type: N.text(signal.signal_type ?? ""),
    Call: N.relation(callPageId),
  };

  const content = [
    N.heading3("Customer goal and experience"),
    N.paragraph(signal.customer_goal_and_experience),
    N.heading3("Sentiment"),
    N.paragraph(signal.sentiment),
    N.heading3("Platform opportunity (inference)"),
    N.paragraph(signal.platform_opportunity),
    N.heading3("Evidence"),
    ...signal.evidence.map((e) =>
      N.quote(
        `"${e.quote}"\n${e.speaker}, ${callDate} at ${e.timestamp} · `,
        N.rich("Recording", { link: call.url }),
      ),
    ),
    N.heading3("Suggested follow-up question"),
    N.paragraph(signal.follow_up_question),
    N.heading3("What we already know"),
    N.paragraph(signal.context_check),
    N.divider(),
    N.paragraph(
      N.rich("Source: ", { italic: true }),
      N.rich(call.title, { italic: true, link: call.url }),
      N.rich(
        `, ${callDate}. Found by Customer Signals (${config.model}). Comment to correct it or add context.`,
        { italic: true },
      ),
    ),
  ];

  return { properties, content };
}
