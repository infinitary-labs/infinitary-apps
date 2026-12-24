# The record log's order checks

Two files play every order of up to four steps on a real database, its log and the thread that folds it.
Each lets the word index's writer commit from its own connection at most once in an order, which keeps the number of orders in the low thousands.

| File | What it plays | Budget |
| --- | --- | --- |
| `src/core/standby/logs.bounded.test.ts` | the copies' stream reading the log, one test for each state a log is left in: 1,009 orders unfolded, 295 whole and 1,321 folding | 130 s (Linux fastest 25.4 s for the slowest of the three) |
| `src/core/storage/logFold.bounded.test.ts` | the folding between commits, 2,938 orders | 120 s, above the 75 s the rule gives, since a loaded Linux run took 43 s (Linux fastest 14.6 s) |
