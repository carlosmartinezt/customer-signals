# Customer Signals

Finds new Gong calls with enterprise customers (ACV >= `config.minAcv`), pulls out customer signals with an LLM, saves them in Notion, updates the weekly digest, and posts a Slack recap.

The Notion page **Customer Signals Routine** says when and how the routine runs. Everything else lives here.

## How a run works

```
          ROUTINE (runs on a schedule in Nexus)
                            |
                            v
+-------------------------------------------------------------+
|                       routine.ts run                        |
|                                                             |
|  1. Refresh Customers (Mondays)      --> Salesforce, Slack, |
|     (steps/step_1_refresh_customers.ts)  Notion (Customers) |
|                            |                                |
|                            v                                |
|  2. Find new calls, get transcripts  --> Salesforce, Gong,  |
|     & create call row in Notion          Notion (Customer   |
|     (steps/step_2_find_new_calls.ts)     Calls)             |
|                            |                                |
|                            v                                |
|  3. Gather context & save context    --> Salesforce, Notion,|
|     pack to the call page in Notion      Slack, Linear,     |
|     (steps/step_3_gather_context.ts,     Claude Sonnet      |
|      prompts/step_3a_extract_topics.md,                     |
|      prompts/step_3b_gather_additional_context.md)          |
|                            |                                |
|                            v                                |
|  4. Run analysis & verify quotes     --> Claude Opus        |
|     (steps/step_4_run_analysis.ts,                          |
|      prompts/step_4_run_analysis.md)                        |
|                            |                                |
|                            v                                |
|  5. Update call row & save signals   --> Notion (Customer   |
|     (steps/step_5_save_to_notion.ts)     Calls & Signals)   |
|                            |                                |
|                            v                                |
|  6. Update Notion digest, 30-day      --> Notion (Customer    |
|     archive & post Slack recap            Signals page & DB), |
|     (steps/step_6_notion_digest.ts,       Slack (#customer-   |
|      steps/step_6_slack_recap.ts)         signals)            |
+-------------------------------------------------------------+
```

## What each step does

### Step 1: Refresh Customers (`steps/step_1_refresh_customers.ts`)
Runs on Mondays only (unless `--no-customers` is passed, or run directly with `node routine.ts customers`).
- **Reads**: Notion **Customers** database; Salesforce `Account` (`Type = 'Customer'`) and `Onboarding__c` (`Customer_Slack_Channel_Name__c`); Slack (`conversations.info` and `conversations.list`) to resolve channel names and IDs.
- **Writes to Notion (Customers)**:
  - Creates rows for new Customer accounts (and any non-Customer account that has a valid Slack channel).
  - Updates `Account type`, `ACV`, `ARR`, and `Renewal date` when they change in Salesforce.
  - Appends newly discovered `Slack channel IDs` and `Slack channels` (never removes existing channels, since some are added by hand).
  - Updates `Account type` for rows that Salesforce no longer lists as `Customer`.

### Step 2: Find new calls, get transcripts, and create call rows (`steps/step_2_find_new_calls.ts`)
- **Reads**:
  - Salesforce `Gong__Gong_Call__c` for active pilots over the last 120 days.
  - Notion **Customer Calls** to see which Gong call IDs already have `Analyzed at` set (skipped) and which have an unfinished row without `Analyzed at` (reused on retry).
  - Gong `/v2/calls/extensive` and `/v2/calls/transcript` for each new external, non-private call of 5+ minutes from the last `config.days` days.
- **Writes locally**: Saves each formatted transcript (`[mm:ss] Speaker: text`) to `/tmp/customer-signals/<run>/<gong id>/transcript.txt`.
- **Writes to Notion (Customer Calls)**: Creates a new row with `Call`, `Customer`, `Gong call ID`, `Call date`, and `Recording` (or reuses an existing unfinished row if a prior run stopped before Step 5).

