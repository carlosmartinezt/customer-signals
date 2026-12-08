# Customer Signals

Finds new Gong calls with pilot customers, pulls out customer signals with an LLM, saves them in Notion and prepares a Slack recap.

The Notion page **Customer Signals Routine** says when and how the routine runs. Everything else lives here.

## What's where

| File | What it is | Edit it to |
| --- | --- | --- |
| `routine.ts` | The main file. Reads top to bottom as the steps of a run. | Change the steps |
| `config.json` | Pilots, models, days to look back, Slack channel, Notion database IDs | Add or switch pilots, change models |
| `prompts/analysis.md` | The analysis prompt: what a signal is, what to include, priorities | Change what counts as a signal |
| `prompts/harness.md` | The input layout and JSON output format added to the analysis prompt | Add or change signal fields |
| `prompts/context-pack.md` | Layout of the context pack (background given to the model) | Change the background sections |
| `prompts/topics.md`, `prompts/background.md` | Prompts that pick the call topics and summarize Slack and Linear | Change how background is summarized |
| `lib/` | The details: API calls, Notion pages, Slack recap, mapping. You shouldn't need to open these. | |

The date of the last git commit to `prompts/analysis.md` is saved on each Analyzed Calls row as "Prompt edited".

## Commands

```
node routine.ts run [--dry] [--no-mapping] [--call <gong id>]
node routine.ts post <run folder>
node routine.ts mapping [--dry]
```

- `run` does the whole routine: on Mondays it refreshes Customer Slack Mapping, then finds new calls, gathers background, analyzes each call, saves the signals and the call in Notion, and prints the Slack recap preview. It posts nothing to Slack.
- `post` posts the recap from a run, after Carlos's OK. It refuses dry runs and runs already posted.
- `mapping` only refreshes Customer Slack Mapping.
- `--dry` saves nothing to Notion or Slack. `--call` analyzes one call, even if it was analyzed before.

Each run writes to a folder under `/tmp/customer-signals/`: per call, the transcript, Slack history, context pack and analysis, plus `recap.json`.

## Requirements

- Node 22 or newer. `node routine.ts` runs TypeScript directly, with no build step and no packages.
- A Replit workspace with these connections, used through the Replit connectors proxy (no API keys): Salesforce, Gong (`gong-oauth`), Slack, Notion. Linear is optional: without it, the context pack has no Linear section.
- Replit AI Integrations (Anthropic) for the model calls.

## Notes

- New calls come from the Gong data synced to Salesforce (`Gong__Gong_Call__c`), filtered to the pilots' accounts. Only external, non-private calls of 5+ minutes are kept. Calls already in Analyzed Calls are skipped.
- A signal is saved only when every quote matches the transcript word for word (ignoring case and punctuation).
- The mapping refresh adds customers and channels and updates account types. It never removes channels, since some are added by hand.
