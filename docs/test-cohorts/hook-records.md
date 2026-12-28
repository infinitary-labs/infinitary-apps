# The record a hook reads after each call

`src/core/hooks/hookRecord.integration.test.ts` has a budget of 25 s (Mac slowest case 4.6 s).
It runs a real Node hook after each of ten shell calls on each runtime,
reading the record and the response its input names:
the boxed Claude client and a Pi session against a local stub API,
and a scripted stand-in for the Antigravity program run as a real child process.
