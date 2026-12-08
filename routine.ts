// Customer Signals routine. Finds new Gong calls with pilot customers, pulls out customer signals,
// saves them in Notion and prepares a Slack recap. See README.md and ROUTINE.md.
//
//   node routine.ts run [--dry] [--no-mapping] [--call <gong id>]
//   node routine.ts post <run folder>
//   node routine.ts mapping [--dry]
//
// --dry           saves nothing to Notion or Slack
// --no-mapping    skips the Monday Slack mapping refresh
// --call <id>     analyzes just this call, even if it's old or already analyzed

import { analyzeCall } from "./lib/analyze.ts";
import { buildContextPack, gatherBackground } from "./lib/background.ts";
import { findNewCalls, getCall } from "./lib/calls.ts";
import { refreshSlackMapping } from "./lib/mapping.ts";
import { buildRecap, postRecap } from "./lib/recap.ts";
import { saveToNotion, type Saved } from "./lib/save.ts";
import { config, day, exists, isMondayInNewYork, load, log, newRunFolder, prompt, save } from "./lib/util.ts";

async function run(dryRun: boolean, skipMapping: boolean, onlyCallId?: string) {
  const folder = newRunFolder();
  log(`Run folder: ${folder}${dryRun ? " (dry run: nothing is saved to Notion or Slack)" : ""}`);

  // 1. Once a week, sync the customer to Slack channel map from Salesforce.
  if (isMondayInNewYork() && !skipMapping && !onlyCallId) await refreshSlackMapping(dryRun);

  // 2. Find new calls with the active pilots.
  const pilots = onlyCallId ? config.pilots : config.pilots.filter((p) => p.active);
  const { newCalls, allCalls, alreadyAnalyzed } = await findNewCalls(pilots, onlyCallId);
  log(`Pilots: ${pilots.map((p) => p.name).join(", ")}. New calls: ${newCalls.length}.`);
  if (onlyCallId && !newCalls.length) throw new Error(`Call ${onlyCallId} not found for any pilot in the last 120 days.`);

  const analysisPrompt = prompt("analysis.md");
  const results: Saved[] = [];

  for (const { id, pilot } of newCalls) {
    if (alreadyAnalyzed(id)) log(`Note: ${id} is already in Analyzed Calls. Analyzing it again.`);

    // 3. Get the call and its transcript.
    const call = await getCall(id, pilot);
    if (!call) { log(`${id}: skipped (private, internal or no transcript)`); continue; }
    log(`\n${day(call.started)}  ${call.customer}  ${call.title}  (${call.transcriptLines} transcript lines)`);
    const dir = `${folder}/${id}`;
    save(dir, "transcript.txt", call.transcript);

    // 4. Gather background and build the context pack.
    log("  gathering background (Salesforce, Notion, Slack, Linear)...");
    const background = await gatherBackground(call, pilot, allCalls);
    const contextPack = await buildContextPack(call, background);
    save(dir, "slack.txt", background.slack);
    save(dir, "context-pack.md", contextPack);

    // 5. Analyze. Only signals whose quotes match the transcript are kept.
    log("  analyzing...");
    const analysis = await analyzeCall(analysisPrompt.text, contextPack, call.transcript);
    save(dir, "analysis.json", analysis);
    log(`  ${analysis.signals.length} signals, ${analysis.verified.length} verified. ${analysis.call_summary}`);
    for (const s of analysis.signals)
      log(`  - ${s.priority} ${s.ambiguity} ${s.title}${analysis.verified.includes(s) ? "" : "  (quote not found, not saved)"}`);

    // 6. Save the signals and the call in Notion.
    results.push(await saveToNotion(call, background.profile, analysis, contextPack, analysisPrompt.edited, dryRun));
  }

  // 7. Build the Slack recap and show it. Posting waits for Carlos's OK.
  const recap = buildRecap(results);
  save(folder, "recap.json", { dryRun, messages: recap });
  if (!recap.length) return log("\nNo new signals. Quiet day, nothing to post.");
  log("\n===== Slack recap preview =====\n");
  for (const m of recap) log(`${m.text}\n\nThread:\n${m.thread}\n\n----`);
  log(dryRun ? "\nDry run: nothing to post." : `\nAfter Carlos's OK, post with:\n  node routine.ts post ${folder}`);
}

async function post(folder: string) {
  const { dryRun, messages } = load(folder, "recap.json");
  if (dryRun) throw new Error("This was a dry run. Nothing to post.");
  if (exists(folder, "posted.json")) throw new Error("Already posted from this run folder.");
  const posted: { customer: string; link: string }[] = [];
  await postRecap(messages, (customer, link) => {
    posted.push({ customer, link });
    save(folder, "posted.json", posted);
    log(`${customer}: ${link}`);
  });
}

const [command, ...args] = process.argv.slice(2);
const has = (f: string) => args.includes(f);
try {
  if (command === "run") await run(has("--dry"), has("--no-mapping"), has("--call") ? args[args.indexOf("--call") + 1] : undefined);
  else if (command === "post" && args[0]) await post(args[0]);
  else if (command === "mapping") await refreshSlackMapping(has("--dry"));
  else {
    console.error("Usage:\n  node routine.ts run [--dry] [--no-mapping] [--call <gong id>]\n  node routine.ts post <run folder>\n  node routine.ts mapping [--dry]");
    process.exit(2);
  }
} catch (e) {
  console.error("ERROR: " + String((e as Error).stack ?? e));
  process.exit(1);
}
