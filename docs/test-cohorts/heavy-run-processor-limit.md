# New heavy-run processor limit

`src/core/placed/loadClaims.processorLimit.integration.test.ts` exercises native load wrappers and task channels with recorded capacity for immediate and deferred processor refusals.
Its per-case budget is 40 seconds; the slowest case observed on a Mac took 7.8 seconds.
