// Customer Signals routine.
// Runs steps 1 through 6 in order, saving all outputs to a run folder under /tmp/customer-signals/.
// See README.md for the full flow.
//
//   node routine.ts run [--dry] [--no-customers] [--call <gong id>]
//   node routine.ts post <run folder>
//   node routine.ts customers [--dry]
//
// --dry           saves nothing to Notion or Slack
// --no-customers  skips the Monday Customers refresh (--no-mapping also works)
// --call <id>     analyzes just this call, even if it's old or already analyzed

import { config, day, exists, isMondayInNewYork, load, log, newRunFolder, prompt, save } from "./lib/util.ts";
import { refreshCustomers } from "./steps/step_1_refresh_customers.ts";
import { findNewCalls, getCall, saveCallToNotion } from "./steps/step_2_find_new_calls.ts";
import { gatherContext, saveContextPackToNotion } from "./steps/step_3_gather_context.ts";
import { runAnalysis } from "./steps/step_4_run_analysis.ts";
import { saveToNotion, type Saved } from "./steps/step_5_save_to_notion.ts";
import { buildSlackRecap, postSlackRecap } from "./steps/step_6_slack_recap.ts";

async function run(dryRun: boolean, skipCustomers: boolean, onlyCallId?: string) {
  const folder = newRunFolder();
  log(`Run folder: ${folder}${dryRun ? " (dry run: nothing is saved to Notion or Slack)" : ""}`);

  // Step 1: Refresh Customers database in Notion (Mondays only).
  if (isMondayInNewYork() && !skipCustomers && !onlyCallId) {
    await refreshCustomers(dryRun);
  }

  // Step 2: Find new calls with the active pilots, get each transcript, and insert the call in Notion.
  const pilots = onlyCallId ? config.pilots : config.pilots.filter((p) => p.active);
  const { newCalls, allCalls, alreadyAnalyzed } = await findNewCalls(pilots, onlyCallId);
  log(`Pilots: ${pilots.map((p) => p.name).join(", ")}. New calls: ${newCalls.length}.`);
  if (onlyCallId && !newCalls.length) {
    throw new Error(`Call ${onlyCallId} not found for any pilot in the last 120 days.`);
  }

  const analysisPrompt = prompt("step_4_run_analysis.md");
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

    // Step 3: Gather additional context, build the context pack, and write it to the Notion call page.
    log("  gathering context (Salesforce, Notion, Slack, Linear)...");
    const { profile, slackHistory, contextPack } = await gatherContext(call, pilot, allCalls);
    save(dir, "slack.txt", slackHistory);
    save(dir, "context-pack.md", contextPack);
    await saveContextPackToNotion(callPageId, contextPack, dryRun);

    // Step 4: Run analysis. Only signals whose quotes match the transcript are kept.
    log("  analyzing...");
    const analysis = await runAnalysis(analysisPrompt.text, contextPack, call.transcript);
    save(dir, "analysis.json", analysis);
    log(`  ${analysis.signals.length} signals, ${analysis.verified.length} verified. ${analysis.call_summary}`);
    for (const s of analysis.signals) {
      log(`  - ${s.priority} ${s.ambiguity} ${s.title}${analysis.verified.includes(s) ? "" : "  (quote not found, not saved)"}`);
    }

    // Step 5: Update the Customer Calls row with analysis results and save verified signals to Notion.
    results.push(await saveToNotion(callPageId, call, profile, analysis, analysisPrompt.edited, dryRun));
  }

  // Step 6: Build the Slack recap preview. Posting waits for the user's OK.
  const recap = buildSlackRecap(results);
  save(folder, "recap.json", { dryRun, messages: recap });
  if (!recap.length) return log("\nNo new signals. Quiet day, nothing to post.");

  log("\n===== Slack recap preview =====\n");
  for (const m of recap) log(`${m.text}\n\nThread:\n${m.thread}\n\n----`);
  log(dryRun ? "\nDry run: nothing to post." : `\nAfter the user says OK, post with:\n  node routine.ts post ${folder}`);
}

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

const [command, ...args] = process.argv.slice(2);
const has = (flag: string) => args.includes(flag);

try {
  if (command === "run") {
    const skipCustomers = has("--no-customers") || has("--no-mapping");
    const onlyCallId = has("--call") ? args[args.indexOf("--call") + 1] : undefined;
    await run(has("--dry"), skipCustomers, onlyCallId);
  } else if (command === "post" && args[0]) {
    await post(args[0]);
  } else if (command === "customers" || command === "mapping") {
    await refreshCustomers(has("--dry"));
  } else {
    console.error(
      "Usage:\n" +
      "  node routine.ts run [--dry] [--no-customers] [--call <gong id>]\n" +
      "  node routine.ts post <run folder>\n" +
      "  node routine.ts customers [--dry]",
    );
    process.exit(2);
  }
} catch (e) {
  console.error("ERROR: " + String((e as Error).stack ?? e));
  process.exit(1);
}
