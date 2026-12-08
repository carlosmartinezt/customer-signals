// Step 4: Run analysis on one call and verify every quote against the transcript.
//
// Sends the context pack and transcript to Claude Opus using prompts/step_4_run_analysis.md.
// Only signals where every evidence quote appears word for word in the transcript
// (ignoring case and punctuation) are kept as verified.

import { claude, parseJson } from "../lib/connections.ts";
import { config, type Json } from "../lib/util.ts";

export type Signal = {
  title: string;
  priority: "P0" | "P1" | "P2";
  ambiguity: "Low" | "Mid" | "High";
  customer_goal_and_experience: string;
  sentiment: string;
  workflow_stage: string;
  signal_type: string;
  platform_opportunity: string;
  follow_up_question: string;
  context_check: string;
  linear_url?: string;
  evidence: { quote: string; speaker: string; timestamp: string; quote_found?: boolean }[];
};

export type Analysis = {
  call_summary: string;
  signals: Signal[];
  verified: Signal[];
  excluded: Json[];
  meta: Json;
};

export async function runAnalysis(
  analysisPrompt: string,
  contextPack: string,
  transcript: string,
): Promise<Analysis> {
  const userInput = `<context_pack>\n${contextPack}\n</context_pack>\n\n<transcript>\n${transcript}\n</transcript>`;
  const reply = await claude(config.model, analysisPrompt, userInput, 16000);
  const parsed = parseJson(reply.text);
  const signals: Signal[] = parsed.signals ?? [];

  // Normalize text so quotes match regardless of case, curly apostrophes, or punctuation.
  const normalize = (s: string) =>
    s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();

  // Strip "[mm:ss] Speaker: " prefixes so quotes spanning turns or inside turns still match.
  const spokenText = normalize(transcript.replace(/^\[\d+:\d+(?::\d+)?\] [^:]+: /gm, ""));

  for (const signal of signals) {
    for (const item of signal.evidence ?? []) {
      item.quote_found = spokenText.includes(normalize(item.quote));
    }
    if (!["P0", "P1", "P2"].includes(signal.priority)) signal.priority = "P2";
    if (!["Low", "Mid", "High"].includes(signal.ambiguity)) signal.ambiguity = "Mid";
  }

  const verified = signals.filter(
    (s) => s.evidence?.length && s.evidence.every((e) => e.quote_found),
  );

  return {
    call_summary: parsed.call_summary ?? "",
    signals,
    verified,
    excluded: parsed.excluded ?? [],
    meta: { model: config.model, ms: reply.ms, usage: reply.usage },
  };
}
