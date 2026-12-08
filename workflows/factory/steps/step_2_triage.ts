// Factory Step 2: Deterministic triage actions (Needs Clarification or Ready).
//
// Called after the LLM evaluates an Inbox item with factory/prompts/triage.md:
//   - markNeedsClarification: sets Status = "Needs Clarification", updates Notes,
//     posts a "[Factory]" Notion comment, and sends a Slack DM to config.factory.notifySlackUserId.
//   - markReady: sets Status = "Ready", updates Notes with the plan, and posts a short Notion comment.

import { slack } from "../../../lib/connections.ts";
import * as N from "../../../lib/notion.ts";
import { config, log } from "../../../lib/util.ts";
import { safeAddComment, type BacklogItem } from "./step_1_fetch_backlog.ts";

export async function markNeedsClarification(
  item: BacklogItem,
  question: string,
  dryRun: boolean,
): Promise<void> {
  if (dryRun) {
    log(`[dry run] Would mark "${item.title}" as Needs Clarification and DM Slack:\n  ${question}`);
    return;
  }

  await N.updatePage(item.id, {
    Status: N.status("Needs Clarification"),
    Notes: N.text(question),
  });
  await safeAddComment(item.id, `[Factory] Needs clarification:\n${question}`);

  const dmText = [
    `🛠️ Customer Signals Factory needs clarification on <${item.url}|${item.title}>`,
    "",
    question,
    "",
    "Reply in a Notion comment on that card (or update it and set Status to Ready).",
  ].join("\n");

  await sendOwnerDm(dmText);
  log(`Marked Needs Clarification + notified Slack: ${item.title}`);
}

export async function markReady(
  item: BacklogItem,
  plan: string,
  dryRun: boolean,
): Promise<void> {
  if (dryRun) {
    log(`[dry run] Would mark "${item.title}" as Ready:\n  ${plan}`);
    return;
  }

  await N.updatePage(item.id, {
    Status: N.status("Ready"),
    Notes: N.text(plan),
  });
  await safeAddComment(item.id, `[Factory] Clear and ready to implement:\n${plan}`);
  log(`Marked Ready: ${item.title}`);
}

export async function sendOwnerDm(text: string): Promise<string | null> {
  const userId: string | undefined = config.factory?.notifySlackUserId;
  if (!userId) {
    log("No config.factory.notifySlackUserId configured; skipping Slack DM.");
    return null;
  }
  const dm = await slack("conversations.open", {}, { users: userId });
  const channel = dm.channel?.id;
  if (!channel) return null;
  const msg = await slack("chat.postMessage", {}, {
    channel,
    text,
    unfurl_links: false,
    unfurl_media: false,
  });
  return msg.ts ?? null;
}
