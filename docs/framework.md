# Agentic Routine Framework: Deterministic Workflows + LLMs

This document is a self-contained blueprint for building reliable, self-improving agent routines in Replit Nexus. If you start a new routine from scratch with only this file, it gives you the principles, repo structure, execution pattern, and feedback loop to build it cleanly from day one.

---

## 1. The Core Idea

**Deterministic code owns the plumbing. LLMs own the judgment.**

Pure prompt-only agents are fragile: they forget steps, hallucinate quotes, duplicate rows, hit rate limits, or format outputs inconsistently. Pure scripts are rigid: they cannot summarize messy conversations, extract nuanced signals, or weigh context.

Combining both gives you the best of each:
- **Code** handles API calls, authentication, pagination, rate limits, file persistence, exact verification checks, database writes, and formatting.
- **LLMs** handle only the fuzzy thinking steps (extraction, synthesis, classification, analysis) through small, versioned prompt files in `prompts/`.

---

## 2. The Seven Principles

### Principle 1: Separate plumbing from judgment
Break the pipeline into small, numbered steps (`steps/step_1_...` through `steps/step_N_...`). Each step is either:
- **Deterministic code** (fetch data, verify output, write to Notion/Slack), or
- **A bounded LLM prompt** (takes a structured input file, returns a strict JSON file).

Never ask an LLM to call APIs, format database payloads, or remember pagination state when a 30-line script can do it identically every time.

### Principle 2: File-based handoffs and resumable run folders
Every run creates one timestamped folder (for example `/tmp/<routine-name>/YYYY-MM-DD-HH-MM/`). Each step reads files written by earlier steps and writes its own artifacts (`transcript.txt`, `raw-context.json`, `context-pack.md`, `analysis.json`, `recap.json`).

Why this matters:
- You can inspect any intermediate input or output when debugging.
- You can re-run Step 4 or Step 5 without re-fetching APIs or burning tokens.
- Past run folders double as replay fixtures for testing prompt and code improvements.

### Principle 3: Progressive state and idempotency
Write state to your system of record progressively instead of waiting until the very end:
- Create the parent record early (e.g. Step 2 inserts the call row without a completion timestamp).
- Attach intermediate artifacts as they are ready (e.g. Step 3 saves the context pack to the page).
- Mark completion only at the end (e.g. Step 5 sets `Analyzed at` and creates child rows).

If a run stops halfway, the next run sees the unfinished row, reuses it instead of creating a duplicate, and finishes cleanly. External broadcasts (like Slack posts) write a lock file (`posted.json`) and save the permalink back to the system of record so the same run can never post twice.

### Principle 4: Deterministic gates before every side effect
Never trust raw LLM output directly into a database or Slack channel. Put code gates between judgment and side effects:
- **Hard verification**: Check every quote word-for-word against the source transcript, validate required fields, and normalize enums (`P0|P1|P2`, `Low|Mid|High`). Drop or flag anything that fails.
- **Dry-run mode**: Support `--dry` on every mutating command so you can test end-to-end without writing to Notion or Slack.
- **Human approval for broadcasts**: Save the formatted preview (`recap.json`), print it for review, and require an explicit `post <run>` step after the user says OK (until trust is high enough to automate).

### Principle 5: Zero-key Nexus Chat / Routine mode
In Replit Nexus chats and Routines (`conversationAgent`), Replit AI Integrations (`AI_INTEGRATIONS_*`) is not injected, while the Replit Connectors proxy (`REPLIT_CONNECTORS_HOSTNAME` + `REPL_IDENTITY`) works out of the box.

Design the CLI so it works in two modes:
- **Nexus Chat / Routine mode (zero API keys, zero secrets)**: Expose each deterministic step as a CLI subcommand (`step1`, `step2`, `step3-fetch`, `step3-save`, `step4-verify`, `step5`, `step6`, `post`). The Nexus agent itself runs the `prompts/*.md` steps and writes the JSON files between commands.
- **Direct API mode (optional)**: Keep a single `run` command that calls an LLM API directly when `AI_INTEGRATIONS_*` or an API key is available.

Both modes share the exact same step modules and prompt files.

### Principle 6: Self-healing code and living instructions (`AGENTS.md` + PR loop)
Treat every live run as a learning opportunity for the repo itself. When a run hits a real-world surprise, such as:
- a Notion database column being renamed or removed,
- an API returning a new shape or error,
- a sandbox/connector setup quirk, or
- a repeated mistake by the agent,

do not just patch around it in chat. Fix the code, update `AGENTS.md` or `README.md`, verify the fix on the live run, and open a PR. Over time, the repo accumulates institutional memory so neither you nor future agents make the same mistake twice.

### Principle 7: Outcome-driven evals and continuous improvement
Running the routine is only half the loop. Real-world human behavior after each run is free, high-signal eval data.

Track outcomes on what the routine produces, turn them into labeled evals, and use those labels to improve both the prompts and the workflow:

| Real-world outcome | Where to read it | What it tells you (eval label) | How to improve |
| --- | --- | --- | --- |
| Emoji reactions, replies, or shares on Slack recap | Slack (`reactions.get`, `conversations.replies`) | High-value signal; clear framing | Keep as positive few-shot example; reinforce similar signal types |
| Zero engagement on Slack recaps over multiple runs | Slack thread history | Noisy, obvious, or poorly timed summary | Tighten inclusion bar in analysis prompt or change recap format |
| Comments or corrections on a Notion signal page | Notion comments API + page edits | False positive, wrong priority, or missing context | Add the failure mode to prompt exclusion rules or enrich Step 3 context |
| Manual priority/ambiguity edits or deleted rows | Notion page diff against `analysis.json` | Calibration drift (`P0/P1/P2` or `Low/Mid`) | Tune priority/ambiguity rubric and re-test against saved run folders |
| Signal linked to a Linear issue or product doc | Notion / Linear links | Actionable product insight (gold label) | Study what made the evidence and framing actionable |
| User edits or rejects a Slack preview before posting | Chat feedback before `post` | Formatting, tone, or accuracy gap | Update Step 6 formatter or Step 4 prompt |

