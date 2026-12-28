# Hooks

A person's own hooks hold for crew work on every model: Claude's client, Pi and Antigravity.
A hook is a command written for Claude Code's hooks, and Infinitary runs it itself at the action gate ([action gate](action-gate.md)), before each crewmate call and after it.
A hook before a call can stop it, or hold it for the captain's yes; a hook after a call can fail its result, and its words reach the crewmate with that result.
An organization's administrator can set hooks of their own in its policy, which run ahead of the person's on every model, except that on Claude one Claude Code's own managed settings also hold runs under Claude Code's rules ("An organization's hooks", below).

## The Hooks row

Settings, General has a Hooks row under Crew actions, off by default (`HooksRow.tsx`).
Turned on, it lists every hook found, each with:

- when it runs, before or after a call, and which calls it covers on every model, read from its matcher;
- its exact command;
- each file the command names, with the first 16 hex characters of the SHA-256 of its bytes and a Read button that shows its text, as the source holds it at that fingerprint or as its kept copy (`inf:settings:hooks:file`);
- its time limit, its own or 60 seconds, at most 10 minutes;
- where it was found.

Above the list, a line says hooks run on the computer that runs the crewmate, in its working copy, and that what the programs a command starts do is not kept.
No hook runs until the person presses its Turn on.
A hook Infinitary does not run is listed as Not run, with the reason: another event than `PreToolUse` or `PostToolUse` (`Stop`, `SessionStart` and the rest), a hook type other than `command`, a command longer than 8,192 characters, a command naming a file over 1 MiB under the home or project folder, a command naming a file from the project's folder that has no kept copy, which would run what the crewmate's working copy holds (a user hook's `$CLAUDE_PROJECT_DIR/...`, `./...` or `../...` anywhere in the line, or a relative path where the line names its program or the script a shell or interpreter runs, such as `.claude/hooks/guard.sh` or `bash scripts/check.sh`; for a project hook, such a file missing from the project's folder), a matcher that is not a regular expression, a time limit that is not between 1 second and 10 minutes, or more than 64 hooks.
Turning the row off stops every hook at once and keeps what was turned on, so turning it on again restores them.
An organization's hooks list above the person's under Set by your organization, whether the row is on or off, read-only, each with its sources ("An organization's hooks").

## Where hooks come from

`findHooks` (`src/core/hooks/hookSources.ts`) reads three sources, each time the list is read:

- The `hooks` key of the person's Claude Code user settings, read through the client library's own settings reader, its user tier alone.
- Each project's `.claude/settings.json` and `.claude/settings.local.json`, read from the project's own folder, never a task's working copy; a project's hook covers only that project's tasks.
- Hooks written in the row's Add a hook form, kept in Settings.

A crewmate cannot add, change or turn on a hook: it writes only in its working copy, which is never a source.
The first mate reads the list through the `hooks` catalog line and says which hooks are on; its offer opens Settings, General, and it never turns one on.
Plugin hooks never reach a crewmate.

## Kept copies

Turning a hook on keeps a copy of its command and of each file its command names (`HomeHooks`, `src/core/hooks/homeHooks.ts`, the one writer, under `userData/hooks/files/<sha256>/<name>`).
A file counts when a word of the command, quotes taken off, names a regular file under the home folder or the project's folder, directly or through `~`, `$HOME` or `$CLAUDE_PROJECT_DIR` (`hookCommandFiles`, `src/core/hooks/hookCommand.ts`).
The command that runs names each kept copy in place of the file; what the named programs read when they run is not kept.
Only kept copies run.
A source that changed since, in its command, matcher, time limit or any file's bytes, shows Changed beside the approved copy, which keeps running until the person presses Turn on again; a hook no longer found shows Removed and keeps running until turned off.
Turn on names the fingerprint of what the person saw, and the home refuses it when the source changed since.
The kept copies cross with the record in a home move and stream to each computer that keeps a copy of it (`RECORD_ROOTS`, [devices](devices.md)).

## An organization's hooks

An administrator sets hooks in the policy key `hooks`, in Claude Code's own `hooks` shape ([administrator policy](managed-policy.md)), so a company's Claude Code hooks carry over unchanged.
Every source's hooks join, each hook once, and an unreadable source adds none; a task runs the hooks of its effective policy, the strictest of its home's and its computer's (`taskPolicy`).
Infinitary reads them from its own policy, never from Claude Code's settings files.

Each `command` hook at `PreToolUse` or `PostToolUse` runs ahead of the person's hooks at every crewmate call it covers, whether or not Hooks is on (`organizationRuns`, `src/core/hooks/organizationHooks.ts`).
It runs as written, with no kept copy, since the administrator installed what it runs: each program the line runs, and each script a shell or interpreter it names runs, is an absolute path, and no word names a file from the project's folder (`organizationCommandProblem`, `src/core/hooks/hookCommand.ts`).
A hook written another way stops every call it covers, and fails every result after one, rather than being left out, so a policy written wrong fails closed: a command that is missing, not absolute or from the project's folder, a matcher that is not a regular expression (it then covers every call), a time limit not between 1 second and 10 minutes, or `args`.
Another event or hook type is listed as Not run and does nothing.
Infinitary does not read Claude Code's `if` filter: such a hook runs on every call its matcher covers, and its Settings row shows the rule and says so.
Its answers are read as the person's are ("Answers"), except on Claude for a hook left to the client (below); an organization's stop or ask is the answer without the person's hooks running, and after a call the organization's hooks run first and every hook still runs.

