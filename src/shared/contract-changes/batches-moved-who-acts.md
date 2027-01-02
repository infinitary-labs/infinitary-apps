# A waiting change that moved says who has its new version

`batchesViewSchema` (`src/shared/batches.ts`) adds optional `practiceMovedNext` on each waiting change in `line` that carries `practiceMoved`, while the task's approval stands: `crew` while its crewmate still has the new version, which that approval does not cover yet, and `checks` once the approval covers it and only its checks are left.
It is worked out from the record at each read and saved nowhere.
An older view ignores the field and says the change moved since its approval, as before.
An older home omits it, and the Batches panel then asks for the approval again, as it does when no approval stands.
