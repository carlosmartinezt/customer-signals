// Runs the analysis prompt on one call and checks every quote against the transcript.

import { claude, parseJson } from "./connections.ts";
import { config, type Json } from "./util.ts";

export type Signal = {
  title: string; priority: "P0" | "P1" | "P2"; ambiguity: "Low" | "Mid" | "High";
  customer_goal_and_experience: string; sentiment: string; workflow_stage: string; signal_type: string;
  platform_opportunity: string; follow_up_question: string; context_check: string; linear_url?: string;
  evidence: { quote: string; speaker: string; timestamp: string; quote_found?: boolean }[];
};
export type Analysis = { call_summary: string; signals: Signal[]; verified: Signal[]; excluded: Json[]; meta: Json };

export async function analyzeCall(prompt: string, contextPack: string, transcript: string): Promise<Analysis> {
  const r = await claude(config.model, prompt,
    `<context_pack>\n${contextPack}\n</context_pack>\n\n<transcript>\n${transcript}\n</transcript>`, 16000);
  const out = parseJson(r.text);
  const signals: Signal[] = out.signals ?? [];

  const plain = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
  const spoken = plain(transcript.replace(/^\[\d+:\d+(?::\d+)?\] [^:]+: /gm, "")); // transcript without "[mm:ss] Name:"
  for (const s of signals) {
    for (const e of s.evidence ?? []) e.quote_found = spoken.includes(plain(e.quote));
    if (!["P0", "P1", "P2"].includes(s.priority)) s.priority = "P2"; // the prompt says: when unsure, pick the lower one
    if (!["Low", "Mid", "High"].includes(s.ambiguity)) s.ambiguity = "Mid";
  }
  // A signal is verified when every quote is found word for word (ignoring case and punctuation).
  const verified = signals.filter((s) => s.evidence?.length && s.evidence.every((e) => e.quote_found));
  return { call_summary: out.call_summary ?? "", signals, verified, excluded: out.excluded ?? [], meta: { model: config.model, ms: r.ms, usage: r.usage } };
}
