# The asked draft tests' cohort

`src/core/orchestrator/changePublication.askedDraft.test.ts` is in the integration cohort,
as `changePublication.test.ts` beside it is:
each case opens a contribution from a project that is a real git repository,
with git at the run's own priority.
It keeps the 5 s default budget.
Its slowest case,
the prerequisite publication whose proof would mark the draft ready,
takes 0.12 s on a Mac.
