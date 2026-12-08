// Step 4: Run analysis on one call and verify every quote against the transcript.
//
// Sends the context pack and transcript to Claude Opus using prompts/step_4_run_analysis.md
// (or verifies raw JSON produced by the Nexus agent in Routine mode).
// Only signals where every evidence quote appears word for word in the transcript
// (ignoring case and punctuation) are kept as verified.

import { claude, parseJson } from "../../../lib/connections.ts";
import { config, type Json } from "../../../lib/util.ts";

export type Signal = {
  title: string;
  one_liner: string;
  theme: string;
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

// Deterministic quote verification: checks every evidence quote word for word against the transcript.
// Needs no LLM call, so Nexus chats and Routines can verify agent-generated analysis JSON directly.
export function verifyAnalysis(parsed: Json, transcript: string, meta: Json = {}): Analysis {
  const signals: Signal[] = parsed.signals ?? [];

  // Normalize text so quotes match regardless of case, curly apostrophes, or punctuation.
  const normalize = (s: string) =>
    s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();

  // Strip "[mm:ss] Speaker: " prefixes so quotes spanning turns or inside turns still match.
  const spokenText = normalize(transcript.replace(/^\[\d+:\d+(?::\d+)?\] [^:]+: /gm, ""));

  const allowedThemes: string[] = config.themes ?? ["Other"];
  const themeByLower = new Map(allowedThemes.map((t) => [t.toLowerCase(), t]));

  for (const signal of signals) {
    for (const item of signal.evidence ?? []) {
      item.quote_found = spokenText.includes(normalize(item.quote));
    }
    if (!["P0", "P1", "P2"].includes(signal.priority)) signal.priority = "P2";
    if (!["Low", "Mid", "High"].includes(signal.ambiguity)) signal.ambiguity = "Mid";
    signal.theme = themeByLower.get(String(signal.theme ?? "").trim().toLowerCase()) ?? "Other";
    if (!signal.one_liner?.trim()) {
      const firstSentence = String(signal.customer_goal_and_experience ?? "").split(/(?<=[.!?])\s+/)[0] ?? "";
      signal.one_liner = firstSentence.slice(0, 180);
    }
  }

  const verified = signals.filter(
    (s) => s.evidence?.length && s.evidence.every((e) => e.quote_found),
  );

  return {
    call_summary: parsed.call_summary ?? "",
    signals,
    verified,
    excluded: parsed.excluded ?? [],
    meta,
  };
}

// Full Step 4 in direct API mode (uses Claude Opus via Replit AI Integrations).
export async function runAnalysis(
  analysisPrompt: string,
  contextPack: string,
  transcript: string,
): Promise<Analysis> {
  const userInput = `<context_pack>\n${contextPack}\n</context_pack>\n\n<transcript>\n${transcript}\n</transcript>`;
  const reply = await claude(config.model, analysisPrompt, userInput, 16000);
  const parsed = parseJson(reply.text);
  return verifyAnalysis(parsed, transcript, { model: config.model, ms: reply.ms, usage: reply.usage });
}
