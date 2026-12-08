// Saves verified signals to Customer Signals and the call to Analyzed Calls.

import type { Analysis, Signal } from "./analyze.ts";
import type { Call } from "./calls.ts";
import * as N from "./notion.ts";
import { config, fmtDay, type Json } from "./util.ts";

export type Saved = { call: Call; acv: number | null; renewal: string | null; summary: string; analyzedCallPageId: string;
  signals: { title: string; priority: string; ambiguity: string; url: string }[] };

export async function saveToNotion(call: Call, profile: Json, analysis: Analysis, contextPack: string, promptEdited: string, dryRun: boolean): Promise<Saved> {
  const acv = profile?.Associated_ACV__c ?? null, renewal = profile?.Renewal_Date__c ?? null;
  const saved: Saved = { call, acv, renewal, summary: analysis.call_summary, analyzedCallPageId: "dry-run", signals: [] };
  for (const s of analysis.verified) {
    const p = signalPage(call, s, acv, renewal);
    const url = dryRun ? "https://example.com/dry-run" : (await N.createPage(config.notion.signals, p.properties, p.content)).url;
    saved.signals.push({ title: s.title, priority: s.priority, ambiguity: s.ambiguity, url });
  }
  const a = analyzedCallPage(call, analysis, contextPack, promptEdited);
  if (!dryRun) saved.analyzedCallPageId = (await N.createPage(config.notion.analyzedCalls, a.properties, a.content)).id;
  return saved;
}

// One Customer Signals row.
function signalPage(call: Call, s: Signal, acv: number | null, renewal: string | null) {
  const when = fmtDay(call.started);
  const properties: Json = {
    Signal: N.title(s.title),
    Customer: N.select(call.customer),
    Priority: N.select(s.priority),
    Ambiguity: N.select(s.ambiguity),
    Status: N.status("New"),
    Stage: N.text(s.workflow_stage ?? ""),
    Type: N.text(s.signal_type ?? ""),
    Call: N.url(call.url),
    "Call title": N.text(call.title),
    "Call date": N.date(call.started),
    "Gong call ID": N.text(call.id),
    Model: N.text(config.model),
  };
  if (acv) properties.ACV = N.number(acv);
  if (renewal) properties.Renewal = N.date(renewal);
  if (/^https:\/\/linear\.app\//.test(s.linear_url ?? "")) properties.Linear = N.url(s.linear_url!);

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
      N.rich(`, ${when}. Found by Customer Signals (${config.model}). Add yourself to +1 if this matters to you. Comment to correct it or add context.`, { italic: true })),
  ];
  return { properties, content };
}

// One Analyzed Calls row, with the context pack in the page body.
function analyzedCallPage(call: Call, a: Analysis, contextPack: string, promptEdited: string) {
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
