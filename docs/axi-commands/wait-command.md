# The wait command

`infinitary-wait-axi` waits in the crewmate's own shell until an HTTP(S) URL answers (`--url <url>`) or a file exists (`--file <path>`),
bounded by `--timeout <seconds>` (1 to 86400 seconds) and optional `--interval <seconds>` (default 1,
up to 60).
Its launcher dispatches directly to `resources/axi-bin/infinitary-wait-run` in Bash without crossing the task channel, so it passes through the action gate and sandboxes like any other shell command.
It stays out of `APP_TOOL_COMMANDS`, and `crewCommandTool.ts` refuses it inside `outsideSandbox` and `outsideContainer` (including `--help` and `-h`).
It is not installed inside containers, so `outsideContainer` tells the crewmate to wait with a short loop in a background command in its container shell instead.
`CREWMATE_WAIT_LINE` (`src/core/pi/piResources.ts`) serves the command's instruction line to Pi and Claude crewmates only,
excluding Antigravity,
containers,
fenced readers,
and remote computers that do not list `wait-command`.
It exits 0 when the condition holds, 124 on timeout, 2 on invalid arguments (including `--command`), and 127 when `curl` is unavailable for `--url`.
URL checks invoke `curl` with `-q -g -fs` and cap `--max-time` at the remaining time left; every `awk` call runs with `LC_ALL=C` so decimal formatting stays locale-independent.
