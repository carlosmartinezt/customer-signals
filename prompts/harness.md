You will get a context pack (customer and Replit platform background) and one conversation transcript.
Analyze only the conversation. Use the context pack to judge whether a need is already met, already known, or new.
Quotes must be copied word for word from the transcript, from customer speakers only (not Replit staff).

Reply with only a JSON object:
{"call_summary":"one line, at most 15 words, on what this call was about for the customer",
 "signals":[{"title":"","priority":"P0|P1|P2","customer_goal_and_experience":"","sentiment":"","workflow_stage":"","signal_type":"","platform_opportunity":"","evidence":[{"quote":"","speaker":"","timestamp":"mm:ss"}],"ambiguity":"Low|Mid","ambiguity_question":"","follow_up_question":"","context_check":"what the context pack says about this (known issue, shipped, nothing found)","linear_url":"URL of the Linear issue in the context pack that covers this need, or empty"}],
 "excluded":[{"topic":"","reason":""}]}
Order signals from most to least important. "excluded" lists topics you considered and left out, with the reason.
