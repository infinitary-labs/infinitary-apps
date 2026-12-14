# A listed call reads as what the app has heard, not where the crewmate is

Someone found that a call listed with no result can already have returned, because the app lists a call from its start until it hears its end.
Every reader of a quiet turn's open calls now names one as what the app has heard, where it said the crewmate was inside the call.
The quiet and long-turn wakes say `Its open calls: no result from <tool> since <time>.` where they said `It is inside <tool> since <time>.`, and the steer-unread wake lists its calls the same way.
All three wakes, when a call is open, add one sentence: a call listed with no result may already have returned, so check the crewmate's saved session before treating it as hung.
The first mate's context crew row says `no result from <tool> since <time>` in its `waiting` field, and the crew status answer and the Activity note say `no result from <tool> for <time>`.
All six readers take the phrase from `noResultFrom` (`src/core/orchestrator/openCallWords.ts`); the caution sentence has the same home.
No prompt text or tool description changes, so the fixed context does not move.
