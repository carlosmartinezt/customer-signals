# Factory Triage Prompt

You are triaging one item from the Customer Signals Notion **Backlog** (`backlog.json` from `node factory/run.ts step1`).

## Goal

Decide whether the request is **clear and concrete enough to implement safely** right now, or whether it **needs clarification** from the user first.

## Rules

1. Read the item's `title`, `area`, `notes`, `body`, and `comments`, plus the relevant files in the repo before deciding.
2. **Mark `ready`** when:
   - The desired behavior is unambiguous, scoped, and reversible in a PR.
   - Any small implementation choices can be made sensibly using existing repo patterns.
3. **Mark `clarify`** when:
   - The request has competing interpretations, unclear acceptance criteria, or external impact (new Slack channel, new Notion DB, changing filters/thresholds) that only the user can decide.
   - Write 1 to 3 short, direct questions (simple English, no em dashes) with your recommended default so the user can answer in one sentence.

## Next deterministic command

- If clear:
  ```bash
  node factory/run.ts ready <run> <itemId> "<1-2 sentence implementation plan>"
  ```
  Then immediately proceed to `claim` -> `implement.md` -> `publish`.
- If ambiguous:
  ```bash
  node factory/run.ts clarify <run> <itemId> "<short question(s) with recommended default>"
  ```
  Stop work on this item (the script already posted a Notion comment and DMed the user on Slack).
