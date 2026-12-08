# Agent instructions for Customer Signals

## Running from a Nexus chat or Routine (important)

Replit AI Integrations (`AI_INTEGRATIONS_ANTHROPIC_BASE_URL` / `AI_INTEGRATIONS_ANTHROPIC_API_KEY`) is only available in Replit Projects (`codeAgent`), **not** in Nexus chats or Routines (`conversationAgent`).

**Do NOT ask the user for Anthropic API keys or Secrets, and do NOT try to move this repo into a Replit Project.**

Instead, run the pipeline in **Nexus Chat / Routine mode**:
- The TypeScript scripts (`routine.ts` and `steps/step_*.ts`) handle all deterministic API calls (Salesforce, Gong, Notion, Slack, Linear), Notion writes, exact word-for-word quote verification, and Slack recap formatting through the Replit Connectors proxy (`REPLIT_CONNECTORS_HOSTNAME` + `REPL_IDENTITY`).
- **You (the Nexus agent)** run the 3 LLM prompt steps directly using the files in `prompts/`.

## Sandbox setup

1. Use a Development Environment sandbox (or Replit-managed Ubuntu LTS base) with Node 22.18+.
2. Attach the required connectors to the sandbox with `addIntegration`: Salesforce, Gong (`gong-oauth`), Notion, and Slack (Linear is optional).

## Step-by-step execution in Nexus Chat / Routine mode

1. **Step 1 (Mondays only, unless skipped or `--call` is used)**:
   ```bash
   node routine.ts step1 [--dry]
   ```
2. **Step 2 (Find new calls, download transcripts, create Notion Customer Calls rows)**:
   ```bash
   node routine.ts step2 [--dry] [--call <gong id>]
   ```
   Note the printed `<run>` folder (under `/tmp/customer-signals/`) and each `<gong id>`. If 0 new calls were found, stop here.
3. **For each `<gong id>` in `<run>/run.json`**:
   - **Step 3a (agent)**: Read `prompts/step_3a_extract_topics.md` and `<run>/<gong id>/transcript.txt`. Follow the prompt and write the JSON result to `<run>/<gong id>/topics.json`.
   - **Step 3 fetch (script)**:
     ```bash
     node routine.ts step3-fetch <run> <gong id>
     ```
   - **Step 3b (agent)**: Read `prompts/step_3b_gather_additional_context.md` and `<run>/<gong id>/raw-context.json` (plus `<run>/<gong id>/slack.txt`). Follow the prompt (if `linearResults` is `null`, set `linear` to `["Linear not checked (not connected)"]`) and write the JSON result to `<run>/<gong id>/context-summary.json`.
   - **Step 3 save (script)**:
     ```bash
     node routine.ts step3-save <run> <gong id>
     ```
   - **Step 4 analysis (agent)**: Read `prompts/step_4_run_analysis.md`, `<run>/<gong id>/context-pack.md`, and `<run>/<gong id>/transcript.txt`. Follow the prompt carefully — every `evidence[].quote` MUST be an exact, verbatim substring of the spoken transcript — and write the JSON result to `<run>/<gong id>/analysis-raw.json`.
   - **Step 4 verify (script)**:
     ```bash
     node routine.ts step4-verify <run> <gong id>
     ```
     If any valid signal failed quote verification due to a small transcription mismatch, inspect `<run>/<gong id>/analysis.json`, fix the quote verbatim from `transcript.txt` (never invent quotes), and re-run `step4-verify`.
   - **Step 5 (script)**:
     ```bash
     node routine.ts step5 <run> <gong id>
     ```
4. **Step 6 (Update Notion digest + 30-day archive + post Slack recap)**:
   ```bash
   node routine.ts step6 <run>
   ```
   Deterministically inserts new calls at the top of the **Customer Signals** Notion page under `Week of M/D`, moves weeks older than 30 days into monthly `Archive MMM YYYY` subpages, flips Customer Signals DB rows older than 30 days to `Archived`, and posts the recap to `#customer-signals` (saving the Slack permalink back to Notion). Skips writes if `--dry` was used in Step 2.
   If Slack posting was interrupted and needs a manual retry, run `node routine.ts post <run>`.

## Software factory: Backlog-to-PR workflow

The Notion **Backlog** database (`config.notion.backlog`) tracks improvements and feedback for this repo.
- Run `node routine.ts backlog` to list `Ready`, `Inbox`, and `Needs Clarification` items.
- For `Inbox` items that are ambiguous, add clarifying questions in `Notes`, set `Status` to `Needs Clarification`, and ask the user.
- For `Ready` items that are clear and concrete, set `Status` to `In Progress`, implement the change on a fresh branch, validate it, open a PR, and set `Status` to `PR Open` with the `PR` URL.
