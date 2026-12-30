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
- The conversation's record is the app's own, in the Pi session dialect (`dshRecord.ts`), written from DSH's `session.event` stream; DSH's own session store is never read.
  Observe and the task's transcript read it as any Pi record.
- DSH owns its context and compaction; the app reads its `compaction/*` events as a `compact_context` tool row.
- The first mate and crewmates resume by the DSH session id (`dsh:<id>`);
  a changed served text or thinking level reattaches the next prompt to a fresh runtime with a new patch and resumes the same DSH session.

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
