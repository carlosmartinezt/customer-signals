# Customer Signals

Analyzes enterprise Gong calls (`ACV >= config.minAcv`), saves verified customer signals to Notion, updates the weekly digest, and posts recaps to Slack. Also includes a Backlog-to-PR software factory.

Powered by [`agent-workflow`](https://github.com/carlosmartinezt/agent-workflow) with zero LLM API keys. Everything that controls how the workflows run lives in this repo; Notion holds only the databases (Customers, Customer Calls, Customer Signals, Backlog) and the weekly digest page.

## Repo map

```text
workflows/
  customer-signals/
    workflow.ts       # Main call analysis workflow
    steps/            # Deterministic step implementations
    prompts/          # LLM prompts for judgment steps
  factory/
    workflow.ts       # Backlog-to-PR software factory workflow
    steps/            # Deterministic factory steps
    prompts/          # LLM prompts for triage and implementation
    README.md         # Backlog status lifecycle
lib/                  # Shared Notion, Slack, Salesforce, and Gong helpers
config.json           # Thresholds, themes, Slack channel, and Notion IDs
AGENTS.md             # Universal run loop for coding agents and Routines
```

## Commands

```bash
npm install
npx agent-workflow doctor
npx agent-workflow list
npx agent-workflow start [--dry]          # runs customer-signals (default)
npx agent-workflow start factory [--dry]  # runs the Backlog-to-PR software factory
npx agent-workflow gate <stepId> <runId>  # verifies an LLM step and continues
npx agent-workflow next <runId>           # resumes a paused or interrupted run
npx agent-workflow status [runId]         # inspects run manifests
```

## Requirements

- Node 22.18+
- Replit workspace connections: Salesforce, Gong (`gong-oauth`), Notion, and Slack (Linear is optional). No Anthropic API key is needed.
