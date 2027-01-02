# GitHub CLI's sign-in on Windows

`src/core/forge/signIns.windows.test.ts` offers, keeps, reloads and reads a sign-in through a stand-in `gh.exe`, a copy of node in a folder with spaces, run at the run's own priority.
It runs only on Windows, in the Windows check's tests job (`.github/windows-tests/github-cli-sign-in.yml`).
It keeps the 5 s default.
