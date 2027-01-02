# A message that names skills asks the first mate to keep the names in the work's words

Upstream issue 1387 asks that a crewmate run a skill kept for the user alone (`disable-model-invocation: true`) when the person names it in their own typed words, one as `/skill-name` or several as `$skill-name1 $skill-name2`.
A name counts in a task's ask, on a Crewmate tab line and in a reply under a crewmate's card.

The app serves a crewmate the skills its task's ask names only when the captain typed the same names in the message the work comes from (`src/core/orchestrator/typedSkills.ts`), so the first mate's own copy of their words cannot unlock a skill they never named.
That only works when the first mate keeps the names in the ask, so it is told so.

What the first mate is now told:

- A captain-turn wake whose typed words name a skill as a leading `/name` or as `$name` carries a `[skill names]` note: if it starts or files work from the message, keep each of those names in `user_words` exactly as the captain typed it, since the app serves the skills the ask names that the captain typed too, and no others. A message spoken on a call or sent through the person's own command carries no note, since only words typed in a window name a skill.

Home: the captain-turn wake (`SKILL_NAMES_NOTE`, `src/core/orchestrator/wakes.ts`).
The fixed context does not grow: the note rides only a wake whose message names a skill, at about sixty tokens.
