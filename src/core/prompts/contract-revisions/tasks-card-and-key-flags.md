# The tasks query names `--card`, `--key` and `--field` in command mode and describes `--card`

GitHub issue #2870 reported that served command text still wrote unflagged `tasks card` and `tasks key <key>` forms that `infinitary-task-axi tasks` refuses as positional arguments, and that `--card` had an empty description in `infinitary-task-axi tasks --help`.
`src/core/pi/piResources.ts` already emitted `--card` in command mode on `main`; this revision updates the remaining served sentences and adds the `--card` parameter description.

## What changed

- `TASKS_QUERY_PARAMETERS.card` (`src/core/pi/taskTools.ts`) now describes the flag as `"One card by id, read alone without other filters."` (51 characters), shared by both the first mate's and crewmates' `tasks` tool and shown in `infinitary-task-axi tasks --help`.
- Served card-read sentences emit `infinitary-task-axi tasks --card` in command/seat mode while keeping `tasks card` in tools mode: `reviseRequiredActionToolDescription`, `reviewCardRules`, and `steerNotAnswerRefusal`.
- Served task-key and field-read sentences emit `infinitary-task-axi tasks --key <key>` (and `--field reports`) in command/seat mode while keeping `tasks key <key>` (and `field reports`) in tools and kept-placeholder modes: `renderDependencyClosed`, `programStartedAnswer`, `deliveredAsk`, and `wholeAsksReceipt`.

Nothing changes in what `tasks` or `infinitary-task-axi tasks` accepts or returns.

## What it costs

On tools, the `tasks` schema grows by 51 characters (about 13 tokens) for the new `card` description.
On commands, `infinitary-task-axi tasks --help` shows that same 51-character description for `--card`; the affected command-mode sentences grow by 2 to 4 characters each.
