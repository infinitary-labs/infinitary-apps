# The budget of the check on who the terminals' holder answers on Windows

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/terminals/holder/holderCrew.windows.integration.test.ts` | the real terminals' holder on loopback, a real Windows job a separate Node program made for a Node shell, and the program that shell left running, which asks with the holder's key four times over three of the holder's looks; it runs only on Windows, in the Windows check's tests job (`.github/workflows/windows.yml`) | 90 s |
