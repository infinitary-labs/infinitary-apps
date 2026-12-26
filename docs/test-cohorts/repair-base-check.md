# The repair base check's cohort

`src/core/orchestrator/repairBase.bounded.test.ts` runs in the integration cohort with a budget of 60 s.
At each rigor it declares 972 repairs through the check service in one database,
each with a read or two of a scratch folder by git that finds nothing (about 17 ms each on hosted Linux),
and 32 more over a small project in real git,
A stand-in answers the branch each change's work goes into, which git would look for with several more reads per declaration.
at the run's own priority.
