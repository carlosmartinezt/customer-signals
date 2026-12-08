// Factory Step 3: Claim a Ready Backlog item and prepare a clean git branch off origin/main.
//
// Deterministic:
//   1. Sets Notion Backlog Status = "In Progress".
//   2. Fetches origin/main and checks out a fresh branch `factory/<slug>-<shortId>`.

import { execFileSync } from "node:child_process";
import * as N from "../../../lib/notion.ts";
import { log } from "../../../lib/util.ts";
import { safeAddComment, type BacklogItem } from "./step_1_fetch_backlog.ts";

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36) || "item";
}

export async function claimItem(item: BacklogItem, dryRun: boolean): Promise<string> {
  const shortId = item.id.replace(/-/g, "").slice(-6);
  const branch = `factory/${slugify(item.title)}-${shortId}`;

  if (dryRun) {
    log(`[dry run] Would claim "${item.title}" on branch ${branch}`);
    return branch;
  }

  await N.updatePage(item.id, { Status: N.status("In Progress") });
  await safeAddComment(item.id, `[Factory] Started work on branch \`${branch}\`.`);

  execFileSync("git", ["fetch", "--depth", "10", "origin", "main"], { stdio: "inherit" });
  try {
    execFileSync("git", ["checkout", "-b", branch, "origin/main"], { stdio: "inherit" });
  } catch {
    // Reuse branch if retrying the same Backlog item.
    execFileSync("git", ["checkout", branch], { stdio: "inherit" });
  }

  log(`Claimed "${item.title}" on branch ${branch}`);
  return branch;
}
