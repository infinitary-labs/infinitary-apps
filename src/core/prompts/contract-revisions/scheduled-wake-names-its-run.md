# A scheduled wake names its run and exact times

An automation that should act only for one hour could not tell a late run from one on time.
The run's record already kept its planned and fired times, whether it caught up, how many occurrences folded into it and where its delivery stands, and `automation.history` with `run` answered it.
But a scheduled wake named neither its run nor its times, so a delayed wake could be bound to its hour only by its display text.

## What the first mate is now told

- A clock rule's scheduled wake names its run and that run's exact times in UTC after the rule and its project: `[fm-op] scheduled by automation <id> "<name>", run <run> planned for <ISO time> and fired at <ISO time> (catch-up - ...): <prompt>`.
  A folded run keeps its first occurrence's planned and fired times, and the catch-up words still count what folded in.
  Home: the scheduled wake (`src/core/orchestrator/noticeWakes.ts`).
- An event rule's run is planned when it fires, so its wake names `run <run> fired at <ISO time>` after the events it carries, before the words on outside evidence.
  Home: the scheduled wake.
- A wake queued before this change carries the run alone, and names `run <run>` with no times; one with no run reads as before.
- `automation.history`'s line in the reads list now says each run carries its planned and fired times, whether it caught up and the occurrences folded in (`missed`), and that `run` takes the id a scheduled wake names as well as a listed run's.
  With `run` it answers that run while its record is kept, however many newer runs the list shows first, and an event rule's run says how many of its events joined it while it waited (`folded`), absent when a run saved before events were marked leaves it unknown.
  Home: that read's description (`src/core/pi/appReads.ts`), listed on demand by `app_state` with `area: "reads"`.

No rule is said twice: the wake names the facts, and the read's description says where their record is.
The fixed context is unchanged, since the reads list is served on demand.
A scheduled wake grows by about 40 tokens.

## Altered sentences

`node scripts/served-sentences.ts` lists none for either seat: the reads list and the wakes are outside the text it measures.
By hand, in `automation.history`'s line of the reads list:

- Before: One automation rule's recent runs, newest first, each with where its delivery stands, what it found and what it led to.
  After: One automation rule's recent runs, newest first, each with its planned and fired times, whether it caught up, how many occurrences it folded in (missed), where its delivery stands, what it found and what it led to.
  Kept: every fact it named, with the times, catch-up and folded count added.
- Before: The prompts are left out; run, a listed run's id, answers that one run whole, its prompt as sent included.
  After: The prompts are left out; run, the id a scheduled wake or a listed run names, answers that one run whole while its record is kept, however old, its prompt as sent included, and for an event rule how many of its events joined it while it waited (folded, absent when not known).
  Kept: what `run` answers, now also taking the id a scheduled wake names, reaching a run older than the recent list and counting an event rule's folded events.
