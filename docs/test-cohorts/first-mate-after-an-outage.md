# The first mate after an outage

`src/core/orchestrator/firstmateUnfinished.integration.test.ts` has a budget of 30 s for each case.
It runs the first mate's agent over real Pi,
over Pi on a saved custom connection,
and over the SDK's own client, boxed,
each against a local stub API that answers, is busy, goes silent or is gone.
Only the clock is the test's.

`src/core/orchestrator/providerReach.integration.test.ts` keeps the default 5 s for each case and has 15 s to make its certificate with OpenSSL.
It runs a local secure server,
a local proxy and ports nothing listens on.
