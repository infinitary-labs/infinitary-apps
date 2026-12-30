# The budget of the check on a closed task's Linux group

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/tasks/closedTaskGroup.linux.integration.test.ts` | bash and sleep started through the real `systemd-run` in slices of the user's own systemd, under the task keeper the run builds with the C compiler; on a throwaway GitHub-hosted runner the probe turns that systemd on first, and a computer without one skips it (Linux only, a probe) | 20 s, 30 s on turning systemd on and building the keeper (2-core Linux arm64 VM: slowest case 0.8 s, which waits a 0.5 s grace period) |
