# Wait for an outside event

Issue #2721 asks for a crewmate to wait for an outside event (a URL answering, a file appearing or a command exiting) without polling from its shell, with the app waking the task when the condition holds or the timeout passes.
A crewmate is now served a `wait_for` tool that registers one condition and a timeout as a background watcher of its own shell and ends its turn; the watcher's exit wakes the task through the existing background-job exit path (`WAIT_FOR_TOOL`, `src/core/pi/crewmateTaskTools.ts`; `startWaitFor`, `src/core/waits/conditionWait.ts`).
The watcher runs where the crewmate's shell runs: on this computer through `CrewToolHooks`, and on a computer that runs work through `conversationHostedTools`.
A computer that runs work is offered `wait_for` only when it lists `wait-for-outside-event`; an unsafe data reader, which has no shell, is not served it.
The Firstmate's own tools and prompt are unchanged.

## Served sentence ledger

- Added (tool description, crewmates served `wait_for`): Wait for an outside event without polling from the shell: pass one of url, file or command and timeout_seconds, then end your turn. Returns at once after registering a background watcher; the app wakes you when the condition holds or the timeout passes, and the wake reports which and the watcher's output. url holds when it answers with a 2xx or 3xx response; file holds when the path exists; command holds when it exits, whatever its exit code. Use this instead of repeated sleep, curl or ls calls.
- Added (tool parameters, crewmates served `wait_for`): the descriptions of `url`, `file`, `command` and `timeout_seconds`.
- Added (tool answers, crewmates served `wait_for`): `Waiting in background job <id> for ... End your turn; the app wakes you when the condition holds or after <seconds> seconds.`; `The wait did not start as a background job ...`; the watcher's held lines `wait_for held: file exists: <path>`, `wait_for held: URL answered: <url>` and `wait_for held: command exited <code>`; its timeout lines `wait_for timed out after <seconds>s: file did not appear: <path>`, `wait_for timed out after <seconds>s: URL did not answer: <url>` and `wait_for timed out after <seconds>s: command still running, stopped`.
- Added (refusals served only to the crewmate): `Pass exactly one of url, file or command.`, `url must be a full http or https address.`, `file must name a path to wait for.`, `command must name a command to wait for.` and `timeout_seconds must be a whole number from 1 to 3600.`
- No sentence is altered or removed.