`allowManagedHooksOnly: true` keeps only the organization's hooks: the person's and projects' hooks run nowhere, the Hooks switch shows Off with the policy's sources, and every change to the list is refused with `PolicyLocked` (`HomeHooks`).
The person's approved copies stay kept, and run again once the key goes.
On a computer that runs work, that computer's own policy's hooks join those the home sent, and its own `allowManagedHooksOnly` leaves only the organization's (`homeCrewHooks`, `src/core/helper/homeActionGate.ts`).

On Claude, a hook the client's own managed tier already runs in every session is left to the client, so the same command never gates one call twice (`clientRunsOnce`, `src/core/claude/claudeOrganizationHooks.ts`): the managed tier's command hooks with the same event, matcher and command that stop every call they cover, unless that tier sets `disableAllHooks`; a tier hook marked `async`, `asyncRewake` or `once`, or limited by `if`, stops no call or only some, so the organization's hook still runs at the gate ([harness policies](harness-policies.md), "Claude Code's hooks").
Such a hook is run by Claude's client under Claude Code's own rules instead of the ones above: a time limit, or a program that cannot start (exit 126 or 127), lets the call run; its ask is not held for the captain's yes under Full access; it runs beside the person's hooks rather than before them, so its stop does not keep theirs from running; and its stop writes no action-gate line on the task's timeline.
The Settings list and the organization's policy row say so in one line each.

## The wire

A hook reads Claude Code's hook input on standard input and answers as Claude Code reads an answer, so a script written for Claude Code works unchanged on every model (`src/core/hooks/hookWire.ts`).
Each runtime's calls are named as Claude Code names them: Pi's `bash`, `read`, `write`, `edit`, `grep`, `find` and `ls` become `Bash`, `Read`, `Write`, `Edit` or `MultiEdit`, `Grep`, `Glob` and `LS` with Claude Code's field names, Antigravity's calls by their protocol kind, and the app's own tools `mcp__infinitary__<name>`.
A crewmate served the app's tools as commands (`docs/axi-commands.md`, "The switch"), such as any crewmate in any build, calls them in its shell, so a hook sees each such call as `Bash` with the command line, never as `mcp__infinitary__<name>`.
The exceptions are a Claude crewmate under a Claude Code policy whose sandbox lets no command out, an unsafe data reader and a crewmate whose computer has no task channel: each runs the app's commands through the app's own tool, so a hook sees each such line as `mcp__infinitary__app_command` with the line in its `command` (`docs/axi-commands.md`, "Under a sandbox policy" and "With no task channel").
A path is absolute, from the working copy when the call named it relative.
`cwd` and `CLAUDE_PROJECT_DIR` are the task's working copy, and `session_id` is the crewmate's conversation.
`transcript_path` is the app's record of that conversation,
beside the task's other sessions:
on Claude the app's copy of the client's transcript,
in Claude Code's shape;
on Pi the session's own file,
and on Antigravity the record the app writes from the program's updates,
both in Pi's session shape.
An after-call hook's record holds the call it runs after,
so a hook that counts a session's calls counts each one by the time it runs.
Claude is the exception when the client has not written the call, or the app has not read it, within 2 seconds,
or the session retires or goes on under a new id first:
the hook then reads the copy as it stands, which may not hold that call.
A call whose turn ends first starts no hook (`src/core/hooks/hookRunner.ts`).
On Claude the app brings its copy up after a call until the copy holds it,
since the client writes its transcript on a timer of its own and nothing before an after-call hook (`CALL_LINE_WAIT_MS`,
`src/core/claude/claudeSessionRecord.ts`).
A before-call hook's record may not hold its call yet:
Antigravity's record writes a call only once it ends,
and on Claude the copy stands as the app last brought it up.

An after-call hook's input on Claude and Pi also names the model response that asked for the call,
in a field Claude Code does not send,
so a hook can tell a new response from one it has seen without reading the record (`src/core/hooks/hookResponse.ts`):

```json
{ "infinitary_response": { "id": "9f3c2a1b", "index": 7 } }
```

