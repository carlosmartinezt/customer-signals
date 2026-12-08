// Factory Step 4: Validate, commit, open a PR, update Notion Backlog, and DM the owner on Slack.
//
// Deterministic:
//   1. Verifies there are actual git changes.
//   2. Runs syntax/startup smoke checks on routine.ts and factory/run.ts.
//   3. Commits with "Assisted-by: Replit", pushes origin HEAD, and opens a PR via `gh pr create`.
//   4. Sets Notion Backlog Status = "PR Open", PR = <url>, Notes = <summary>, posts a Notion comment,
//      and sends a Slack DM to config.factory.notifySlackUserId.

import { execFileSync } from "node:child_process";
import * as N from "../../lib/notion.ts";
import { log } from "../../lib/util.ts";
import { safeAddComment, type BacklogItem } from "./step_1_fetch_backlog.ts";
import { sendOwnerDm } from "./step_2_triage.ts";

export async function publishPr(
  item: BacklogItem,
  prTitle: string,
  summary: string,
  dryRun: boolean,
): Promise<string> {
  const status = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim();
  const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim();
  const ahead = execFileSync("git", ["rev-list", "--count", "origin/main..HEAD"], { encoding: "utf8" }).trim();
  if (!status && ahead === "0") {
    throw new Error("No git changes or commits ahead of origin/main. Implement the fix before calling publish.");
  }

  // Deterministic smoke check: both entrypoints parse and load cleanly under Node.
  for (const script of ["routine.ts", "factory/run.ts"]) {
    try {
      execFileSync(process.execPath, [script], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (e: any) {
      // Usage exit code 2 is expected when called with no args; exit code 1 means syntax/import error.
      if (e?.status !== 2) {
        throw new Error(`Smoke check failed for ${script}: ${e?.stderr || e?.message}`);
      }
    }
  }

  const diffStat = execFileSync("git", ["diff", "--stat", "origin/main"], { encoding: "utf8" }).trim();

  if (dryRun) {
    log(`[dry run] Would commit, push, open PR "${prTitle}", update Notion, and DM Slack.\n${diffStat}`);
    return "https://example.com/dry-run-pr";
  }

  if (status) {
    execFileSync("git", ["add", "-A"], { stdio: "inherit" });
    execFileSync("git", ["commit", "-m", `${prTitle}\n\nBacklog: ${item.url}\n\nAssisted-by: Replit`], {
      stdio: "inherit",
    });
  }
  execFileSync("git", ["push", "-u", "origin", "HEAD"], { stdio: "inherit" });

  const remoteUrl = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim();
  const repoMatch = remoteUrl.match(/[:/]([^/:]+\/[^/.]+?)(?:\.git)?$/);
  const repoFlag = repoMatch ? ["--repo", repoMatch[1]] : [];

  const prBody = [
    "## Summary",
    summary,
    "",
    `Backlog item: ${item.url}`,
    "",
    "## Validation",
    "- Passed deterministic Node startup checks for `routine.ts` and `factory/run.ts`.",
    "",
    "~ written by ⠕ Replit",
  ].join("\n");

  const prUrl = execFileSync(
    "gh",
    ["pr", "create", ...repoFlag, "--base", "main", "--head", branch, "--title", prTitle, "--body", prBody],
    { encoding: "utf8" },
  ).trim();

  await N.updatePage(item.id, {
    Status: N.select("PR Open"),
    PR: N.url(prUrl),
    Notes: N.text(summary),
  });
  await safeAddComment(item.id, `[Factory] Opened PR: ${prUrl}\n\n${summary}`);

  await sendOwnerDm(
    [
      `🚀 Customer Signals Factory opened a PR for <${item.url}|${item.title}>`,
      "",
      `*PR*: ${prUrl}`,
      `*Summary*: ${summary}`,
    ].join("\n"),
  );

  log(`Published PR for "${item.title}": ${prUrl}`);
  return prUrl;
}
