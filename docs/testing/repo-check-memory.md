# The memory of the type check

Repo rule: how `pnpm check:changed` and `pnpm typecheck` size their place in the heavy-run line; no app behavior reads it.

- `pnpm check:changed` asks nothing when its scope is `none`,
  2 processors and 5120 MiB (1 lane) for a rebase `typecheck`,
  2 processors and 5120 MiB (1 lane) for a `full` check that lints at most `FEW_LINT_FILES` (40) files (only the changed files Biome's `files.includes` and a known language admit,
  plus renderer files for the adherence lint,
  count:
  docs,
  workflows,
  scripts and images do not),
  and 4 processors and 6144 MiB (2 lanes,
  derived from the granted place rather than `jobCores()`) for a `full` check that lints more (measured 30.75 s at 2.86 avg processors on the Mac mini,
  19.6 s at 3.8 on the MacBook Pro).
  Lint time barely grows with the files linted,
  and four idle processors were rarely free on the Mac mini beside the runs a batch merge starts,
  so the smaller place lets a check of a typical branch start beside them;
  a wide change keeps the second lane for its larger incremental typecheck.
  The typecheck holds most of a check's memory, so one lane asks what the typecheck alone holds at its peak (next), and a second lane 1 GiB more for the step it runs beside it (`checkChangedNeeds`).
- `pnpm typecheck` asks 2 processors and 5120 MiB (`TYPECHECK_NEEDS`), one `check:changed` lane's place, for the same `tsrs -b`.
  What tsrs 7.1.0 used on the 14-core Mac mini, each run's own peak footprint and its average processors:

  | The check | Runs | Peak memory | Processors | Time |
  | --- | --- | --- | --- | --- |
  | Nothing changed | 3 | 0.1 GiB | 1.2 to 1.4 | 2 to 3 s |
  | One test file edited | 3 | 1.4 GiB | 1.3 to 2.4 | 2 to 6 s |
  | One widely imported file edited | 3 | 3.8 to 3.9 GiB | 1.9 to 3.8 | 7 to 16 s |
  | From zero | 9 | 3.7 to 4.2 GiB | 2.2 to 3.8 | 7 to 12 s |
  | After a rebase | 12 | 3.7 to 4.7 GiB | 2.4 to 3.8 | 7 to 13 s |

  It asks fewer processors than the last three use, since a run that asks 4 waits far longer in a busy line, and running short of processors only slows it.