`id` is the response's entry in the record:
on Claude the uuid of the first line the client wrote for that message,
on Pi its entry's `id`.
`index` numbers the session's responses that asked for calls, from 1, in the order its record gives them.
Every call one response asked for carries the same `id` and `index`,
and the next response that asks for a call carries the next `index`.
The numbers come from the responses the record gives, never from its size,
and while the app runs they belong to the session, not to what its record holds now.
A compaction's summary joins the record and leaves the responses before it in place.
Before a response takes a number, and when a hook's call is not in the record by its end,
the app confirms that the record still holds every byte it read.
A record written again, as another file or in place, however much of it stayed as it was, is read from its start:
each response it still holds keeps its number, none is numbered twice,
and new responses carry the next indexes in their order, even when the responses before them are gone.
The app reads the record on a thread of its own,
so a hook waits for it no longer than its call runs, and on Claude no longer than its 2 seconds.
That thread takes the records of all sessions in turns, reading at most 8 MiB of a record a turn,
so one session's long record delays another session's hook by a turn, not by its whole length;
only a single line longer than that is parsed in one turn.
After the app restarts, the numbers come again from the responses the record holds,
so responses a record lost before the restart no longer count.
A session that goes on under a new id, such as a Claude session the app renews, numbers its own record from 1.
The field is absent before a call,
on Antigravity, whose program names one response's calls one by one, each answered before the next, and marks no response's end,
on a subagent's call,
and while the record does not hold the call,
such as on Claude when the copy does not hold it in time.

## Answers

The organization's hooks whose matcher covers the call run at once, then every turned-on hook of the person's that covers it (`beforeCall`, `afterCall`, `src/core/hooks/hookStep.ts`).

Before a call:

- Exit 2, `deny`, `block` or `continue: false` stops the call, and no yes lifts it.
- `ask` stops the call until the captain's yes on a consent card covers that exact call, once, as any gate stop's yes does.
- `allow` never skips a later step of the gate.
- Any other non-zero exit lets the call go on to the gate, as Claude Code does, and the crewmate reads the hook's words: with the call's result on Claude and Pi, or with the gate's stop, and leading the next prompt on Antigravity.
- A hook that cannot start, whose kept copy is missing, or that runs past its time limit stops the call.

When hooks disagree, a stop wins over an ask.
After a call, exit 2, `decision: "block"`, `continue: false`, a hook that cannot start or one past its limit fails the result: the crewmate reads the call as failed with the hook's words.
`additionalContext` joins the result's words.

A hook's stop, ask or failed result is a line on the task's timeline, with step `hook`, the hook's source and command, and its answer.

## Where it runs

Hooks run on the computer that runs the crewmate, under its task's process root, with the system shell (`runHook`, `src/core/hooks/hookRunner.ts`).
On Windows that shell is `cmd.exe`, which answers a program it cannot find or start with exit 1, the code a hook's own failure gives, where `sh` answers 126 or 127.
So before a line runs there, the runner looks for the program of its last command, the one whose exit is the line's, as `cmd.exe` finds it: at the path the line names, or in the working copy and then each folder of the search path, each with the endings `PATHEXT` names (`missingWindowsProgram`, `src/core/hooks/windowsProgram.ts`); a program it does not find is a hook that cannot start.
`cmd.exe` runs only a line's first line, so only that line is read.
The runner leaves the line to `cmd.exe` when its program is one of `cmd.exe`'s own commands, is named through a variable, an escape or a wildcard, or comes after another command without an absolute path, since an earlier `cd` or `set PATH` can move it.
A program that is there but cannot start, such as a damaged one, answers exit 1 and lets the call go on.

- Claude: the crewmate's `PreToolUse` hook runs them before the gate, and an in-app `PostToolUse` hook runs the after-call ones, whose failure the model reads after the call (`claudeActionGate`).
  The client waits for both callbacks as long as a timer can, since a callback it gives up on lets its call run (`GATE_HOOK_TIMEOUT_SECONDS`).
- Pi: `beforeToolCall` and `afterToolCall` (`gatePiCalls`); a failed result is an error carrying the hook's words.
- Antigravity: the permission ask the program sends before every call runs them first, and a stopped call's words lead the next prompt (`CrewGate`).
  The program's own after-call hook can only replace a call's result, is not given the result, and leaves the result as it was when it fails to run or times out, so it cannot fail a result as a hook that cannot start must here.
  The app runs the after-call hooks itself when the program reports a call done; one that fails the result ends the turn, and its words lead the next prompt.

### On another computer

The approved copies travel in the personal set under `.infinitary-hooks/<sha256>/<name>` ([personal resources](personal-resources.md), "One set, kept on each computer"), sent while Hooks is on, whether or not the personal instructions and skills are.
Each prompt carries the task's turned-on hooks as they stand (`hooks`, `personal-hooks` contract change), and the computer runs them from the set it keeps.
A copy the computer does not keep yet stops the call it covers, with words saying so.
A computer without the change is sent no message while the task has a hook turned on, so the task waits there until it updates (`hooksRefusal`); one without the `organization-hooks` change waits the same way while the task has an organization's hook.
An administrator's policy that keeps personal resources off a computer keeps the copies off too, so a covered call stops there.

## Cost

A hook runs outside the heavy-run line, so a slow one, such as a whole-project type check after every edit, slows every call it covers.
