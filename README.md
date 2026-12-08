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
|  1. Refresh Slack mapping (Mondays)  --> Salesforce, Notion |
|                            |                                |
|                            v                                |
|  2. Find new calls & get transcripts --> Salesforce, Gong   |
|                            |                                |
|                            v                                |
|  3. Gather additional context        --> Salesforce, Notion,|
|     (step_3a_extract_topics.md,          Slack, Linear,     |
|      step_3b_gather_additional_context.md)  Claude Sonnet   |
|                            |                                |
|                            v                                |
|  4. Run analysis                     --> Claude Opus        |
|     (step_4_run_analysis.md)             (finds & checks    |
|                            |              signals)          |
|                            v                                |
|  5. Save signals & call              --> Notion             |
|                            |                                |
|                            v                                |
|  6. Build Slack recap preview        --> prints preview     |
+-------------------------------------------------------------+
                            |
                            v
                 User says OK  <-- only step for the user
                            |
                            v
         routine.ts post  -->  posts to #customer-signals
```

## What's where

| File | What it is | Edit it to |
| --- | --- | --- |
| `routine.ts` | The main file. Reads top to bottom as the 6 steps above. | Change the steps |
| `config.json` | Pilots, models, days to look back, Slack channel, Notion database IDs | Add or switch pilots, change models |
| `prompts/step_3a_extract_topics.md` | Picks call topics to search Linear | Change how topics are extracted |
| `prompts/step_3b_gather_additional_context.md` | Summarizes Slack and Linear into JSON for the context pack | Change how context is summarized |
| `prompts/step_4_run_analysis.md` | The analysis prompt: what a signal is, priorities, and the JSON output format | Change what counts as a signal or its fields |
| `lib/` | The details: API calls, Notion pages, Slack recap, mapping. You shouldn't need to open these. | |

The date of the last git commit to `prompts/step_4_run_analysis.md` is saved on each Customer Calls row as "Prompt edited".

## Commands

```
node routine.ts run [--dry] [--no-mapping] [--call <gong id>]
node routine.ts post <run folder>
node routine.ts mapping [--dry]
```

- `run` runs steps 1 through 6 and prints the Slack recap preview. It posts nothing to Slack.
- `post` posts the recap from a run, after the user says OK. It refuses dry runs and runs already posted.
- `mapping` only runs step 1 (refreshes Customer Slack Mapping).
- `--dry` saves nothing to Notion or Slack. `--call` analyzes one call, even if it was analyzed before.

Each run writes to a folder under `/tmp/customer-signals/`: per call, the transcript, Slack history, context pack and analysis, plus `recap.json`.

## Requirements

- Node 22 or newer. `node routine.ts` runs TypeScript directly, with no build step and no packages.
- A Replit workspace with these connections, used through the Replit connectors proxy (no API keys): Salesforce, Gong (`gong-oauth`), Slack, Notion. Linear is optional: without it, the context pack notes that Linear was not checked.
- Replit AI Integrations (Anthropic) for the model calls.

## Notes

- New calls come from the Gong data synced to Salesforce (`Gong__Gong_Call__c`), filtered to the pilots' accounts. Only external, non-private calls of 5+ minutes are kept. Calls already in Customer Calls are skipped.
- A signal is saved only when every quote matches the transcript word for word (ignoring case and punctuation).
- The mapping refresh adds customers and channels and updates account types. It never removes channels, since some are added by hand.
