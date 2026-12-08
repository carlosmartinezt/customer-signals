import { checkCommand, checkGitScope, combineGates, defineWorkflow } from "agent-workflow";
import { fetchBacklog, type BacklogItem } from "../factory/steps/step_1_fetch_backlog.ts";
import { markNeedsClarification, markReady } from "../factory/steps/step_2_triage.ts";
import { claimItem } from "../factory/steps/step_3_claim.ts";
import { publishPr } from "../factory/steps/step_4_publish.ts";

export default defineWorkflow({
  name: "factory",
  description: "Backlog-to-PR software factory powered by Notion, GitHub, and Slack.",
  steps: [
    {
      id: "sync_and_fetch",
      kind: "code",
      description: "Sync merged/closed PRs in Notion and fetch actionable Backlog items.",
      outputFile: "backlog.json",
      requiredFields: ["syncedDone", "syncedClosed", "items"],
      async run(ctx) {
        const result = await fetchBacklog(ctx.dryRun);
        ctx.writeArtifact("backlog.json", { dryRun: ctx.dryRun, ...result });
        return {
          status: "pass",
          summary: `Synced ${result.syncedDone} Done, ${result.syncedClosed} Won't Do. Found ${result.items.length} actionable item(s).`,
          data: { count: result.items.length, syncedDone: result.syncedDone, syncedClosed: result.syncedClosed },
          evidence: ["backlog.json written"],
        };
      },
    },
    {
      id: "triage",
      kind: "llm",
      description: "Pick the top item from backlog.json and decide: skip (0 items), clarify, or ready.",
      promptFile: "factory/prompts/triage.md",
      inputFile: "backlog.json",
      outputFile: "triage.json",
      requiredFields: ["action", "summary"],
    },
    {
      id: "apply_triage_and_claim",
      kind: "code",
      description: "Apply triage decision in Notion/Slack and cut a clean factory branch if ready.",
      inputFile: "triage.json",
      outputFile: "claimed.json",
      requiredFields: ["action"],
      async run(ctx) {
        const backlog = ctx.readArtifact<{ items: BacklogItem[] }>("backlog.json");
        const triage = ctx.readArtifact<{
          action: "skip" | "clarify" | "ready" | "implement";
          itemId?: string;
          question?: string;
          plan?: string;
          summary: string;
        }>("triage.json");

        if (triage.action === "skip" || backlog.items.length === 0) {
          ctx.writeArtifact("claimed.json", { action: "skip", item: null });
          return {
            status: "pass",
            summary: "No actionable Backlog items to work on.",
            data: { action: "skip" },
            evidence: ["queue empty"],
          };
        }

        const item = backlog.items.find((i) => i.id === triage.itemId) ?? backlog.items[0];
        if (triage.action === "clarify") {
          const question = triage.question || "Please clarify the expected behavior on this Backlog card.";
          await markNeedsClarification(item, question, ctx.dryRun);
          ctx.writeArtifact("claimed.json", { action: "clarify", item, question });
          return {
            status: "needs_input",
            summary: `Requested clarification on "${item.title}" via Notion comment and Slack DM.`,
            data: { itemId: item.id, question },
            evidence: ["Notion updated to Needs Clarification", "Slack DM sent"],
            nextAction: question,
          };
        }

        if (triage.action === "ready") {
          await markReady(item, triage.plan || triage.summary, ctx.dryRun);
        }
        const branch = await claimItem(item, ctx.dryRun);
        ctx.writeArtifact("claimed.json", { action: "implement", item, branch, plan: triage.plan || triage.summary });
        return {
          status: "pass",
          summary: `Claimed "${item.title}" on branch ${branch}.`,
          data: { itemId: item.id, branch },
          evidence: ["Notion updated to In Progress", `git branch ${branch}`],
        };
      },
    },
    {
      id: "implement",
      kind: "llm",
      description: "Implement the claimed item (or write action: skip if queue was empty) and verify locally.",
      promptFile: "factory/prompts/implement.md",
      inputFile: "claimed.json",
      outputFile: "implementation.json",
      requiredFields: ["action", "summary"],
      async gate(ctx) {
        const impl = ctx.readArtifact<{ action: string }>("implementation.json");
        if (impl.action === "skip") {
          return combineGates([{ name: "skip_noop", passed: true, detail: "Nothing to implement" }]);
        }
        const scope = ctx.config.scope ?? {};
        return combineGates([
          checkGitScope(scope.allowed ?? [], scope.protected ?? [], "origin/main"),
          checkCommand("doctor_smoke", process.execPath, ["./node_modules/.bin/agent-workflow", "doctor"]),
        ]);
      },
    },
    {
      id: "publish",
      kind: "code",
      description: "Commit, push, open PR, update Notion to PR Open, and DM owner on Slack.",
      inputFile: "implementation.json",
      async run(ctx) {
        const claimed = ctx.readArtifact<{ action: string; item: BacklogItem | null }>("claimed.json");
        const impl = ctx.readArtifact<{ action: string; prTitle?: string; summary: string }>("implementation.json");
        if (claimed.action === "skip" || impl.action === "skip" || !claimed.item) {
          return {
            status: "pass",
            summary: "Nothing to publish (queue was empty).",
            data: { published: false },
            evidence: ["skip"],
          };
        }
        const prUrl = await publishPr(
          claimed.item,
          impl.prTitle || claimed.item.title,
          impl.summary,
          ctx.dryRun,
        );
        return {
          status: "pass",
          summary: `Published PR for "${claimed.item.title}": ${prUrl}`,
          data: { prUrl, itemId: claimed.item.id },
          evidence: [`PR opened: ${prUrl}`, "Notion updated to PR Open", "Slack DM sent"],
        };
      },
    },
  ],
});
