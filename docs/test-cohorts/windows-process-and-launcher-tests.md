# The Windows process reading and launcher tests

`src/core/placed/windowsProcesses.integration.test.ts` reads Windows' own process table,
connection table,
working folders and jobs with real Node programs,
a Git Bash and a Pi shell through the real job manager,
a Vite build of a stand-in app,
and the real launcher and crew commands under Git Bash and PowerShell.
It runs only on Windows, in the Windows check's tests job (`.github/workflows/windows.yml`), and its budget is 60 s per case.

`src/core/axi/windowsLauncher.integration.test.ts` runs the crew commands' `.cmd` launcher scripts and the crew shell in bash with seeded Windows command lines.
It runs on every system, and on Windows in Git Bash in the Windows check's tests job; its budget is 15 s per case.

`src/core/claude/claudeCrewShell.integration.test.ts` starts the crew shell the way Claude's client does on macOS and Linux,
and on Windows exercises `handedWindowsShellEnv` (`CLAUDE_ENV_FILE`) for shell commands,
direct Git Bash for hooks and tool servers,
and `infinitary-crew-shell --exec` for `.cmd` launchers,
with input open.
Its input cases run on every system, and on Windows in Git Bash in the Windows check's tests job; its search path cases need a zsh or bash in the system's folders, so they skip on Windows.
On Windows the file first starts Git Bash and the programs its cases run (`sh`, `bash`, `cat`, `env`) once, in a file-level `beforeAll`, without the crew shell:
a hosted Windows machine reads those programs from its system disk the first time, in about 330 small reads one after another,
which took 1.2 to 2.4 s on a quiet disk and up to 54 s beside other programs' writes, against 0.2 to 1.2 s once they were read.
Each case then keeps the 5 s default for its command (and for `infinitary-crew-shell --exec` in the launcher case), not the machine's disk.

`src/core/claude/claudeCrewLongCommand.integration.test.ts` opens a Claude crewmate session on Windows with the real client (falling back to the SDK's bundled client) against a local stub API and runs a >12,000-character command on client 2.1.337+ (short fallback on older clients such as 2.1.234) that leaves a Node process running,
a heredoc command that reads stdin,
and a gateway-key case verifying `Bash` (and `Monitor` on 2.1.337+) commands drop gateway keys while chaining any existing user `CLAUDE_ENV_FILE`.
It runs only on Windows, in the Windows check's tests job (`.github/windows-tests/claude-long-command.yml`), and its budget is 90 s per case.
