// Customer Signals Software Factory runner.
// Deterministic CLI for Backlog -> PR automation; the Nexus agent runs only the 2 LLM steps
// (factory/prompts/triage.md and factory/prompts/implement.md).
//
// Commands:
//   node factory/run.ts step1 [--dry]
//   node factory/run.ts clarify <run> <itemId> "<question>" [--dry]
//   node factory/run.ts ready <run> <itemId> "<plan>" [--dry]
//   node factory/run.ts claim <run> <itemId> [--dry]
//   node factory/run.ts publish <run> <itemId> "<prTitle>" "<summary>" [--dry]

import fs from "node:fs";
import path from "node:path";
import { load, log, save } from "../lib/util.ts";
import { fetchBacklog, type BacklogItem } from "./steps/step_1_fetch_backlog.ts";
import { markNeedsClarification, markReady } from "./steps/step_2_triage.ts";
import { claimItem } from "./steps/step_3_claim.ts";
import { publishPr } from "./steps/step_4_publish.ts";

function newFactoryRunFolder(): string {
  const dir = "/tmp/customer-signals-factory/" + new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function loadItem(folder: string, itemId: string): BacklogItem {
  const data = load(folder, "backlog.json") as { items: BacklogItem[] };
  const item = data.items.find((x) => x.id === itemId);
  if (!item) throw new Error(`Item ${itemId} not found in ${path.join(folder, "backlog.json")}`);
  return item;
}

const rawArgs = process.argv.slice(2);
const dryRun = rawArgs.includes("--dry");
const args = rawArgs.filter((a) => a !== "--dry");
const [command, ...rest] = args;

try {
  if (command === "step1") {
    const folder = newFactoryRunFolder();
    const result = await fetchBacklog(dryRun);
    save(folder, "backlog.json", { dryRun, ...result });
    log(`Factory run folder: ${folder}${dryRun ? " (dry run)" : ""}`);
    log(`Synced PRs: ${result.syncedDone} Done, ${result.syncedClosed} Won't Do.`);
    if (!result.items.length) {
      log("No actionable Backlog items (0 Ready, 0 Inbox, 0 replied clarifications).");
    } else {
      log(`Actionable Backlog items (${result.items.length}):`);
      for (const item of result.items) {
        log(`  [${item.action.toUpperCase()}] (${item.priority} | ${item.status}) ${item.title} -> ${item.id}`);
      }
    }
  } else if (command === "clarify" && rest[0] && rest[1] && rest[2]) {
    const item = loadItem(rest[0], rest[1]);
    await markNeedsClarification(item, rest[2], dryRun);
  } else if (command === "ready" && rest[0] && rest[1] && rest[2]) {
    const item = loadItem(rest[0], rest[1]);
    await markReady(item, rest[2], dryRun);
  } else if (command === "claim" && rest[0] && rest[1]) {
    const item = loadItem(rest[0], rest[1]);
    await claimItem(item, dryRun);
  } else if (command === "publish" && rest[0] && rest[1] && rest[2] && rest[3]) {
    const item = loadItem(rest[0], rest[1]);
    await publishPr(item, rest[2], rest[3], dryRun);
  } else {
    console.error(
      "Usage:\n" +
        "  node factory/run.ts step1 [--dry]\n" +
        '  node factory/run.ts clarify <run> <itemId> "<question>" [--dry]\n' +
        '  node factory/run.ts ready <run> <itemId> "<plan>" [--dry]\n' +
        "  node factory/run.ts claim <run> <itemId> [--dry]\n" +
        '  node factory/run.ts publish <run> <itemId> "<prTitle>" "<summary>" [--dry]',
    );
    process.exit(2);
  }
} catch (e) {
  console.error("ERROR: " + String((e as Error).stack ?? e));
  process.exit(1);
}