### Step 3: Gather additional context and save the context pack (`steps/step_3_gather_context.ts`)
- **Reads**:
  - Salesforce `Account` profile and open `Opportunities` for the customer.
  - Other customer call briefs from the last 120 days (from the Step 2 Salesforce query).
  - Notion **Customer Signals** and **Customer Calls** for signals already logged for this customer.
  - Notion **Customers** to look up the customer's `Slack channel IDs`, then Slack (`conversations.info`, `conversations.history`, `conversations.replies`) for the last `config.slackDays` days.
  - Linear (optional): uses Claude Sonnet (`prompts/step_3a_extract_topics.md`) to extract call topics, then searches Linear issues for those topics.
- **Summarizes**: Uses Claude Sonnet (`prompts/step_3b_gather_additional_context.md`) to summarize Slack and Linear into JSON, and assembles the markdown context pack.
- **Writes locally**: Saves `slack.txt` and `context-pack.md` under `/tmp/customer-signals/<run>/<gong id>/`.
- **Writes to Notion (Customer Calls)**: Writes the **Context pack used** section into the page body of the Customer Calls row created in Step 2 (replacing any previous blocks if retrying an unfinished call).

### Step 4: Run analysis (`steps/step_4_run_analysis.ts`)
- **Reads**: The context pack and transcript from Steps 2 and 3, plus `prompts/step_4_run_analysis.md`.
- **Runs LLM**: Sends the context pack and transcript to Claude Opus to extract a call summary and candidate signals.
- **Verifies quotes**: Checks every evidence quote word for word against the transcript (ignoring case and punctuation). Keeps only signals where every quote matches.
- **Writes locally**: Saves the full result (including verified and unverified signals) to `/tmp/customer-signals/<run>/<gong id>/analysis.json`. Writes nothing to Notion.

### Step 5: Save analysis results and signals to Notion (`steps/step_5_save_to_notion.ts`)
- **Writes to Notion (Customer Calls)**: Updates the call row created in Step 2 with `Summary`, `Signals found`, `Signals posted`, `Model`, and `Analyzed at`. Setting `Analyzed at` marks the call as complete so future runs skip it.
- **Writes to Notion (Customer Signals)**: Creates one row per verified signal (with `Signal`, `Customer`, `Theme`, `Status: Active`, `Priority`, `Ambiguity`, `Type`, `Call` relation, and structured page body with quotes and links).

### Step 6: Update Notion digest, archive old items, and post to Slack (`steps/step_6_notion_digest.ts`, `steps/step_6_slack_recap.ts`)
- **Updates Notion digest**: Inserts newly analyzed calls at the top of the **Customer Signals** page under `Week of M/D` (most recent on top, skipping calls already on the page).
- **30-day rolling archive**: Moves any `Week of M/D` section older than `config.archiveDays` (30 days) into its monthly `Archive MMM YYYY` subpage under Archive, and flips **Customer Signals** database rows older than 30 days from `Active` to `Archived`.
- **Posts to Slack**: Groups calls by customer and posts one top-level message plus a numbered thread reply per customer to `config.slackChannel` (`#customer-signals`), saves the Slack permalink on each **Customer Calls** row, and writes `/tmp/customer-signals/<run>/posted.json` so a run cannot double-post (skipped on `--dry`).

## What's where

| File | What it is | Edit it to |
| --- | --- | --- |
| `routine.ts` | The main runner. Calls steps 1 through 6 in order. | Change step order or CLI flags |
| `config.json` | Pilots, models, days to look back, Slack channel, Notion database IDs | Add or switch pilots, change models |
| `steps/step_1_refresh_customers.ts` | Syncs Salesforce Customer accounts and Slack channels to Notion **Customers** | Change how Customers rows are synced |
| `steps/step_2_find_new_calls.ts` | Finds new Gong calls, downloads transcripts, creates Notion **Customer Calls** rows | Change call filters, transcript format, or initial call fields |
| `steps/step_3_gather_context.ts` | Gathers Salesforce, Notion, Slack, and Linear context and writes the context pack to the call page | Change what goes into the context pack |
| `steps/step_4_run_analysis.ts` | Runs Claude Opus and checks that every evidence quote appears in the transcript | Change quote verification or signal parsing |
| `steps/step_5_save_to_notion.ts` | Updates **Customer Calls** with analysis results and creates verified **Customer Signals** rows | Change Notion fields or signal page layout |
| `steps/step_6_slack_recap.ts` | Builds the Slack recap preview, posts it after approval, and saves the Slack link to Notion | Change Slack message formatting or posting |
| `prompts/step_3a_extract_topics.md` | Picks call topics to search Linear | Change how topics are extracted |
| `prompts/step_3b_gather_additional_context.md` | Summarizes Slack and Linear into JSON for the context pack | Change how context is summarized |
| `prompts/step_4_run_analysis.md` | The analysis prompt: what a signal is, priorities, and the JSON output format | Change what counts as a signal or its fields |
| `lib/` | Low-level helpers: API connectors (`connections.ts`), Notion blocks (`notion.ts`), config/dates (`util.ts`). | |

