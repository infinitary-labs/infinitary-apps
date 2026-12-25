# Unanswered requests and written answers

A crewmate's request that the first mate act was dropped by the crewmate's next turn, even one the app started, and words written in an answer were listed as not a request.

The first mate is now told:

- The list of what the captain did outside the conversation says a choice or click is not a request, but words the captain wrote in an answer may hold new work that needs a task or a question. Home: that context block's heading.
- A request left unanswered is still reminded twice after its crewmate moved on, and the last such reminder names no stalled crew line. Home: the `idle-asked` wake.
- A task that closes with its request unanswered is named once, with the request. Home: the `asked-closed` wake.
- A newer request names the older unanswered ones after its own words. Home: every wake that carries a request.
- A reviewer's unanswered request gets the same reminders and the same notice. Home: those two wakes.

No other written answer becomes a tracked ask.
The heading grows by about 25 tokens.

The one altered sentence, outside what `scripts/served-sentences.ts` reads:

- Before: "what the captain did outside this conversation since your last turn (already done; not a request; ...)"
- After: "what the captain did outside this conversation since your last turn (already done; a choice or click is not a request, but words the captain wrote in an answer may hold new work that needs a task or a question; ...)"
