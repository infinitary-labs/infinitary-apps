# Waiting calls to one connection share one card, and one can be changed

INF-18817's approved plan, built by INF-18855: nine waiting emails raised nine approval cards, and the captain asked for one card for waiting actions of any kind, "this solution needs to be generic and can cover other approvals as well".
A first mate's waiting calls to one connection now join its open approval card for that connection, a row each, as a crewmate's did.
One press answers every row, and the first mate hears it as one `write-answered` wake that names them all.

What changed for the first mate:

- `use_integration`'s description says that its waiting calls to one connection share one card, and that their outcomes arrive once.
- `use_integration` takes `replaces`, the ask id of its own waiting call of the same connection and action: the new call takes that row's place, and the earlier version never runs. A `replaces` that names no such call is refused with nothing kept or sent, and the refusal says to leave it out to ask for one more row.

What changed for a crewmate: the same `replaces`, on `infinitary-integrations-axi call --replaces` and on an unsafe data reader's `use_integration`.

Homes: `use_integration`'s description for both rules, and the refusal (`replacesCallRefusal`) for a name that fits no waiting call.
The first mate's description and its new parameter add about 46 tokens of fixed context (characters / 4), and an unsafe data reader's about 31.

Served sentences removed or altered (`node scripts/served-sentences.ts`):

1. tool use_integration
   - Before: Give reason: an always allowed one runs, though a place whose entry carries asks may hold it on its own question, which shows the reason; otherwise the app asks the captain on its own card.
   - After: Give reason: an always allowed one runs, though a place whose entry carries asks may hold it on its own question, which shows the reason; otherwise the app asks the captain on its own card, where your waiting calls to one connection share one card.
   - Mark: kept, with the shared card added.
2. tool use_integration
   - Before: Emit no card and do not repeat the call; the outcome arrives once as write-answered.
   - After: Emit no card and do not repeat the call; the outcomes arrive once as write-answered.
   - Mark: kept, in the plural, since one press answers every waiting call on the card.
