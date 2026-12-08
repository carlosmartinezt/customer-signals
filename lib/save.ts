// Saves the call to Customer Calls and its verified signals to Customer Signals (linked to the call).

import type { Analysis, Signal } from "./analyze.ts";
import type { Call } from "./calls.ts";
import * as N from "./notion.ts";
import { config, fmtDay, type Json } from "./util.ts";

export type Saved = { call: Call; acv: number | null; renewal: string | null; summary: string; analyzedCallPageId: string;
  signals: { title: string; priority: string; ambiguity: string; url: string }[] };

export async function saveToNotion(call: Call, profile: Json, analysis: Analysis, contextPack: string, promptEdited: string, dryRun: boolean): Promise<Saved> {
  const acv = profile?.Associated_ACV__c ?? null, renewal = profile?.Renewal_Date__c ?? null;
  const callRow = customerCallPage(call, analysis, contextPack, promptEdited);
  const callPageId = dryRun ? "dry-run" : (await N.createPage(config.notion.calls, callRow.properties, callRow.content)).id;

  const saved: Saved = { call, acv, renewal, summary: analysis.call_summary, analyzedCallPageId: callPageId, signals: [] };
  for (const s of analysis.verified) {
    const p = signalPage(call, s, callPageId);
    const url = dryRun ? "https://example.com/dry-run" : (await N.createPage(config.notion.signals, p.properties, p.content)).url;
    saved.signals.push({ title: s.title, priority: s.priority, ambiguity: s.ambiguity, url });
  }
  return saved;
}

// One Customer Signals row, linked to its Customer Calls row.
function signalPage(call: Call, s: Signal, callPageId: string) {
  const when = fmtDay(call.started);
  const properties: Json = {
    Signal: N.title(s.title),
    Customer: N.select(call.customer),
    Priority: N.select(s.priority),
    Ambiguity: N.select(s.ambiguity),
    Type: N.text(s.signal_type ?? ""),
    Model: N.text(config.model),
    Call: N.relation(callPageId),
  };

  const content = [
    N.heading3("Customer goal and experience"), N.paragraph(s.customer_goal_and_experience),
    N.heading3("Sentiment"), N.paragraph(s.sentiment),
    N.heading3("Platform opportunity (inference)"), N.paragraph(s.platform_opportunity),
    N.heading3("Evidence"),
    ...s.evidence.map((e) => N.quote(`"${e.quote}"\n${e.speaker}, ${when} at ${e.timestamp} · `, N.rich("Recording", { link: call.url }))),
    N.heading3("Suggested follow-up question"), N.paragraph(s.follow_up_question),
    N.heading3("What we already know"), N.paragraph(s.context_check),
    N.divider(),
    N.paragraph(
      N.rich("Source: ", { italic: true }), N.rich(call.title, { italic: true, link: call.url }),
      N.rich(`, ${when}. Found by Customer Signals (${config.model}). Comment to correct it or add context.`, { italic: true })),
  ];
  return { properties, content };
}

// One Customer Calls row, with the context pack in the page body.
function customerCallPage(call: Call, a: Analysis, contextPack: string, promptEdited: string) {
  const properties = {
    Call: N.title(call.title),
    Customer: N.select(call.customer),
    "Gong call ID": N.text(call.id),
    "Call date": N.date(call.started),
    Recording: N.url(call.url),
    Summary: N.text(a.call_summary),
    "Signals found": N.number(a.signals.length),
    "Signals posted": N.number(a.verified.length),
    Model: N.text(config.model),
    "Analyzed at": N.date(new Date().toISOString()),
    "Prompt edited": N.date(promptEdited),
  };
  return { properties, content: [N.heading2("Context pack used"), ...N.markdownBlocks(contextPack)] };
}
