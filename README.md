# Customer Signals

Finds new Gong calls with pilot customers, pulls out customer signals with an LLM, and prepares them for Notion and a Slack recap.

The process (steps, rules, prompt, databases) lives in Notion: **Customer Signals Routine**. This repo holds the code the routine runs.

## Requirements

- Node 22 or newer. `node routine.ts ...` runs the TypeScript file directly, with no build step and no packages.
- A Replit workspace with these connections: Salesforce, Gong (`gong-oauth`), Slack. The script calls them through the Replit connectors proxy, so it needs no API keys.
- Replit AI Integrations (Anthropic) for the model call (`AI_INTEGRATIONS_ANTHROPIC_BASE_URL`, `AI_INTEGRATIONS_ANTHROPIC_API_KEY`).

The script can't reach Notion or Linear. Those parts are done by the agent running the routine.

## Commands

Each run uses a temp folder (the run folder) with one subfolder per call.

| Command | Reads | Writes |
| --- | --- | --- |
| `node routine.ts mapping <run>` | `mapping-known.json` (export of Customer Slack Mapping) | `mapping-changes.json` (rows to add, channels to add, account type changes) |
| `node routine.ts calls <run>` | `config.json` | per call: `call.json`, `transcript.txt`, `slack.txt`, `context-draft.md` |
| `node routine.ts analyze <run>/<call>` | `prompt.md`, `config.json`, `<call>/context-pack.md` | `<call>/analysis.json`, `<call>/pages.json` |
| `node routine.ts recap <run>` | `<call>/notion.json` | `recap.json`, prints the preview |
| `node routine.ts post <run>` | `recap.json` | `posted.json` (Slack links) |

## Run folder

```
<run>/
  config.json            pilots, analyzed call IDs, settings (see config.example.json)
  prompt.md              the Notion "Customer Signals Analysis Prompt", fetched for this run
  mapping-known.json     optional, for the mapping step
  <gong call id>/
    call.json            title, date, link, ACV, renewal, participants
    transcript.txt       "[mm:ss] Speaker: text" lines
    slack.txt            recent history of the customer's Slack channels
    context-draft.md     call, profile and past calls filled in; AGENT: parts left for the agent
    context-pack.md      written by the agent from the draft
    analysis.json        model output, each quote marked quote_found
    pages.json           Notion pages to create (verified signals and the Analyzed Calls row)
    notion.json          written by the agent: {"analyzedCallPageId": "...", "signalUrls": [...]}
```

## Notes

- New calls come from the Gong data synced to Salesforce (`Gong__Gong_Call__c`), filtered to the pilots' primary accounts. Only external, non-private calls of 5+ minutes are kept.
- A signal is verified when every quote matches the transcript word for word (ignoring case and punctuation). Only verified signals go to `pages.json`.
- The analysis rules and priorities live in the Notion prompt, not in this code. The script only adds the input layout and output format.
