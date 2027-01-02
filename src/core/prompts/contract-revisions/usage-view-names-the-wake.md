# The usage view names what woke a turn

An outside report (#2395) asked for a record of what woke each Claude turn, and the captain chose to build it on that evaluation's card.
The record is kept in the usage ledger, and the published view `v_usage_v1` gained its column, `woken_by`, so an agent can read it.

What changed for the first mate: `infinitary-task-axi sql`'s full help lists `woken_by` last among `v_usage_v1`'s columns.
A crewmate reads the same.
No rule is added, and nothing the first mate does turns on the column.

Home: the `query` field's description (`src/core/pi/sqlTool.ts`), which reads the columns from `PUBLISHED_VIEWS` (`src/core/storage/views.ts`).
The help costs nothing until read, and the fixed context does not grow.

The altered served sentence, marked:

- "The views and their columns: ...": kept; its words are as before, with `woken_by` after `cost` in `v_usage_v1`'s columns.
