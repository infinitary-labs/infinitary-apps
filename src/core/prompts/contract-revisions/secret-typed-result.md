# A secret use can hand back approved number and date fields

INA-6's plan, part 1 (the captain chose "Approve and build" and, for who approves which fields may leave a program, "You, on each run's approval card; no release needed"): a crewmate's Secrets command takes `--result` on `inject` and `check`, up to four required number or date fields written as a task's `result_schema`, so it can act on a figure such as a month's cost while the rest of the program's output stays private.
The crewmate's Secrets line says that only these approved fields, and only after exit status 0, come back; `check` answers the problem `result` for a field set Secrets does not take.
The `secrets-use-ended` wake gains one sentence, sent only for a run that named fields: the fields it handed back, or the one that did not fit, never other output.
A run that names fields is never covered by Allow for this task.
Each rule's one home is its wake, the command's help or the crewmate's Secrets line. The first mate's prompt and tools are unchanged; the crewmate line grows by about 35 tokens.

Served sentences removed or altered (`node scripts/served-sentences.ts`), crewmate prompt, 1:

1. Before: "Values and raw recipient output never return to you." After: "Values and raw recipient output never return to you; only the typed fields a run names with --result, and the captain approves, come back after exit status 0." Mark: kept, since values and raw output still never return and the clause names the one exception.
