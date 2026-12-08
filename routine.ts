// Customer Signals routine.
// Runs steps 1 through 6 in order, saving all outputs to a run folder under /tmp/customer-signals/.
// See README.md and AGENTS.md for both modes:
//   - Direct mode (when AI_INTEGRATIONS_ANTHROPIC_BASE_URL is available):
//       node routine.ts run [--dry] [--no-customers] [--call <gong id>]
//   - Nexus Chat / Routine mode (zero API keys needed; the Nexus agent runs the 3 prompts/*.md):
//       node routine.ts step1 [--dry]
//       node routine.ts step2 [--dry] [--call <gong id>]
//       node routine.ts step3-fetch <run folder> <gong id>
//       node routine.ts step3-save <run folder> <gong id>
//       node routine.ts step4-verify <run folder> <gong id>
//       node routine.ts step5 <run folder> <gong id>
//       node routine.ts step6 <run folder>
//   - Manual retry for posting (if a run was interrupted before posting):
//       node routine.ts post <run folder>

import fs from "node:fs";
import path from "node:path";
import { config, day, exists, isMondayInNewYork, load, log, newRunFolder, save, template } from "./lib/util.ts";
import { refreshCustomers } from "./steps/step_1_refresh_customers.ts";
import { findNewCalls, getCall, saveCallToNotion, type Call } from "./steps/step_2_find_new_calls.ts";
import {
  assembleContextPack,
  fetchContextData,
  gatherContext,
  saveContextPackToNotion,
} from "./steps/step_3_gather_context.ts";
import { runAnalysis, verifyAnalysis } from "./steps/step_4_run_analysis.ts";
import { saveToNotion, type Saved } from "./steps/step_5_save_to_notion.ts";
import { updateNotionDigest } from "./steps/step_6_notion_digest.ts";
import { buildSlackRecap, postSlackRecap } from "./steps/step_6_slack_recap.ts";
import * as N from "./lib/notion.ts";

// --- Direct mode (runs all 6 steps in one command when Replit AI Integrations is available) ---

async function run(dryRun: boolean, skipCustomers: boolean, onlyCallId?: string) {
  const folder = newRunFolder();
  log(`Run folder: ${folder}${dryRun ? " (dry run: nothing is saved to Notion or Slack)" : ""}`);

  if (isMondayInNewYork() && !skipCustomers && !onlyCallId) {
    await refreshCustomers(dryRun);
  }

  const pilots = onlyCallId ? config.pilots : config.pilots.filter((p) => p.active);
  const { newCalls, allCalls, alreadyAnalyzed } = await findNewCalls(pilots, onlyCallId);
  log(`Pilots: ${pilots.map((p) => p.name).join(", ")}. New calls: ${newCalls.length}.`);
  if (onlyCallId && !newCalls.length) {
    throw new Error(`Call ${onlyCallId} not found for any pilot in the last 120 days.`);
  }

  const analysisPrompt = template("step_4_run_analysis.md");
  const results: Saved[] = [];

  for (const { id, pilot, pendingPageId } of newCalls) {
    if (alreadyAnalyzed(id)) log(`Note: ${id} is already in Customer Calls. Analyzing it again.`);

    const call = await getCall(id, pilot);
    if (!call) {
      log(`${id}: skipped (private, internal or no transcript)`);
      continue;
    }

    log(`\n${day(call.started)}  ${call.customer}  ${call.title}  (${call.transcriptLines} transcript lines)`);
    const dir = `${folder}/${id}`;
    save(dir, "transcript.txt", call.transcript);

    const callPageId = await saveCallToNotion(call, dryRun, pendingPageId);

    log("  gathering context (Salesforce, Notion, Slack, Linear)...");
    const { profile, slackHistory, contextPack } = await gatherContext(call, pilot, allCalls);
    save(dir, "slack.txt", slackHistory);
    save(dir, "context-pack.md", contextPack);
    await saveContextPackToNotion(callPageId, contextPack, dryRun);

    log("  analyzing...");
    const analysis = await runAnalysis(analysisPrompt, contextPack, call.transcript);
    save(dir, "analysis.json", analysis);
    log(`  ${analysis.signals.length} signals, ${analysis.verified.length} verified. ${analysis.call_summary}`);
    for (const s of analysis.signals) {
      log(`  - ${s.priority} ${s.ambiguity} ${s.title}${analysis.verified.includes(s) ? "" : "  (quote not found, not saved)"}`);
    }

    results.push(await saveToNotion(callPageId, call, profile, analysis, dryRun));
  }

  const digest = await updateNotionDigest(results, dryRun);
  log(
    `Notion digest${dryRun ? " (dry run)" : ""}: +${digest.addedCalls} call(s), archived ${digest.archivedWeeks} old week(s) and ${digest.archivedDbSignals} old signal(s).`,
  );

  const recap = buildSlackRecap(results);
  save(folder, "recap.json", { dryRun, messages: recap });
  if (!recap.length) return log("\nNo new signals. Quiet day, nothing to post.");

  if (dryRun) {
    log("\n===== Slack recap preview (dry run) =====\n");
    for (const m of recap) log(`${m.text}\n\nThread:\n${m.thread}\n\n----`);
    return log("\nDry run: nothing posted.");
  }

  await post(folder);
}

