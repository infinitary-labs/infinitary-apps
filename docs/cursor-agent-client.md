# The Cursor client

Infinitary runs crewmates on a person's Cursor plan through Grok Build, Cursor's agent program the person installed (`grok`), in its mode for other apps, `grok agent --no-leader stdio`.
Pi cannot reach a Cursor plan, so this backend runs outside Pi as the Claude and Antigravity clients do (`docs/claude-client.md`, `docs/antigravity-client.md`).
The captain granted this exception to the rule that every supported subscription runs through Pi, for crewmates only and through Grok Build, with no written yes from Cursor (`docs/principles.md`).
It serves crewmates only: never the first mate's seat, the app's one-off questions or an unsafe data reader.
A computer that runs work runs Cursor crewmates on its own sign-in ("On a computer that runs work").
Every Cursor touchpoint stays behind `src/core/cursorAgent/`, and the words and links people read live in `src/shared/cursorAgent.ts`.

The provider id is `cursor-agent`.
The older `cursor` id names a Cursor backend that was removed; its stored accounts and tasks stay skipped (`RETIRED_PROVIDER_IDS`, `docs/architecture.md` §16.2).

## Cursor's terms

Cursor's acceptable use policy (`https://cursor.com/acceptable-use-policy`) forbids "Accessing the Service through automated or non-human means, whether through a bot, script, or otherwise", and Cursor may count crewmates run by another app as such access.
A use Cursor judges against its terms can cost the person their Cursor account, and a plan an employer pays for also follows the employer's agreement with Cursor.
So the sign-in says all of this before anything starts ("Signing in"), quotes the policy's sentence in Cursor's own English in every language, and links to the policy and to Cursor's terms of service.
Each Cursor account connected must be the person's own plan.
Only one Cursor account runs at a time per computer (`accountMode: "one_active"`), and nothing rotates between accounts by itself.

## What it may and may not do

