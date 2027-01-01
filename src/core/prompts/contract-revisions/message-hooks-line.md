# A captain's hooks at a crewmate's message

A crewmate on the captain's home computer now runs the captain's `UserPromptSubmit` hooks at each message it gets (issue #3579, docs/hooks.md, "At a message").
The first mate read the hooks as running only before and after a call.

What changed for the first mate:

- The `hooks` catalog line says a hook can also run at each message a crewmate on the captain's home computer gets, as event `UserPromptSubmit`.
- It says such a hook only adds words to what the crewmate reads, that a block or failure is a line on the task's timeline while the message still goes, and that a crewmate on another computer gets its messages without it.

Homes: the catalog line in `src/shared/crewActionsActions.ts`.
The fixed context is unchanged, 0 tokens: the line is served only when the first mate reads this action, and grows by about 70 tokens there (characters / 4).
`node scripts/served-sentences.ts` lists no served sentence removed or altered.
