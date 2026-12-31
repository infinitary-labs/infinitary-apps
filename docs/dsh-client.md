# DeepSeek Harness as a model provider

DeepSeek Harness (DSH) is a model provider and a session backend:
a crewmate,
the first mate and the one-shot questions can run on the DSH runtime the person installed (`dsh`),
on the providers its own profile serves.

## What the app reads

- The provider row `dsh` ("DeepSeek Harness") in `src/shared/providers.ts`;
  its models come from the DSH profile's `llm-pi-ai` config,
  read with `dsh --profile sdk --dump-config` (`src/core/pi/dshCatalog.ts`).
  Each model's id is `<dsh provider>/<dsh model>`.
- The DSH runtime's own sign-in and providers: the app never reads or copies them.
  `$DSH_HOME` is the runtime's home; `DSH_SDK_PROFILE` picks the SDK profile (default `sdk`), never `DSH_PROFILE` (the person's app profile, such as `web`).
  `DSH_PATCH` adds a `--patch` layer, as the runtime's own CLI does.
- No account is bound: a DSH session is not an account in the vault, so the account selectors show none and quota reads nothing for it.

## How a session runs

`src/core/dsh/` is the session backend, registered in `homeSessionFactories.ts` as the `dsh` factory.

- `dshSession.ts` opens a `dsh --profile sdk` child with a generated `--patch` file (`dshPatch.ts`):
  the role's own prompt is the `system-prompt` persona prefix (DSH's harness identity and runtime context are off;
  `{{` is defused because DSH interpolates `{{variable}}`),
  and the app's tools are served over loopback MCP (`dshToolServer.ts`) as `mcp__infinitary__<name>`.
  DSH's own host-plane tools are disabled in the same patch, so every tool call passes through the app's action gate, the person's hooks and the edit notifications (`dshGatedTools.ts`).
- A coding session's set is Pi's own tools (`read`,
  `edit`,
  `write`,
  `grep`,
  `find`,
  `ls`,
  and the host's event-driven `bash` through the job manager) wrapped as plain tools (`src/core/pi/dshCodingTools.ts`),
  so the action gate,
  hooks and shell audit rows apply as they do on Pi.
- The conversation's record is the app's own,
  in the Pi session dialect (`dshRecord.ts`),
  written from DSH's `session.event` stream;
  the DSH session store is read only to list the sessions open on this computer (below),
  never for a record.
  Observe and the task's transcript read it as any Pi record.
- DSH owns its context and compaction; the app reads its `compaction/*` events as a `compact_context` tool row.
- The first mate and crewmates resume by the DSH session id (`dsh:<id>`);
  a changed served text or thinking level reattaches the next prompt to a fresh runtime with a new patch and resumes the same DSH session.

## The sessions open on this computer

- `src/core/dsh/dshSessions.ts` lists the DSH sessions a DSH process has open right now, read from `$DSH_HOME/sessions/<cwd>/<session id>/`:
  a session is open while its `session.lock` is held (a non-blocking `flock` probe through libc);
  its title,
  working folder and running turn come from its `session.v4.jsonl.zstd` log,
  read frame by frame (its first frames and its last ones,
  then only what was appended).
  Subagent sessions fold into their parent and are not listed.
- The read is `inf:dsh:sessions` (`crew.dshSessions`, polled every 5 s, `src/shared/reads.ts`).
  The first mate reads the same list through `app_state`'s `crew.dshSessions` read (`APP_READS`,
  `src/core/pi/appReads.ts`), so it can answer which DSH sessions are open.
  The home orbit seats each open session as a crewmate of its own (`dsh:<session id>`):
  working while its turn runs,
  idle otherwise,
  named by its title;
  one no longer open leaves the ring (`applyDshSessions`,
  `crewSignal.ts`).
  The seat is not a task's: clicking it opens no record and the board's reconcile leaves it alone.
- The first mate's `start_dsh_session` tool (`src/core/orchestrator/dshSessionTools.ts`,
  the `infinitary-dsh-axi start` command) starts a new DSH session with a prompt in a project's folder (`dshSessionStart.ts`):
  a `dsh --profile sdk` runtime with no patch, so it runs on DSH's own harness and tools on the profile's default model (`agent-default-model`, or the model named), not as an Infinitary crewmate.
  The session is a normal DSH session in the store: it shows in DeepSeek Harness's session list and on the orbit while its turn runs; its runtime closes when the turn ends.

## Limits

- The DSH runtime runs on the home computer only:
  a DSH crewmate cannot be placed on another computer (`taskPlacement.ts`) and refuses a container task (`containedOpen.ts`,
  `providerEntersContainers`).
- The DSH SDK has no cancel RPC: stopping a turn stops the runtime process, and the next prompt resumes the session.
- The SDK has no mid-turn steer RPC: a steer is sent as a DSH follow-up and read as the next turn of the same prompt.
- Approvals: DSH's `approval/request` is answered by the spec's approval mode (full allows once; otherwise rejected); the app's own gate is the one that decides for bridged tools.
  DSH's `user-question/ask` is answered cancelled.
- A thinking level the model refuses falls back to DSH's own default for that model.
- A provider's models and sign-in are whatever the person's DSH profile serves; the app reads them but never configures DSH's sign-in.

## Testing

- `src/core/dsh/dshSession.test.ts` runs a scripted stand-in DSH runtime over stdio and a real loopback MCP server;
  `dshSession.live.test.ts` (opt-in,
  `INFINITARY_DSH_LIVE=1`) runs a real `dsh` runtime and model turn.