The program holds the person's Cursor sign-in, and only the program uses it.
Infinitary never reads, copies or sends that sign-in, never calls Cursor itself and never names itself as another client: it names itself `infinitary` in the protocol's `initialize`.
Tests use a scripted stand-in for the program (`tests/helpers/grokStandIn.ts`), never a real Cursor sign-in; `src/core/cursorAgent/cursorAgentTools.live.test.ts` runs the real program on the Cursor account the app's own sign-in made in a scratch store, one named check per run, only when a person asks for it (`docs/test-cohorts.md`).
It runs only on a store the isolated launcher made and left its reference in once the app said it opened that folder (`launchApp`'s `storeReference`, `tests/helpers/launchedStore.ts`; a launch that also names a data, work or home folder, a shell or a shell startup file of its own is refused before anything starts, and the app's work folder is pinned inside the store, its login shell to the system's own sh and its shells' startup files to the launch's scratch home, whatever the runner's environment names), outside the person's home folder, reads that store's registry without opening it as the vault, and refuses an account folder outside the store and any link or second name on the way to the program's config and sign-in.
Its models check reads the Models board's placements only in such a store, and only once no program has the store open, the app the launcher ran on it included: it keeps that reading in its evidence first (`store-holders.json`) and refuses, naming each program, until the app has quit, and on Windows, whose reading names no program's open files, it always refuses.
It then reads a private copy of the record once the record and its log are the store's own files, and opens nothing unless they are the models the person allowed it to open.
A crewmate's commands run in a scratch home of the check's own, in the system's own zsh or bash, never a shell the runner names, and the program may run only the commands its check names, each once: the turn check names its one command, the stopped-turn and reopened-conversation checks none, and the session refuses every other command, a repeat and every other tool of the program's own that asks, while the app's own tools are allowed.
It reads what the program said it would load, each list of that report by each entry's label alone, and what the program was sent and answered, through the session's own observer (`observe`, which names a tool server's key only as present and each MCP server the program says it loaded on its own by its label alone), and refuses to start without a folder that can keep its evidence.
It keeps each shell command the session reported for the audit stream (`audit.json`), and the turn check asserts that its one command was reported once, by the program's own call, as successful with exit code 0; `src/core/usageReport/shellAudit.integration.test.ts` covers sending those reports to the organization's collector.
Each check makes its assertions inside that run, and it ends by one deadline inside the test's own limit: a session still opening then ends through its own session (`stopOpening`), as a disposed session ends a start of the program under way, every program still at work in its folder is ended, with no signal once the deadline has passed, however late a reading of the programs answers, and the evidence is kept whether the check passed or failed, with its result: passed only when every assertion passed and no program was left; `tests/helpers/cursorAgentLiveCheck.test.ts` runs each of those parts on the stand-in.

## Finding and starting the program

The app ships and downloads no program, and looks only for `grok`.
The installer also links `cursor-agent` and `agent` where nothing else holds those names, so either may still be Cursor's older command-line program, which speaks no Agent Client Protocol.
On macOS and Linux, `resolveGrokExecutable` looks in `$GROK_HOME/bin` (by default `~/.grok/bin`), `~/.local/bin` (where `install.sh` links it), `/opt/homebrew/bin` and `/usr/local/bin`, then the search path of the host's environment.
On Windows it looks in `%GROK_HOME%\bin` (by default `%USERPROFILE%\.grok\bin`, where `install.ps1` puts `grok.exe`), then the search path; it never checks the macOS and Linux folders there, and never runs a path inside the app's own archive on any system.
Every start passes `windowsHide: true`.
A crewmate's session starts the program in the task's working copy with the task's shell environment (`withTaskShell`), with the account's folder as its home ("The account's folder").
The program must name its version as 2.0.13 or later (`GROK_OLDEST_SERVED`), the version its handshake, tool server, permissions, cancel and resume were checked on, and must say it reaches MCP servers over HTTP.
A missing program, an older one, one with no `agent stdio` mode, one without MCP over HTTP and a signed-out one each refuse the session with plain words (`CURSOR_AGENT_WORDS`).

## The account's folder

Each account keeps the program's home inside its vault folder, `accounts/cursor-agent/<id>/home` (mode `0700`), and its sign-in lands there, in `home/.grok/auth.json` (`cursorAgentFolder.ts`).
Every run of the program for the account sets `GROK_HOME` to the program's folder in it and, on macOS and Linux, `HOME` to the account's folder, turns the program's updater off (`GROK_DISABLE_AUTOUPDATER=1`), and leaves out every variable named `GROK_`, `XAI_` or `CURSOR_`, since one could point the program at the person's own config, sign-in or key.
So the program reads none of the person's own rules, skills, hooks, plugins or MCP servers, which it otherwise gathers from its own folder and from Claude's and Cursor's beside it.
The home matters, not only `GROK_HOME`: with the person's home, 2.0.15 loads the rules, skills, hooks and MCP servers in their `.claude`, `.cursor` and `.agents` folders even when the account's config turns those folders off, and unpacks its runtime into their `~/.grok`.
The app writes the folder's `config.toml` at every start: no automatic updates, sign-in only through Cursor's page, no memory between conversations, the skills the program ships hidden (it caches them in its folder, `bundled/skills`, during a session, and the next session's check would otherwise refuse them), and nothing gathered from Claude's, Cursor's or Codex's folders.
It also holds `ask` rules for every command, edit, MCP tool and web fetch, and no remembered grants (`[ui] remember_tool_approvals = false`), so the program asks before each such call even where its own list of read-only commands or an `allow` rule in the working copy would let it run: an `ask` rule outranks every `allow` rule, wherever it is written (`ASKED_TOOLS`).

### A crewmate's commands

On macOS 2.0.15 gives every command it runs its own home, the account's folder, and takes no home from its config (`[env]` and `[shell_environment_policy]` set every other variable, never `HOME`).
So on macOS and Linux a crewmate's session writes the shell the program runs commands in, `home/.infinitary/shell/<zsh or bash>`, at every start (`ensureCursorAgentShell`), and names it as that run's `SHELL`; a sign-in or sign-out writes none and keeps the person's own `SHELL`.
It sets `HOME` to the home the session's environment names, the person's own, and `SHELL` to the person's shell, then starts that shell with the program's arguments, so a crewmate's commands read the person's own login files, git and ssh settings, as in the person's own terminal.
Its name is the shell it starts, since the program takes a `SHELL` by its name alone: the person's `SHELL` when it is zsh or bash and a program they may run, else zsh, then bash, from `PATH`, which is the program's own rule (`personCommandShell`).
It is written only in folders of the app's own inside the account's folder: anything but a folder where one of them goes, a link included, or a folder where the script goes, refuses the session and stays as it was, never followed or removed.
The script is written beside its name, then renamed over it, so a link or a second name there never carries the write outside, and a session starting at the same time always finds a whole script.
Where neither shell is found, the app writes no shell and commands keep the account's folder as their home.
On Windows the app writes no shell either, and the program runs with the person's own `HOME` and `USERPROFILE`, so its commands inherit the person's profile folder whatever the program does with its config's `[env]`; only `GROK_HOME` points it at the account's folder.
There the isolation check below alone keeps the person's own rules, skills, hooks and servers out: by 2.0.15's behavior on macOS, a profile with any Claude Code or Cursor rules, skills, hooks or MCP servers in its `.claude`, `.cursor` or `.agents` folder refuses every Cursor session, naming each one, until the person moves them.
The program, run with the person's profile, also unpacks its runtime into their own `%USERPROFILE%\.grok`, beside the install that put `grok.exe` there.

Before each conversation opens, the session asks the program what it would load in the working copy (`grok inspect --json`, `checkIsolation`).
It refuses to start, naming each one, when the answer lists an instruction file or skill outside the working copy, any agent but the program's own, or any hook, plugin, MCP server or language server.
It names each by its file, else its name, else its place in the report, such as `hooks[0]`, and never by anything else an entry holds, which can be a command, its environment or a key (`entryLabel`).
A file counts as inside only when its real path, links followed, lies inside the working copy's real path, so a link in the working copy to a file elsewhere, or a listed file that cannot be found, refuses the session too.
An answer that is late (30 seconds), unreadable or missing one of those lists refuses the session too, so a program that changed its answer is never read as loading nothing; at the deadline the check kills the program and stops reading its output, even while a process it started holds that output open.
The program loads the working copy's own skills itself, so while an administrator's `disableRepositorySkills` is on no Cursor crewmate starts; the refusal names the policy (`docs/managed-policy.md`).
The program's `initialize` answer names the MCP servers it loaded on its own, and any there also refuses the session, as does a report of them that is no list; the observer keeps such a report only as unreadable.

## The protocol

The Agent Client Protocol is JSON-RPC 2.0, one message per line on the program's stdin and stdout (`src/core/acp/acpConnection.ts`, shared with the Antigravity client).
A session opens with `session/new`, or reopens its recorded conversation with `session/resume`, and chooses its model with `session/set_config_option`.
Each of those exchanges, and `initialize`, waits two minutes at most; a program that stays silent is stopped and the session refused.
A session ended while it starts the program goes no further: an answer that comes in as the program is being closed starts no further exchange and opens no conversation, and a session its owner ends while hearing the models offered or served leaves no record and is not handed back.
A recorded conversation the program cannot reopen starts a new one, which the crew carries as a conversation that could not be reopened.
A turn is one `session/prompt`; the program streams `session/update` notifications for words, thinking and tool calls, and answers the prompt with its stop reason and its usage in `_meta.usage`.
The program counts the input it read from the cache and wrote to it inside its input count, so the session reports input as what is left after both (`grokUsageOf`).
A stop reason other than `end_turn` or `cancelled` ends the turn as the program's own limit, in words naming the reason.
Every permission question goes to the action gate, which answers it with the allow-once or reject-once option, never an always option, since a remembered grant would skip the gate and could leave rules in the program's settings or the working copy (`docs/action-gate.md`, "Cursor"); a check that bounds what a turn may run gives the session `permits`, and a call it refuses is answered with the reject-once option before the gate is asked.
A stop is `session/cancel`; a program that does not end the turn within ten seconds is stopped, and its exit ends the turn.
A stop that comes while the program is still reopening the conversation, before any prompt is sent, ends the turn at once, and the reopening carries on for the next turn.
A program that exits mid-turn ends that turn as failed, and the next prompt starts the program again and reopens the same conversation.
When the program cannot reopen it there, that prompt fails before any of its words are sent, and never starts a new conversation on its own: only the crew's restart of the task opens a new one, which starts from the task's brief with the earlier conversation's record still available.

## Tools

The program runs its own coding tools: files, edits, its shell and its file search.
Its own web search follows no row of the Web search list (`docs/web-search.md`), so a session the app opens with its provider's search taken away, as it opens every Cursor crewmate, starts the program with `--disable-web-search`, which also turns off its own web fetch; the crewmate then searches with the app's `web_search` while a row is on.
The app's tools reach it as an MCP server on this computer's loopback (`src/core/acp/acpToolServer.ts`), named `infinitary`, with the same names, descriptions and schemas Pi and Claude serve.
Each session's server has its own 256-bit key, handed to the program only inside `session/new` or `session/resume`, never on a command line.
The program names a call of an MCP tool `infinitary__<tool>` inside a `use_tool` call of its own, and may keep the app's tools behind its own tool search, so the crewmate's instructions name the tools that way and say to search for one its list does not show (`crewmateBackendNote`, `src/core/pi/piResources.ts`).
The session reads such a call as the app's tool with its own input (`grokToolView`) and its answer from the program's output (`grokResultText`), so the record and the task's timeline name the app's tool.
Each shell command the program runs for the agent reaches the audit stream (`docs/audit-stream.md`): the session reads its `execute` call from the first update naming that kind, which Grok Build sends before it asks leave to run the command: its `rawInput.command` and `description`, and the exit code its finished call carries in `rawOutput.exit_code`.

## Instructions

The protocol has no field for a system prompt, so a crewmate's instructions arrive at the head of its conversation's first prompt, and again at the head of the next prompt after they change.
A new session that reopens a recorded conversation, as after an app restart, serves them again.
They carry the working copy's own instruction file and project skills, and with the personal opt-in on, the person's own instructions and skills, read as Pi and Claude read them (`src/core/acp/acpPrompt.ts`); the program itself reads none of the person's ("The account's folder").
Runbook skills are written beside the record and listed in the instructions with where each one's `SKILL.md` is.

## The record

The app keeps its own record of each conversation in the Pi session dialect (`src/core/acp/acpRecord.ts`), so every reader of a rolling session reads it through `src/core/storage/sessionReader.ts`.
It never reads the program's own conversation store.
The task keeps the conversation's id as its resume token, `cursor-agent:<id>`, so no other backend's id reopens as a Cursor conversation and a Cursor token reopens on no other backend (`crewmateResume`).
The record file is named by the id without its prefix (`recordNameOf`, `src/core/session/session.ts`).

## What it can deliver

`CURSOR_AGENT_CREW_PROFILE` says what a crewmate's session honestly delivers.
A steer waits for the next turn (`followup-queue`) and goes back to its owner unread (`takeUndeliveredSteers`).
A stop ends the whole turn.
Background work runs inside the program, out of the host's sight.
The only typed failure is a lost sign-in; every other failure is prose.

## Signing in

Cursor serves crewmates in the catalog (`cursor-agent`, `src/shared/providers.ts`), backed by `CursorAgentAuthBackend` (`cursorAgentAuth.ts`), and the account's binding is its folder (`cursor-agent-folder`).
Its chip is off, with "install Grok Build first", on a computer without the program.
Pressing it shows Cursor's terms before anything starts, in the catalog entry's own words (`signInWarning`, `CURSOR_AGENT_SIGN_IN_WORDS`): four sentences (what runs where, who holds the sign-in, the policy's sentence quoted, and what a breach can cost), links to the policy and the terms, and "Sign in with Cursor" beside "Not now".
Only "Sign in with Cursor" starts the program's own sign-in, `grok login`, run in the account's folder with its config written first.
The program prints Cursor's sign-in page; the app opens it in the person's browser and shows it in the sign-in's aside, and on macOS and Linux sets `BROWSER` to a command that opens nothing, so the program opens no second page.
The sign-in waits five minutes at most; stopping it stops the program, which is killed if it has not ended two seconds later, and a sign-in stopped or out of time fails whatever the program's exit says.
A sign-in page the program prints once it is being stopped opens nothing.
After `grok login` exits 0, the host checks that `home/.grok/auth.json` exists, never reading it, and refuses the sign-in otherwise.
Each session start checks the same file before starting the program, and a session that meets the protocol's sign-in error, while its conversation opens or during a turn, records the typed `signed_out` cut-off, which withholds the account until its row's Sign in runs again (`docs/quota.md`, "Typed cut-offs").
A turn already stopped or ended when that error comes still records the cut-off for the account, through the factory's `onCutOff`, without failing the stopped turn.
One sign-in runs at a time (`MachineLogins`, `src/core/pi/machineLogins.ts`).
Removing an account runs `grok logout` in its folder when a sign-in is there (best-effort, ten seconds at most, then stopped the same way), then deletes the folder.

## On a computer that runs work

A paired computer that runs work offers Cursor under its own Add account controls when both computers list `cursor-agent-on-computers` (`src/shared/contract-changes/cursor-agent-on-computers.md`) and that computer has Grok Build installed.
It uses its own installed program and its own Cursor sign-in, in an account folder in its own vault, never the home's.
After the terms, pressing Sign in with Cursor runs `grok login` there; the program prints Cursor's page, which opens at the home, and the program learns the sign-in from Cursor itself, so nothing is pasted back.
A crewmate placed there binds that computer's own active Cursor account, the one the home named, else that computer's pin (`bindHere`, `src/core/helper/conversations.ts`), opens through the same session as on the home, and resumes on the same computer; a signed-out or left-out active account takes no new work until its row's Sign in runs again or its Use on takes the project, and nothing moves the work to another account.
The home never places a Cursor crewmate on, nor lists a Cursor row from, a computer without the change, and a computer that runs work neither opens, resumes nor saves a Cursor session for a home without it, nor sends it a held turn (`homeLacks`, `src/core/helper/sessionHost.ts`).

## The model list

A Cursor account serves a short shipped list (`CURSOR_AGENT_MODELS`, `cursorAgentModels.ts`) until a session has named the models the program offers that sign-in.
The shipped list names a few of each family the plan carries, by the program's own ids, and the four Gemini 4 models, GPT-6.1 Terra, GPT-6.3 Astra, GPT-6 Luna and Claude Fable 5.2; the live `shipped` check opens each of them with no prompt.
Each session hands over the models the program offered when its conversation opened, and `CursorAgentOffers` keeps them as the account's list, read by the served-models catalog (`docs/model-lists.md`); a changed list re-reads the account's served list.
The program's own per-turn choice (`default`, shown as Auto) names no model a person could place, so it is never served.
A model the program does not offer that sign-in is refused before any prompt, and so is one the program does not confirm after the switch.
`CursorAgentOffers` holds the list only while the app runs, and nothing asks the program for its list with no conversation.
So a Cursor account offers no Check for new models, in Settings or in the command search (`checksModelsFree`), since that check could only repeat the list a session last handed over.
A Cursor plan serves many makers' families, so every family is tracked for it (`TRACKED_FAMILIES`, `src/shared/modelSlots.ts`).

## Not served

The app reads no allowance for a Cursor plan, so the row draws no meter, though the program reports the share of the plan used (`grok usage --json`).
New sign-ins put no Cursor model in the crewmate levels; a person places them.
A crewmate's thinking level is the program's own.
