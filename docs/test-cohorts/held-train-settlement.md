# The held merge train check's cohort

`src/core/orchestrator/settleOwners.heldTrain.bounded.test.ts` runs in the integration cohort with the default budget of 5 s.
Its cases each start a real `git init` project through the crew harness, at the run's own priority,
and settle a GitLab merge request,
read through `inMergeTrain`,
that the train already held,
that GitLab refused to add for good beside a merge another actor made,
that the app added,
and that the train later removed.
It sets no budget of its own, so it keeps the default (`docs/test-cohorts.md`, "Budgets").
