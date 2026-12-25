# Helper Git push tests

`src/core/orchestrator/changePushBinding.test.ts` uses real Git and a disposable task record behind the publication tool.
It keeps the 5 s default budget; the Mac case takes 0.72 s.
`src/core/forge/gitEndpoint/placedPush.integration.test.ts` uses real Git, disposable bare repositories on loopback and a restarted helper Git endpoint.
It allows 20 s for the sequential Git commands; the Mac restart case takes 3.9 s.
