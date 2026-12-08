// Factory Step 1: Sync merged PRs to Done and fetch actionable Backlog items from Notion.
//
// Deterministic:
//   1. Checks all Backlog items with Status = "PR Open" against GitHub (`gh pr view`).
//      Merged PRs are automatically moved to Status = "Done"; closed unmerged PRs to "Won't Do".
//   2. Reads all "Ready", "Inbox", and "Needs Clarification" items from Notion Backlog,
//      including their full page body and Notion comments.
//   3. For "Needs Clarification" items, only marks them actionable if a new non-factory
//      comment arrived after the factory's last "[Factory]" comment.

import { execFileSync } from "node:child_process";
import * as N from "../../../lib/notion.ts";
import { config, log, type Json } from "../../../lib/util.ts";

export type BacklogComment = {
  id: string;
  created: string;
  text: string;
  isFactory: boolean;
};

export type BacklogItem = {
  id: string;
  url: string;
  title: string;
  status: string;
  priority: string;
  area: string;
  notes: string;
  prUrl: string;
  body: string;
  comments: BacklogComment[];
  action: "implement" | "triage";
};

const PRIORITY_RANK: Record<string, number> = { P0: 0, P1: 1, P2: 2 };

export async function fetchBacklog(dryRun: boolean): Promise<{
  syncedDone: number;
  syncedClosed: number;
  items: BacklogItem[];
}> {
  const backlogId: string | undefined = config.notion.backlog;
  if (!backlogId) throw new Error("config.notion.backlog is not set.");

  // 1. Sync PR Open items against GitHub.
  const prOpenRows = await N.queryDatabase(backlogId, {
    property: "Status",
    status: { equals: "PR Open" },
  });

  let syncedDone = 0;
  let syncedClosed = 0;
  for (const row of prOpenRows) {
    const prUrl = String(N.prop(row, "PR") ?? "").trim();
    if (!prUrl) continue;
    const state = getPrState(prUrl);
    if (state === "MERGED") {
      if (!dryRun) {
        await N.updatePage(row.id, { Status: N.status("Done") });
        await safeAddComment(row.id, `[Factory] PR merged (${prUrl}). Marked Done.`);
      }
      log(`Synced to Done: ${N.prop(row, "Title")} (${prUrl})`);
      syncedDone++;
    } else if (state === "CLOSED") {
      if (!dryRun) {
        await N.updatePage(row.id, { Status: N.status("Won't Do") });
        await safeAddComment(row.id, `[Factory] PR closed without merging (${prUrl}). Marked Won't Do.`);
      }
      log(`Synced to Won't Do: ${N.prop(row, "Title")} (${prUrl})`);
      syncedClosed++;
    }
  }

  // 2. Fetch Ready, Inbox, Not started (treated as Inbox), and Needs Clarification items.
  const rows = await N.queryDatabase(backlogId, {
    or: [
      { property: "Status", status: { equals: "Ready" } },
      { property: "Status", status: { equals: "Inbox" } },
      { property: "Status", status: { equals: "Not started" } },
      { property: "Status", status: { equals: "Needs Clarification" } },
    ],
  });

  const items: BacklogItem[] = [];
  for (const row of rows) {
    const title = String(N.prop(row, "Title") ?? "").trim();
    if (!title) continue;
    const rawStatus = String(N.prop(row, "Status") ?? "Inbox");
    const status = rawStatus === "Not started" ? "Inbox" : rawStatus;
    const [body, rawComments] = await Promise.all([
      N.pageMarkdown(row.id),
      N.listComments(row.id).catch(() => [] as Json[]),
    ]);

    const comments: BacklogComment[] = rawComments.map((c) => {
      const text = (c.rich_text ?? []).map((t: Json) => t.plain_text ?? "").join("");
      return {
        id: c.id,
        created: c.created_time ?? "",
        text,
        isFactory: text.trim().startsWith("[Factory]"),
      };
    });

    // Skip Needs Clarification items unless the user replied after the factory's last comment.
    if (status === "Needs Clarification") {
      const lastFactoryIdx = comments.findLastIndex((c) => c.isFactory);
      const hasNewHumanReply = comments.slice(lastFactoryIdx + 1).some((c) => !c.isFactory);
      if (!hasNewHumanReply) continue;
    }

    items.push({
      id: row.id,
      url: row.url,
      title: String(N.prop(row, "Title") ?? "(untitled)"),
      status,
      priority: String(N.prop(row, "Priority") ?? "P2"),
      area: String(N.prop(row, "Area") ?? ""),
      notes: String(N.prop(row, "Notes") ?? ""),
      prUrl: String(N.prop(row, "PR") ?? ""),
      body: body.trim(),
      comments,
      action: status === "Ready" ? "implement" : "triage",
    });
  }

  // Ready items first, then Inbox / replied clarifications; within each group sort P0 -> P1 -> P2.
  items.sort((a, b) => {
    const actionRank = (x: BacklogItem) => (x.action === "implement" ? 0 : 1);
    return (
      actionRank(a) - actionRank(b) ||
      (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9)
    );
  });

  const limit = Number(config.factory?.maxItemsPerRun ?? 3);
  return { syncedDone, syncedClosed, items: items.slice(0, limit) };
}

function getPrState(prUrl: string): string | null {
  try {
    const out = execFileSync("gh", ["pr", "view", prUrl, "--json", "state", "--jq", ".state"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

export async function safeAddComment(pageId: string, body: string) {
  try {
    await N.addComment(pageId, body);
  } catch (e) {
    log(`Warning: could not post Notion comment on ${pageId}: ${String(e)}`);
  }
}
