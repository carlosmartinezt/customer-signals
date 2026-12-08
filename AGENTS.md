# Agent instructions

This repo runs on [`agent-workflow`](https://github.com/carlosmartinezt/agent-workflow). Code owns step order, gates, and state; you only perform `llm` steps. See `README.md` and `factory/README.md` for architecture details.

## Rules
- Always pull the latest `origin/main` before running.
- **No LLM API keys**: Do not ask for Anthropic API keys or Secrets, and do not move this repo into a Replit Project.
- Use a Node 22.18+ sandbox, run `npm install` if `node_modules` is missing, and attach Salesforce, Gong (`gong-oauth`), Notion, and Slack with `addIntegration` (Linear is optional).
- Only notify the user if a run hits a real error or blocker that needs their action. If 0 new calls or 0 actionable Backlog items are found, stop quietly.

## Universal run loop
1. Run `npx agent-workflow doctor`. Stop if any check fails.
2. Start the workflow:
   - Default (when a Routine or user says "run what's on this repo" without naming a workflow): `npx agent-workflow start` (runs `customer-signals` automatically via `config.json`).
   - Software Factory (only when explicitly requested): `npx agent-workflow start factory`
   (Add `--dry` to preview without writing to Notion, GitHub, or Slack.)
3. Follow the JSON action printed by the CLI:
   - `RUN_LLM_STEP`: read `promptFile` and `inputPath`, write valid JSON with `requiredFields` to `outputPath`, then run `nextCommand` (`npx agent-workflow gate <step> <runId>`).
   - `NEEDS_INPUT`: the step already notified the owner; stop cleanly.
   - `GATE_FAILED`: fix the reported issue and re-run `gate`.
   - `WORKFLOW_DONE`: finish cleanly.
