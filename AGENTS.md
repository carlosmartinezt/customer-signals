# Agent instructions

See `README.md` for architecture, step details, and CLI commands. Only agent-specific rules live here.

## Nexus Chat / Routine mode

- Always pull the latest `origin/main` before running.
- Replit AI Integrations (`AI_INTEGRATIONS_ANTHROPIC_*`) is unavailable in Nexus chats and Routines. **Do not ask for Anthropic API keys or Secrets, and do not move this repo into a Replit Project.**
- Use a Node 22.18+ sandbox and attach Salesforce, Gong (`gong-oauth`), Notion, and Slack with `addIntegration` (Linear is optional).
- **Schedule behavior (hourly routine)**:
  - Run `node routine.ts step1` only on Mondays between 9:00 AM and 9:59 AM America/New_York (skip `step1` on all other hours).
  - Run `node routine.ts step2`. If 0 new calls are found, stop quietly and do not notify the user.
  - Only notify the user if the run hits a real error or blocker that needs their action.
- **Per-call LLM steps**: For each `<gong id>` in `<run>/run.json`, run the prompts below directly and write their JSON outputs into `<run>/<gong id>/`:
  1. **Before `step3-fetch` (skip if Linear is not connected)**: read `prompts/step_3a_extract_topics.md` + `transcript.txt` -> write `topics.json`.
  2. **Before `step3-save`**: read `prompts/step_3b_gather_additional_context.md` + `raw-context.json` + `slack.txt` -> write `context-summary.json` (if `linearResults` is `null`, set `linear` to `["Linear not checked (not connected)"]`).
  3. **Before `step4-verify`**: read `prompts/step_4_run_analysis.md` + `context-pack.md` + `transcript.txt` -> write `analysis-raw.json`. Every `evidence[].quote` must be verbatim from `transcript.txt`. If `step4-verify` drops a valid signal on a minor mismatch, fix the quote verbatim from `transcript.txt` (never invent quotes) and re-run `step4-verify`.
- Finish with `node routine.ts step6 <run>` once for the whole run.

## Software factory (Backlog to PR)

- Run `node routine.ts backlog` to inspect the Notion **Backlog** database (`config.notion.backlog`).
- **Ambiguous `Inbox` items**: write clarifying questions in `Notes`, set `Status` to `Needs Clarification`, and ask the user.
- **Concrete `Ready` items**: set `Status` to `In Progress`, implement on a fresh branch, validate, open a PR, and set `Status` to `PR Open` with the `PR` URL.
