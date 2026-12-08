# Customer Signals Software Factory

Turns feedback in the Notion **Backlog** database (`config.notion.backlog`) into pull requests automatically using the same deterministic + LLM framework as the main pipeline (`docs/framework.md`).

## How a run works

```
                 FACTORY ROUTINE (runs on a schedule in Nexus)
                                       |
                                       v
  1. step1 (deterministic)   --> Syncs merged/closed "PR Open" rows to Done / Won't Do
                                 Fetches Ready, Inbox, and newly replied Backlog items
                                       |
               +-----------------------+-----------------------+
               | (Inbox / replied)                             | (Ready)
               v                                               v
  2. triage.md (LLM)                              3. claim (deterministic)
     - Ambiguous? -> clarify (Notion comment          Sets Status = "In Progress",
                     + Slack DM -> stops)             creates factory/<slug> branch
     - Clear?     -> ready -> goes to step 3                   |
                                                               v
                                                  4. implement.md (LLM)
                                                     Edits code + validates locally
                                                               |
                                                               v
                                                  5. publish (deterministic)
                                                     Smoke checks, commits, opens PR,
                                                     sets Notion Status = "PR Open" + PR URL,
                                                     comments in Notion, DMs owner on Slack
```

## Backlog status lifecycle

| Status | Meaning | Who sets it |
| --- | --- | --- |
| `Inbox` | New idea or feedback | You |
| `Needs Clarification` | Waiting on your answer (factory commented in Notion + DMed you on Slack) | Factory (`clarify`) |
| `Ready` | Clear and ready to build | You or Factory (`ready`) |
| `In Progress` | Branch created, currently being implemented | Factory (`claim`) |
| `PR Open` | PR created and linked in `PR` column (factory DMed you on Slack) | Factory (`publish`) |
| `Done` | PR merged | Factory (`step1` auto-sync) |
| `Won't Do` | PR closed without merging or skipped | You or Factory (`step1`) |

## Commands

```bash
node factory/run.ts step1 [--dry]
node factory/run.ts clarify <run> <itemId> "<question>" [--dry]
node factory/run.ts ready <run> <itemId> "<plan>" [--dry]
node factory/run.ts claim <run> <itemId> [--dry]
node factory/run.ts publish <run> <itemId> "<prTitle>" "<summary>" [--dry]
```
