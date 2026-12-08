# Customer Signals

Finds new Gong calls with pilot customers, pulls out customer signals with an LLM, saves them in Notion and prepares a Slack recap.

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
|     (steps/step_1_refresh_customers.ts)  Notion             |
|                            |                                |
|                            v                                |
|  2. Find new calls & get transcripts --> Salesforce, Notion,|
|     (steps/step_2_find_new_calls.ts)     Gong               |
|                            |                                |
|                            v                                |
|  3. Gather additional context        --> Salesforce, Notion,|
|     (steps/step_3_gather_context.ts,     Slack, Linear,     |
|      prompts/step_3a_extract_topics.md,  Claude Sonnet      |
|      prompts/step_3b_gather_additional_context.md)          |
|                            |                                |
|                            v                                |
|  4. Run analysis                     --> Claude Opus        |
|     (steps/step_4_run_analysis.ts,       (finds & checks    |
|      prompts/step_4_run_analysis.md)      signals)          |
|                            |                                |
|                            v                                |
|  5. Save signals & call              --> Notion             |
|     (steps/step_5_save_to_notion.ts)                        |
|                            |                                |
|                            v                                |
|  6. Build Slack recap preview        --> prints preview     |
|     (steps/step_6_slack_recap.ts)                           |
+-------------------------------------------------------------+
                            |
                            v
                 User says OK  <-- only step for the user
                            |
                            v
      routine.ts post  -->  posts to #customer-signals
                            & saves the Slack link in Notion
```

## What's where

| File | What it is | Edit it to |
| --- | --- | --- |
| `routine.ts` | The main runner. Calls steps 1 through 6 in order. | Change step order or CLI flags |
| `config.json` | Pilots, models, days to look back, Slack channel, Notion database IDs | Add or switch pilots, change models |
| `steps/step_1_refresh_customers.ts` | Syncs Salesforce Customer accounts and Slack channels to the Notion **Customers** database | Change how Customers rows are synced |
| `steps/step_2_find_new_calls.ts` | Finds new external Gong calls (via Salesforce and Notion) and downloads transcripts | Change call filters or transcript formatting |
| `steps/step_3_gather_context.ts` | Gathers Salesforce, Notion, Slack, and Linear context and builds the context pack | Change what goes into the context pack |
| `steps/step_4_run_analysis.ts` | Runs Claude Opus and checks that every evidence quote appears in the transcript | Change quote verification or signal parsing |
| `steps/step_5_save_to_notion.ts` | Saves the call to **Customer Calls** and each verified signal to **Customer Signals** | Change Notion page fields or layout |
| `steps/step_6_slack_recap.ts` | Builds the Slack recap preview and posts it after approval | Change Slack message formatting or posting |
| `prompts/step_3a_extract_topics.md` | Picks call topics to search Linear | Change how topics are extracted |
| `prompts/step_3b_gather_additional_context.md` | Summarizes Slack and Linear into JSON for the context pack | Change how context is summarized |
| `prompts/step_4_run_analysis.md` | The analysis prompt: what a signal is, priorities, and the JSON output format | Change what counts as a signal or its fields |
| `lib/` | Low-level helpers: API connectors (`connections.ts`), Notion blocks (`notion.ts`), config/dates (`util.ts`). | |

The date of the last git commit to `prompts/step_4_run_analysis.md` is saved on each Customer Calls row as "Prompt edited".

## Commands

```
node routine.ts run [--dry] [--no-customers] [--call <gong id>]
node routine.ts post <run folder>
node routine.ts customers [--dry]
```

- `run` runs steps 1 through 6 and prints the Slack recap preview. It posts nothing to Slack.
- `post` posts the recap from a run to Slack and saves the permalink in Notion (**Customer Calls**), after the user says OK. It refuses dry runs and runs already posted.
- `customers` only runs step 1 (refreshes the Notion **Customers** database). `mapping` and `--no-mapping` also still work as aliases.
- `--dry` saves nothing to Notion or Slack. `--call` analyzes one call, even if it was analyzed before.

Each run writes to a folder under `/tmp/customer-signals/`: per call, the transcript, Slack history, context pack and analysis, plus `recap.json`.

## Requirements

- Node 22.18 or newer (or Node 22.6+ with `--experimental-strip-types`). `node routine.ts` runs TypeScript directly, with no build step and no packages.
- A Replit workspace with these connections, used through the Replit connectors proxy (no API keys): Salesforce, Gong (`gong-oauth`), Slack, Notion. Linear is optional: without it, the context pack notes that Linear was not checked.
- Replit AI Integrations (Anthropic) for the model calls.

## Notes

- New calls come from the Gong data synced to Salesforce (`Gong__Gong_Call__c`), filtered to the pilots' accounts. Only external, non-private calls of 5+ minutes are kept. Calls already in Customer Calls are skipped.
- A signal is saved only when every quote matches the transcript word for word (ignoring case and punctuation).
- The Customers refresh adds new customers and Slack channels and updates account types, ACV, ARR, and renewal dates. It never removes channels, since some are added by hand.