#### How to run the Eval & Tune loop (weekly or bi-weekly)
1. **Collect outcomes**: Add a lightweight deterministic script (`evals/collect_outcomes.ts`) that reads recent Notion pages (comments, edits, deleted rows) and Slack recap threads (reactions, replies) and joins them to each run's `analysis.json`.
2. **Label examples**: Tag each past signal as `gold` (acted on or praised), `neutral`, or `miss` (corrected, downgraded, or ignored with feedback), and save anonymized examples in `evals/dataset.json`.
3. **Replay before changing**: When proposing a prompt edit (`prompts/*.md`) or workflow tweak (`steps/*.ts`), replay the change against saved transcripts and context packs in `evals/` to confirm it fixes the `miss` cases without losing the `gold` cases.
4. **Ship via PR**: Open a PR with the prompt or code diff plus the before/after eval comparison so a human reviews every behavioral change.

---

## 3. Start-From-Scratch Blueprint

If you are creating a brand-new agentic routine with only this file, follow this exact layout and build order.

### Recommended repo layout

```
my-routine/
  AGENTS.md              # Exact instructions for Nexus chats and Routines
  README.md              # Human overview, flow diagram, commands, config
  config.json            # Static settings: IDs, channels, lookback windows, models
  routine.ts             # Thin CLI router for step1..stepN, post, and run
  lib/
    connections.ts       # Thin wrappers over Replit Connectors proxy (no API keys)
    util.ts              # Run folder helpers, JSON load/save, logging, dates
    <store>.ts           # Reusable client for your system of record (e.g. Notion)
  steps/
    step_1_<sync>.ts     # Optional: refresh reference data / mappings
    step_2_<ingest>.ts   # Find new items, save raw inputs, create pending rows
    step_3_<context>.ts  # Fetch deterministic context + assemble context pack
    step_4_<analyze>.ts  # Verify LLM output deterministically (quotes, schema)
    step_5_<save>.ts     # Persist verified results and mark item complete
    step_6_<notify>.ts   # Build preview + post after approval
  prompts/
    step_3a_<extract>.md # Small, single-purpose JSON prompt
    step_3b_<summary>.md # Small, single-purpose JSON prompt
    step_4_<analyze>.md  # Main rubric + strict JSON schema
  docs/
    framework.md         # This guide
  evals/                 # Added once live runs produce outcome data
    collect_outcomes.ts
    dataset.json
```

### Runtime and dependency rules
- **Zero-dependency TypeScript on Node 22.18+**: Run `node routine.ts` directly with native TypeScript stripping and built-in `fetch`. No build step, no `node_modules` drift, fast startup in any fresh sandbox.
- **Connectors over secrets**: Use `REPLIT_CONNECTORS_HOSTNAME` + `REPL_IDENTITY` for Salesforce, Gong, Slack, Notion, Linear, Gmail, etc. Never hardcode tokens.

### Step contract (follow for every step)
1. **Pure inputs/outputs**: Accept typed arguments and return typed objects; keep CLI file I/O in `routine.ts`.
2. **Idempotent writes**: Check before inserting, or reuse pending rows, so re-running never creates duplicates.
3. **Honor `dryRun`**: Skip external writes when `--dry` is passed, while still running all reads and local file outputs.
4. **Fail loudly with context**: Log the exact HTTP status, endpoint, and item ID on errors so self-healing fixes take minutes.

### Prompt contract (follow for every file in `prompts/`)
1. **One job per prompt**: Do not combine topic extraction, summarization, and final analysis into one mega-prompt.
2. **Strict JSON output**: Specify the exact JSON shape and allowed enum values.
3. **Evidence first**: Require verbatim quotes or concrete source references that code can verify in the next step.
4. **Explicit exclusions**: Spell out what to leave out and ask the model to return an `excluded` list with reasons (this makes prompt debugging dramatically easier).

### Minimal `AGENTS.md` template
Every routine repo should ship an `AGENTS.md` at the root containing:
1. Which mode to run in Nexus chats/Routines (never ask for API keys or move to a Project).
2. Required sandbox connectors to attach (`addIntegration`).
3. The exact ordered list of CLI commands and which `prompts/*.md` file the agent runs between them.
4. Which steps require human approval before running (for example `post <run>`).
5. The self-healing rule: if a live run reveals a bug or schema drift, fix the repo and open a PR.

### Build order (from 0 to live Routine)
1. **Define the data contract first**: Create the Notion databases (or target tables) and `config.json`.
2. **Build Steps 1 and 2 (`--dry` first)**: Prove you can pull real inputs and skip already-processed items reliably.
3. **Write the prompt files**: Test them by hand on 2 to 3 real examples until the JSON output and exclusion bar feel right.
4. **Add Step 3 (context) and Step 4 (deterministic verification)**: Make sure code catches hallucinated quotes or bad fields before anything is saved.
5. **Wire Steps 5 and 6 (`save` + `preview` + `post`)**: Run one real item end-to-end, fix any schema/API surprises via PR, and verify the human approval flow.
6. **Add `AGENTS.md` and schedule the Nexus Routine**: Once 2 to 3 manual runs are clean, create the recurring Routine.
7. **Close the loop with `evals/`**: After a few weeks of live posts, collect Slack engagement and Notion comments/edits to label runs and refine the prompts and workflow.
