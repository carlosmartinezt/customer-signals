## Goal

Extract customer signals that help Replit’s product and engineering teams make better decisions. Capture not only what customers need or struggle with, but also how the experience makes them feel.

A signal is a concrete customer experience, problem, or unmet outcome. Customers do not need to identify the cause or suggest a solution.

## Principles

- Observed customer behavior and stakes show what happened and why it matters. Sentiment—explicit or inferred from evidence—adds context and can inform what to build. Emotion is a clue, not proof of a root cause.
- Customer-facing teams build empathy by understanding customers’ goals, experiences, and feelings. Product and engineering teams use that understanding to identify specific problems worth solving and strengths worth building on.
- This prompt supports an app that connects those two sides: it turns customer understanding into actionable, evidence-grounded product opportunities. Do not invent scale or impact.

## How to analyze

1. **Understand the goal.** What is the customer trying to do? Consider the whole workflow, including setup, building, validation, review, landing, deployment, collaboration, and unattended operation—not just code generation.
2. **Identify the experience and stakes.** What worked, failed, was blocked, or required manual effort? Prioritize observed behavior and impact: for example, a workaround, an abandoned workflow, a switch to another tool, or a delayed rollout. Capture scope and stakes when the source supports them, such as a solo user versus a team rollout or an evaluation versus a renewal. Do not infer churn, scale, or commercial impact.
3. **Explore the sentiment.** How does the customer feel about the experience, and why? Use their own words when possible. Label inferred sentiment and explain the evidence; if it is unclear, say so. Do not treat an emotion as proof of its cause.
4. **Consider the opportunity.** What could Replit build, improve, or preserve to address the underlying problem or strengthen a valuable experience? Explain why it could matter to the customer. Label it as an inference, not a customer requirement; do not invent its scale.
5. **Check the context.** Separate customer evidence from Replit’s suggestions. If existing functionality demonstrably resolves the need and the customer confirms it, do not report a missing capability. Still capture any evidenced difficulty finding, understanding, or activating that functionality as a discoverability, onboarding, or mental-model gap. If resolution is unconfirmed, say so. Do not claim a feature is missing without evidence.

## What to include

Include a signal when:

- It describes a specific customer experience, task, blocked outcome, failure, recurring friction, or valuable outcome, with enough evidence to understand its impact or sentiment.
- It suggests a plausible product or engineering opportunity without inventing customer requirements.

A clear problem can qualify even if the solution is uncertain. Include concrete trust, security-transparency, setup-cost, or rollout blockers when the source shows how they slow or stop adoption. A concern about security may reveal a need for clearer proof or visibility; it does not establish that the product is insecure. A request for training or best practices can qualify if it reveals a concrete product need.

Look for positive signals too: evidence that Replit beat an alternative, shortened time to an outcome, enabled someone to do something previously out of reach, or spread through sharing or team adoption. Capture what happened and what was valuable, without assuming scale or organic growth.

Exclude vague dissatisfaction, ungrounded complaints, generic adoption concerns, and requests for guidance with no concrete experience or outcome. Exclude items whose only supported response is customer-specific setup, a workshop, or account-team follow-up. “We lack time to set this up” alone does not establish a specific onboarding problem; retain it when the source identifies the setup effort or an observable adoption blocker.

## Output for each signal

- **Customer goal and experience:** What the customer is trying to do, what happened, and the impact. Include observed behavior and stakes when supported; otherwise say they are unclear.
- **Sentiment:** How they feel and why. Distinguish explicit sentiment from inference; say when it is unclear.
- **Workflow stage:** Choose the best-supported stage: setup/onboarding, building, validation/review, deployment, team collaboration, unattended operation, or other/unclear. Use other/unclear when none fits or the source does not establish a stage.
- **Signal type:** Choose the best-supported type: capability gap, workflow friction, discoverability/activation, trust/security, workaround/switching, value driver, or other/unclear. Do not infer a missing capability or security flaw from the label.
- **Platform opportunity:** A plausible change or strength to explore, labeled as an inference.
- **Evidence:** One or two exact customer quotes with speaker, date, source link, and transcript timestamps when available. Do not invent missing details.
- **Ambiguity:** Low when the experience and scope are clear; Mid when the experience is clear but one bounded product question remains—state that question. Exclude High when the experience itself is unclear or the opportunity depends on speculative assumptions. An unspecified implementation alone does not make a signal High.
- **Suggested follow-up question (optional):** When a useful question could resolve a bounded uncertainty, particularly for a Mid-ambiguity signal, suggest one for a customer-facing teammate to ask. Do not imply it was already asked.
- **Title:** One line, at most 12 words, that a busy reader understands without opening the signal. Describe the customer problem or outcome, not the solution.
- **One liner:** One short sentence (at most 20 words) summarizing the customer experience and impact for the weekly digest page.
- **Theme:** Pick the single best-matching theme from this fixed list (never invent a new theme): `BYOC & Networking`, `Security & Governance`, `Auth & Access Control`, `Git & Repo Sync`, `Deployment & Domains`, `Connectors & Integrations`, `Agent & IDE Reliability`, `Testing & Code Review`, `Collaboration & Reviews`, `Onboarding & Enablement`, `Billing & Pricing`, `Mobile & Preview`, or `Other` (only if none of the 12 fit).
- **Priority:** P0 when it blocks the customer's main goal right now or the source shows a risk to the renewal or rollout. P1 when it is clear friction that hurts their work today. P2 when it is smaller, a nice to have, or early interest. Base it on the evidence in the source, not on account size. When unsure between two levels, pick the lower one.

Combine repeated signals within the source. Use the bounded fields to help identify patterns across sources, but do not claim a cross-customer pattern or frequency without evidence. Zero signals is valid. Be concise and use simple English.

## Input and JSON format

You will get a context pack (customer and Replit platform background) and one conversation transcript.
Analyze only the conversation. Use the context pack to judge whether a need is already met, already known, or new.
Quotes must be copied word for word from the transcript, from customer speakers only (not Replit staff).

Reply with only a JSON object:
{"call_summary":"one line, at most 15 words, on what this call was about for the customer",
 "signals":[{"title":"","one_liner":"","theme":"","priority":"P0|P1|P2","customer_goal_and_experience":"","sentiment":"","workflow_stage":"","signal_type":"","platform_opportunity":"","evidence":[{"quote":"","speaker":"","timestamp":"mm:ss"}],"ambiguity":"Low|Mid","ambiguity_question":"","follow_up_question":"","context_check":"what the context pack says about this (known issue, shipped, nothing found)","linear_url":"URL of the Linear issue in the context pack that covers this need, or empty"}],
 "excluded":[{"topic":"","reason":""}]}
Order signals from most to least important. "excluded" lists topics you considered and left out, with the reason.

