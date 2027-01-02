# A card in view is not the topic

INF-26458 found that a message typed while a card was only on screen was served twice as being about that card's task, beside the line that calls the card a hint.
The app now tells the two apart, and words that name no merge are asked about.

What the first mate is now told:

- The turn's `about` line names a task only when the captain opened it, by its record or a past card of it, or when they replied on a card. A card only on screen is served in `visible_card_hint` alone, which is unchanged.
- `open_work` gives a message's `pointed_at` only for a task the captain opened or whose card they replied under. A message saved before this has none.
- The captain's words pass a merge only when they name it, or answer a card or Crewmate tab message about it; words that name no merge are asked about on a card, whatever card is on screen.

Homes: the last rule is one sentence (`MERGE_WORDS_RULE`, `src/shared/holds.ts`), served by the refusal of a merge that asks first and, through `QUOTE_RULE`, by the `delivery` guide and the refusals of a quote.

No sentence of the prompt or of a tool is removed or altered.
Sentences altered elsewhere:

| Before | Mark |
| --- | --- |
| "A question, a greeting, or a remark about something else is no yes: ask them on a card instead." | kept, followed by the merge sentence |
| The asks-first refusal's "quote their exact words (from cites one not in this turn)." | kept, followed by the merge sentence |

Cost: nothing on the fixed context; about 55 tokens in the guide and in those refusals, read only when they are.
A crewmate is told nothing new.
