# A heavy run's pending processor check

A new waiting hold in `load/holds.json` keeps `checkProcessors` when it joined without a fresh resource reading and still needs its processor declaration checked against the one-run limit.
The line clears the field when the check is no longer needed, or refuses the hold when a fresh reading shows its declaration exceeds the limit.
The field is additive: an older build ignores it and drops it when it next saves the holds, so a waiting hold restored by that build is not checked against the processor limit.
A hold without the field, including one saved before the field existed, keeps its existing admission behavior.
