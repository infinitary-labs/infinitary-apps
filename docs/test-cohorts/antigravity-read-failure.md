# The Antigravity read failure test

`src/core/antigravity/antigravityReadFailure.integration.test.ts` has the 5 s default budget.
It runs a scripted stand-in for the Antigravity program's sign-in check and usage report as a real child process, once stopped at the check's time limit.
It reads the reason a failed allowance read keeps.
