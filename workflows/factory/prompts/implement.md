# Factory Implement Prompt

You are implementing one `Ready` item from the Customer Signals Notion **Backlog** after running `node factory/run.ts claim <run> <itemId>`.

## Rules

1. Keep the diff minimal, focused, and faithful to the repo's deterministic + LLM design (`docs/framework.md`):
   - Prefer deterministic TypeScript over LLM calls whenever possible.
   - Zero external npm dependencies (native Node 22.18+ TypeScript only).
   - Reuse helpers in `lib/connections.ts`, `lib/notion.ts`, and `lib/util.ts`.
   - Do not duplicate `README.md` content inside `AGENTS.md`.
2. Validate your change before publishing:
   - Run targeted tests or `--dry` checks against the modified step(s).
   - Never post real Slack messages or mutate production Notion rows during validation unless explicitly requested by the Backlog item.
3. When verified, publish via the deterministic Step 4 script:
   ```bash
   node factory/run.ts publish <run> <itemId> "<concise PR title>" "<1-3 sentence plain summary of what changed and how it was verified>"
   ```
   The script runs smoke checks, commits, pushes, opens the PR, updates Notion (`Status = PR Open`, `PR` link, comment), and DMs the user on Slack.