// --- Nexus Chat / Routine mode (step-by-step commands, no Anthropic API key needed) ---

async function step2(dryRun: boolean, onlyCallId?: string) {
  const folder = newRunFolder();
  log(`Run folder: ${folder}${dryRun ? " (dry run: nothing is saved to Notion or Slack)" : ""}`);

  const pilots = onlyCallId ? config.pilots : config.pilots.filter((p) => p.active);
  const { newCalls, allCalls, alreadyAnalyzed } = await findNewCalls(pilots, onlyCallId);
  log(`Pilots: ${pilots.map((p) => p.name).join(", ")}. New calls: ${newCalls.length}.`);
  if (onlyCallId && !newCalls.length) {
    throw new Error(`Call ${onlyCallId} not found for any pilot in the last 120 days.`);
  }

  const calls: { id: string; customer: string; title: string; callPageId: string }[] = [];
  for (const { id, pilot, pendingPageId } of newCalls) {
    if (alreadyAnalyzed(id)) log(`Note: ${id} is already in Customer Calls. Analyzing it again.`);

    const call = await getCall(id, pilot);
    if (!call) {
      log(`${id}: skipped (private, internal or no transcript)`);
      continue;
    }

    const callPageId = await saveCallToNotion(call, dryRun, pendingPageId);
    const dir = `${folder}/${id}`;
    save(dir, "transcript.txt", call.transcript);
    save(dir, "call.json", { call, pilot, callPageId });
    calls.push({ id, customer: call.customer, title: call.title, callPageId });
    log(`  ${day(call.started)}  ${call.customer}  ${call.title}  (${call.transcriptLines} lines) -> Notion page ${callPageId}`);
  }

  save(folder, "run.json", { dryRun, allCalls, calls });
  log(`Saved ${calls.length} call(s) to ${folder}`);
}

async function step3Fetch(folder: string, callId: string) {
  const dir = `${folder}/${callId}`;
  const { allCalls } = load(folder, "run.json");
  const { call, pilot } = load(dir, "call.json");
  const topics = exists(dir, "topics.json") ? load(dir, "topics.json").topics ?? [] : [];

  log(`Fetching context for ${call.customer} - ${call.title} (${topics.length} topics)...`);
  const raw = await fetchContextData(call, pilot, allCalls, topics);
  save(dir, "slack.txt", raw.slackHistory);
  save(dir, "raw-context.json", raw);
  log(`Saved ${dir}/raw-context.json (Linear: ${raw.linearResults === null ? "not connected" : "checked"}, Slack: ${raw.slackHistory.length} chars)`);
}

async function step3Save(folder: string, callId: string) {
  const dir = `${folder}/${callId}`;
  const { dryRun } = load(folder, "run.json");
  const { call, callPageId } = load(dir, "call.json");
  const raw = load(dir, "raw-context.json");
  const summary = load(dir, "context-summary.json");

  const contextPack = assembleContextPack(call, raw, summary);
  save(dir, "context-pack.md", contextPack);
  await saveContextPackToNotion(callPageId, contextPack, dryRun);
  log(`Saved context pack to ${dir}/context-pack.md${dryRun ? " (dry run)" : ` and Notion page ${callPageId}`}`);
}

async function step4Verify(folder: string, callId: string) {
  const dir = `${folder}/${callId}`;
  const rawAnalysis = load(dir, "analysis-raw.json");
  const transcript = fs.readFileSync(path.join(dir, "transcript.txt"), "utf8");

  const analysis = verifyAnalysis(rawAnalysis, transcript, { model: "nexus-agent" });
  save(dir, "analysis.json", analysis);
  log(`${analysis.signals.length} signals, ${analysis.verified.length} verified. ${analysis.call_summary}`);
  for (const s of analysis.signals) {
    log(`  - ${s.priority} ${s.ambiguity} ${s.title}${analysis.verified.includes(s) ? "" : "  (quote not found, not saved)"}`);
  }
}

async function step5Save(folder: string, callId: string) {
  const dir = `${folder}/${callId}`;
  const { dryRun } = load(folder, "run.json");
  const { call, callPageId } = load(dir, "call.json") as { call: Call; callPageId: string };
  const { profile } = load(dir, "raw-context.json");
  const analysis = load(dir, "analysis.json");

  const saved = await saveToNotion(callPageId, call, profile, analysis, dryRun);
  save(dir, "saved.json", saved);
  log(`Saved ${saved.signals.length} verified signal(s) to Notion for ${call.customer} - ${call.title}${dryRun ? " (dry run)" : ""}`);
}