## Commands

### Nexus Chat / Routine mode (recommended, no Anthropic API key needed)

In a Nexus chat or Routine, Replit AI Integrations (`AI_INTEGRATIONS_ANTHROPIC_BASE_URL`) is not available, so the Nexus agent runs the 3 `prompts/step_*.md` prompts itself while the TypeScript scripts handle all API calls, Notion writes, quote verification, and Slack posting. See `AGENTS.md` for the exact agent instructions.

```
node routine.ts step1 [--dry]
node routine.ts step2 [--dry] [--call <gong id>]
node routine.ts step3-fetch <run folder> <gong id>
node routine.ts step3-save <run folder> <gong id>
node routine.ts step4-verify <run folder> <gong id>
node routine.ts step5 <run folder> <gong id>
node routine.ts step6 <run folder>
node routine.ts post <run folder>
```

### Direct mode (when Replit AI Integrations is available)

```
node routine.ts run [--dry] [--no-customers] [--call <gong id>]
node routine.ts post <run folder>
node routine.ts customers [--dry]
```

- `run` runs steps 1 through 6 in one command (requires `AI_INTEGRATIONS_ANTHROPIC_BASE_URL` and `AI_INTEGRATIONS_ANTHROPIC_API_KEY`), updates the Notion Customer Signals digest + 30-day archive, and posts the recap to Slack (unless `--dry` is passed).
- `step6` updates the Notion Customer Signals digest page (most recent calls on top, archiving weeks and signal rows older than 30 days) and posts the recap to Slack, saving the permalink in Notion (**Customer Calls**) automatically (unless `--dry` was used in `step2`).
- `post` manually posts `recap.json` from a run folder if posting was interrupted. It refuses dry runs and runs already posted.
- `backlog` lists `Ready`, `Inbox`, and `Needs Clarification` items from the Notion **Backlog** database for the software factory PR workflow.
- `customers` (or `step1`) only runs step 1 (refreshes the Notion **Customers** database). `mapping` and `--no-mapping` also still work as aliases.
- `--dry` saves nothing to Notion or Slack. `--call` analyzes one call, even if it was analyzed before.

Each run writes to a folder under `/tmp/customer-signals/`: per call, the transcript, Slack history, context pack and analysis, plus `recap.json`.

## Requirements

- Node 22.18 or newer (or Node 22.6+ with `--experimental-strip-types`). `node routine.ts` runs TypeScript directly, with no build step and no packages.
- A Replit workspace with these connections, used through the Replit connectors proxy (no API keys): Salesforce, Gong (`gong-oauth`), Slack, Notion. Linear is optional: without it, the context pack notes that Linear was not checked.
- For Direct mode (`routine.ts run`): Replit AI Integrations (Anthropic). For Nexus Chat / Routine mode: no Anthropic key or AI Integration is needed.

## Notes

- New calls come from the Gong data synced to Salesforce (`Gong__Gong_Call__c`), filtered to `Type = 'Customer'` accounts with `Associated_ACV__c >= config.minAcv` (default `$250K`) over the last `config.days` days (default 7). Only external, non-private calls of 5+ minutes are kept.
- A call is considered analyzed once `Analyzed at` is set on its **Customer Calls** row. If a run stops after Step 2 or Step 3, the next run reuses that unfinished row instead of creating a duplicate.
- A signal is saved only when every quote matches the transcript word for word (ignoring case and punctuation).
- The Customers refresh adds new customers and Slack channels and updates account types, ACV, ARR, and renewal dates. It never removes channels, since some are added by hand.
