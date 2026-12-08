import path from "node:path";
import { defineWorkflow } from "agent-workflow";
import { config, isMondayInNewYork, save } from "../lib/util.ts";
import { refreshCustomers } from "../steps/step_1_refresh_customers.ts";
import { findNewCalls, getCall, saveCallToNotion, type Call } from "../steps/step_2_find_new_calls.ts";
import {
  assembleContextPack,
  fetchContextData,
  saveContextPackToNotion,
  type RawContext,
} from "../steps/step_3_gather_context.ts";
import { verifyAnalysis, type RawAnalysis } from "../steps/step_4_run_analysis.ts";
import { saveToNotion, type Saved } from "../steps/step_5_save_to_notion.ts";
import { updateNotionDigest } from "../steps/step_6_notion_digest.ts";
import { buildSlackRecap, postSlackRecap } from "../steps/step_6_slack_recap.ts";

interface CallEntry {
  id: string;
  pilot: boolean;
  callPageId: string;
  call: Call;
  transcriptPath: string;
}

export default defineWorkflow({
  name: "customer-signals",
  description: "Weekly/daily enterprise call analysis: Salesforce + Gong -> Notion Signals + Digest -> Slack recap.",
  steps: [
    {
      id: "refresh_and_find_calls",
      kind: "code",
      description: "Refresh Customers DB on Monday 9am ET and fetch unanalyzed $250K+ ACV Gong calls.",
      outputFile: "calls.json",
      requiredFields: ["calls", "allCalls"],
      async run(ctx) {
        const nyHour = Number(
          new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false }).format(new Date()),
        );
        if (isMondayInNewYork() && nyHour === 9) {
          await refreshCustomers(ctx.dryRun);
        }

        const { newCalls, allCalls } = await findNewCalls();
        const entries: CallEntry[] = [];
        for (const { id, pilot, pendingPageId } of newCalls) {
          const call = await getCall(id, pilot);
          if (!call) continue;
          const callDir = path.join(ctx.runDir, id);
          save(callDir, "transcript.txt", call.transcript);
          const callPageId = await saveCallToNotion(call, ctx.dryRun, pendingPageId);
          entries.push({
            id,
            pilot,
            callPageId,
            call,
            transcriptPath: path.join(callDir, "transcript.txt"),
          });
        }

        ctx.writeArtifact("calls.json", { calls: entries, allCalls });
        return {
          status: "pass",
          summary: `Found ${entries.length} unanalyzed call(s) in the last ${config.days}d.`,
          data: { count: entries.length },
          evidence: ["calls.json written"],
        };
      },
    },
    {
      id: "fetch_context",
      kind: "code",
      description: "Gather Salesforce, Notion, Slack, and optional Linear context for each call.",
      inputFile: "calls.json",
      outputFile: "context-inputs.json",
      requiredFields: ["items"],
      async run(ctx) {
        const { calls, allCalls } = ctx.readArtifact<{ calls: CallEntry[]; allCalls: any[] }>("calls.json");
        const items: { id: string; raw: RawContext; slackPath: string }[] = [];
        for (const entry of calls) {
          const raw = await fetchContextData(entry.call, entry.pilot, allCalls, []);
          const callDir = path.join(ctx.runDir, entry.id);
          save(callDir, "slack.txt", raw.slackHistory);
          items.push({ id: entry.id, raw, slackPath: path.join(callDir, "slack.txt") });
        }
        ctx.writeArtifact("context-inputs.json", { items });
        return {
          status: "pass",
          summary: `Fetched raw context for ${items.length} call(s).`,
          data: { count: items.length },
          evidence: ["context-inputs.json written"],
        };
      },
    },
    {
      id: "summarize_context",
      kind: "llm",
      description: "Summarize Slack/Linear context per call (or write empty summaries map if 0 calls).",
      promptFile: "prompts/step_3b_gather_additional_context.md",
      inputFile: "context-inputs.json",
      outputFile: "context-summaries.json",
      requiredFields: ["summaries"],
    },
    {
      id: "build_context_packs",
      kind: "code",
      description: "Assemble markdown context packs and save them to Notion Customer Calls pages.",
      inputFile: "context-summaries.json",
      outputFile: "analysis-inputs.json",
      requiredFields: ["items"],
      async run(ctx) {
        const { calls } = ctx.readArtifact<{ calls: CallEntry[] }>("calls.json");
        const { items: rawItems } = ctx.readArtifact<{ items: { id: string; raw: RawContext }[] }>("context-inputs.json");
        const { summaries } = ctx.readArtifact<{ summaries: Record<string, { slack: string[]; linear: string[] }> }>(
          "context-summaries.json",
        );

        const rawById = new Map(rawItems.map((x) => [x.id, x.raw]));
        const out: { id: string; customer: string; title: string; contextPackPath: string; transcriptPath: string }[] = [];

        for (const entry of calls) {
          const raw = rawById.get(entry.id)!;
          const summary = summaries[entry.id] ?? { slack: [], linear: ["Linear not checked (not connected)"] };
          const pack = assembleContextPack(entry.call, raw, summary);
          const callDir = path.join(ctx.runDir, entry.id);
          save(callDir, "context-pack.md", pack);
          await saveContextPackToNotion(entry.callPageId, pack, ctx.dryRun);
          out.push({
            id: entry.id,
            customer: entry.call.customer,
            title: entry.call.title,
            contextPackPath: path.join(callDir, "context-pack.md"),
            transcriptPath: entry.transcriptPath,
          });
        }

        ctx.writeArtifact("analysis-inputs.json", { items: out });
        return {
          status: "pass",
          summary: `Built ${out.length} context pack(s).`,
          data: { count: out.length },
          evidence: ["analysis-inputs.json written"],
        };
      },
    },
    {
      id: "analyze_calls",
      kind: "llm",
      description: "Extract customer signals with verbatim transcript quotes per call (or empty map if 0 calls).",
      promptFile: "prompts/step_4_run_analysis.md",
      inputFile: "analysis-inputs.json",
      outputFile: "analysis-raw.json",
      requiredFields: ["calls"],
    },
    {
      id: "verify_save_and_deliver",
      kind: "code",
      description: "Verify verbatim quotes, save signals to Notion, update Notion digest, and post Slack recaps.",
      inputFile: "analysis-raw.json",
      async run(ctx) {
        const { calls } = ctx.readArtifact<{ calls: CallEntry[] }>("calls.json");
        const { items: rawItems } = ctx.readArtifact<{ items: { id: string; raw: RawContext }[] }>("context-inputs.json");
        const { calls: rawAnalyses } = ctx.readArtifact<{ calls: Record<string, RawAnalysis> }>("analysis-raw.json");
        const rawById = new Map(rawItems.map((x) => [x.id, x.raw]));

        const results: Saved[] = [];
        for (const entry of calls) {
          const rawAnalysis = rawAnalyses[entry.id];
          if (!rawAnalysis) continue;
          const verified = verifyAnalysis(rawAnalysis, entry.call.transcript);
          const saved = await saveToNotion(
            entry.callPageId,
            entry.call,
            rawById.get(entry.id)!.profile,
            verified,
            ctx.dryRun,
          );
          results.push(saved);
        }

        const digest = await updateNotionDigest(results, ctx.dryRun);
        const recap = buildSlackRecap(results);
        ctx.writeArtifact("recap.json", { dryRun: ctx.dryRun, digest, messages: recap });

        if (!ctx.dryRun && recap.length > 0) {
          await postSlackRecap(recap);
        }

        return {
          status: "pass",
          summary: `Saved ${results.length} call(s), digest +${digest.addedCalls}, Slack recaps: ${recap.length}${ctx.dryRun ? " (dry run)" : ""}.`,
          data: { calls: results.length, digest, slackMessages: recap.length },
          evidence: ["recap.json written"],
        };
      },
    },
  ],
});
