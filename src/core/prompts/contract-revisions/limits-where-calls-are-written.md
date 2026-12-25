# Limits stated where a call is written

An outside report (#1521) counted calls refused for limits an agent learned only from the refusal.
The project's own record showed four such places, and the captain chose "Build the small fix" on that evaluation's card.

What changed for the first mate:

- `infinitary-task-axi tasks`'s call template also shows `[--text "<Substring over title and goal>"]`, since sessions guessed `--query` and `--search`.
- `infinitary-task-axi sql`'s `query` field carries the title "One SELECT, such as from v_tasks_v1; --help names the views", which its call template shows, and its description's first sentence, the one concise help gives, names every view.
- An `sql` refusal for a column no view has names the columns of each view the query names.

A crewmate reads the same, and also the short title's room in `followup`'s template and the length of a story's risk reason in `prepare`'s and `merge-card`'s help.

Homes: the tasks verb's `showsWhenNeeded` (`src/core/axi/appToolRegistry.ts`), the `query` field (`src/core/pi/sqlTool.ts`), the refusal (`src/core/sql/sqlEngine.ts`), the `short_title` field (`src/core/pi/crewmateTaskTools.ts`) and the story's `risk` field (`src/shared/changePresentation.ts`).
Each number is read from the constant its own check uses.
A Claude session on typed tools now reads each field's schema title too, as a Pi one did (`zodShapeOf`, `src/core/session/toolArgs.ts`).
A crewmate's fixed context grows by about 30 tokens on commands and the first mate's by about 25, counted as the budget tests count, characters over four; help and the refusal cost nothing until read.

The altered served sentences, each marked:

- `tasks`'s template: kept; its words are as before, with `--text` added.
- `followup`'s template: kept; the short title's placeholder is now its room.
- `sql`'s template: kept; the query's placeholder is now its title.
- "One SELECT, ? per param.": kept as "One SELECT, each param a ?, over these views: ...", which concise help no longer cuts at its question mark.