async function step6Recap(folder: string) {
  const { dryRun, calls } = load(folder, "run.json");
  const results: Saved[] = [];
  for (const c of calls) {
    const dir = `${folder}/${c.id}`;
    if (exists(dir, "saved.json")) results.push(load(dir, "saved.json"));
  }

  const digest = await updateNotionDigest(results, dryRun);
  log(
    `Notion digest${dryRun ? " (dry run)" : ""}: +${digest.addedCalls} call(s), archived ${digest.archivedWeeks} old week(s) and ${digest.archivedDbSignals} old signal(s).`,
  );

  const recap = buildSlackRecap(results);
  save(folder, "recap.json", { dryRun, messages: recap });
  if (!recap.length) return log("\nNo new signals. Quiet day, nothing to post.");

  if (dryRun) {
    log("\n===== Slack recap preview (dry run) =====\n");
    for (const m of recap) log(`${m.text}\n\nThread:\n${m.thread}\n\n----`);
    return log("\nDry run: nothing posted.");
  }

  await post(folder);
}

// --- Post to Slack ---

async function post(folder: string) {
  const { dryRun, messages } = load(folder, "recap.json");
  if (dryRun) throw new Error("This was a dry run. Nothing to post.");
  if (exists(folder, "posted.json")) throw new Error("Already posted from this run folder.");

  const posted: { customer: string; link: string }[] = [];
  await postSlackRecap(messages, (customer, link) => {
    posted.push({ customer, link });
    save(folder, "posted.json", posted);
    log(`${customer}: ${link}`);
  });
}

// --- Software factory backlog ---

async function listBacklog() {
  const backlogId: string | undefined = config.notion.backlog;
  if (!backlogId) throw new Error("config.notion.backlog is not set.");
  const rows = await N.queryDatabase(backlogId, {
    or: [
      { property: "Status", select: { equals: "Ready" } },
      { property: "Status", select: { equals: "Inbox" } },
      { property: "Status", select: { equals: "Needs Clarification" } },
    ],
  });
  if (!rows.length) return log("Backlog is empty (no Inbox, Needs Clarification, or Ready items).");
  for (const row of rows) {
    const title = N.prop(row, "Title") || "(untitled)";
    const status = N.prop(row, "Status") || "Inbox";
    const priority = N.prop(row, "Priority") || "-";
    const area = N.prop(row, "Area") || "-";
    const notes = N.prop(row, "Notes") || "";
    log(`[${status}] (${priority}, ${area}) ${title} — ${row.id}${notes ? `\n  Notes: ${notes}` : ""}`);
  }
}

// --- CLI ---

const [command, ...args] = process.argv.slice(2);
const has = (flag: string) => args.includes(flag);
const flagVal = (flag: string) => (has(flag) ? args[args.indexOf(flag) + 1] : undefined);

try {
  if (command === "run") {
    const skipCustomers = has("--no-customers") || has("--no-mapping");
    await run(has("--dry"), skipCustomers, flagVal("--call"));
  } else if (command === "post" && args[0]) {
    await post(args[0]);
  } else if (command === "backlog") {
    await listBacklog();
  } else if (command === "step1" || command === "customers" || command === "mapping") {
    await refreshCustomers(has("--dry"));
  } else if (command === "step2") {
    await step2(has("--dry"), flagVal("--call"));
  } else if (command === "step3-fetch" && args[0] && args[1]) {
    await step3Fetch(args[0], args[1]);
  } else if (command === "step3-save" && args[0] && args[1]) {
    await step3Save(args[0], args[1]);
  } else if (command === "step4-verify" && args[0] && args[1]) {
    await step4Verify(args[0], args[1]);
  } else if (command === "step5" && args[0] && args[1]) {
    await step5Save(args[0], args[1]);
  } else if (command === "step6" && args[0]) {
    await step6Recap(args[0]);
  } else {
    console.error(
      "Usage:\n" +
      "  Direct mode (requires Replit AI Integrations):\n" +
      "    node routine.ts run [--dry] [--no-customers] [--call <gong id>]\n\n" +
      "  Nexus Chat / Routine mode (no Anthropic API key needed):\n" +
      "    node routine.ts step1 [--dry]\n" +
      "    node routine.ts step2 [--dry] [--call <gong id>]\n" +
      "    node routine.ts step3-fetch <run folder> <gong id>\n" +
      "    node routine.ts step3-save <run folder> <gong id>\n" +
      "    node routine.ts step4-verify <run folder> <gong id>\n" +
      "    node routine.ts step5 <run folder> <gong id>\n" +
      "    node routine.ts step6 <run folder>\n\n" +
      "  Posting:\n" +
      "    node routine.ts post <run folder>\n" +
      "    node routine.ts customers [--dry]",
    );
    process.exit(2);
  }
} catch (e) {
  console.error("ERROR: " + String((e as Error).stack ?? e));
  process.exit(1);
}
