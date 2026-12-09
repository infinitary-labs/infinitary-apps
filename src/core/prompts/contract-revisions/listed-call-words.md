# A listed call reads as what the app has heard, not where the crewmate is

The captain chose, on a review's card, to reword every place that names a quiet turn's open call to what the app has heard.
The app lists a call from its start until it hears its end, so a call listed with no result can already have returned (a quiet turn on Dec 4 was misplaced that way).
The quiet and long-turn wakes now say `Its open calls: no result from <tool> since <time>.` where they said `It is inside <tool> since <time>.`, and the steer-unread wake lists its calls the same way.
The quiet and long-turn wakes, and the steer-unread wake when a call is open, add one sentence: a call listed with no result may already have returned, so check the crewmate's saved session before treating it as hung.
The first mate's context crew row says `no result from <tool> since <time>` in its `waiting` field, and the crew status answer and the Activity note say `no result from <tool> for <time>`.
All five readers take the phrase from `noResultFrom` (`src/core/orchestrator/openCallWords.ts`); the caution sentence has the same home.
No prompt text or tool description changes, so the fixed context does not move.
