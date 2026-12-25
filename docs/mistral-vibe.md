# The Mistral Vibe client

Infinitary runs crewmates, never the first mate, on a person's Mistral Vibe plan through the installed `vibe-acp` program (`mistral-vibe` in `src/shared/providers.ts`).
Mistral Vibe is a Pi subscription whose account backend lives under `src/core/vibe/`: sessions stay Pi sessions, with Pi's action gate, hooks and shell, and the Mistral Vibe provider is the model (`pi-vibe-acp 0.10.0`, MIT; see `NOTICE`).

## Crewmates only

Mistral Vibe's catalog roles are `["crewmate"]`, its account mode is `spread`, and it offers no starter slots.
Its chip sits under crew only and routing never offers its models to the first mate.
A first mate cannot be placed on a Vibe model.

## Account and browser sign-in

Each Vibe account keeps its own `VIBE_HOME` at `accounts/mistral-vibe/<id>/vibe` (mode `0700`) inside the account's vault folder.
`vibe-acp` owns that home; Infinitary never reads, copies or parses its credential files, and never touches the person's `~/.vibe` or their Vibe CLI sign-in.
There is no API-key path.

`vibe-acp` is looked up through `VIBE_ACP_BIN` or on the search path (including `~/.local/bin`).
Without it, the **Mistral Vibe** chip stays greyed out and says the program is missing on that computer, and the **Install Mistral Vibe CLI** link beside it opens Mistral's install instructions at `https://docs.mistral.ai/vibe/code/cli`.
The install commands are `curl -LsSf https://mistral.ai/vibe/install.sh | bash` or `uv tool install --python 3.14 mistral-vibe`.

Sign-in advertises `_meta["browser-auth-delegated"]` and calls `authenticate`, opening the returned URL through `AuthInteractionBridge`; a program that does not advertise delegated auth falls back to `browser-auth`.
The sign-in step shows “Finish signing in with Mistral Vibe in your browser.” with the URL.
A cancelled sign-in aborts the child, and a login times out after five minutes.
Logout asks `vibe-acp` to log out, then removes the account's folder.
Health reads `_auth/status`, and plan and monthly budget come from `_account/read` with no model prompt; `_identity/read` only fingerprints scope and never labels a row.
A signed-out answer records a typed `signed_out` cut-off on the account through the vault and forgets its pushed allowance, as Antigravity does.

## Models and thinking levels

No Vibe model ids and no starter slots are hardcoded.
Models and the thinking levels each offers are discovered by opening a prompt-free ACP session and switching its model config option.
The catalog is cached for 60 seconds and refreshed on sign-in, catalog passes and Check for new models.
Each model's offered levels become Pi's `thinkingLevelMap` and the Models board's reasoning capabilities; a request never sends a level the model does not offer.
`mistral-vibe: "every"` in `src/shared/modelSlots.ts` means each model family's newest served model gets a row on the **Models** board, under **Not in use** until a person places it.
Nothing routes to a Vibe model until it is placed in a level.

## Allowance

Vibe is a quota provider entry `vibe` (label **Mistral Vibe**, `sensed: false`, read by the app rather than the HTTP sensor).
`_account/read`'s plan title shows on the account row, and its monthly budget becomes one pushed window with id `monthly`, labeled **Vibe plan**:

- `percentRemaining = 100 - usagePercentage`, clamped to 0–100; `resetsAt` comes from `resetAt`.
- The window is `rejected` at 100% used or more, and `allowed` below that.
- The reading is recorded through `AccountVault.noteReading`, so an exhausted account is held until its reset.
- `paygEnabled` never answers for spend; exhaustion holds regardless of it.
- A signed-in answer that reports no budget, or an unsupported read, shows no budget rather than zero.

The reading is taken on sign-in, on opening Settings → Intelligence, on **Recheck allowance**, every five minutes while the home runs, and when a session attests the account.
The tested allowance claim rests on the written Mistral support answer recorded with `pi-vibe-acp` that ACP sessions through `vibe-acp` stay on the Vibe allowance; it is not a published Mistral rule.

## Execution path

Each crewmate session is a normal Pi session using the Vibe provider through `src/core/pi/session.ts`.
The adapted ACP client keeps a warm `vibe-acp` session pool and a loopback MCP bridge: `vibe-acp` uses the bridge-only profile with `enabled_tools = ["pi_*", "mcp_pi.*"]`, and Vibe's native file and shell tools are disabled.
The bridge listens on `127.0.0.1` with a 256-bit per-session key, rejects wrong Origin, Host or key, lists only that session's active Pi tools and checks every call.
Permission requests for bridge tools are answered automatically; every other Vibe permission request is declined.
Every action consequently runs through Pi's `beforeToolCall` gate, hooks and host shell, keeping 64,000-character result truncation with a disclosure.
Vibe's own compaction is intercepted so Pi compacts and retries, and the Pi-to-Vibe session mapping is persisted in the account folder.

Limits to know:

- Vibe supports native steer only through the followup queue (`MISTRAL_VIBE_CONTROL_PROFILE` reports `followup-queue`); it cannot serve the first mate seat.
- Attached images reach Vibe as text placeholders (`[image attached]` / `[image output]`), matching the text-only ACP input.
- Vibe ignores Pi's sampling and `maxTokens` options; Pi's turn bounds, output clamping and compaction still apply.
- A warm `vibe-acp` worker holds about 160–280 MB and closes after 15 minutes idle.
- Sessions on one account share that account's Vibe home; two parallel sessions are covered by the opt-in live check.
- The delegation `vibe` tool and `/vibe` commands are not ported.

## Disclosures and records

The transport records every degradation it cannot honor verbatim as a custom Pi session entry `vibe-acp-disclosure` outside LLM context, and shows per-session screen notices once per session per cause; `PI_VIBE_ACP_STRICT=1` turns any disclosure into an immediate refusal.
The disclosures cover unsupported control overrides, clamped thinking levels, stripped prompt sections, flattened images, omitted thinking blocks, prompt quoting, resume fallback, intercepted compaction and truncated bridge results.

## Tests and the opt-in live check

Unit and integration tests use the fake ACP agent at `src/core/vibe/fixtures/fakeAgent.mjs` with no real sign-in or network: `vibeAccount.test.ts`, `vibeDiscovery.test.ts`, `vibeSession.test.ts` and `src/core/quota/vibeQuota.test.ts` cover sign-in, health, model discovery, bridge-only sessions and allowance windows.
A live check against an installed `vibe-acp 3.2.9` is opt-in, never runs in CI, uses the person's own sign-in and allowance, and asks before spending a turn, including two parallel sessions on one account.
Run it from `src/core/vibe/vibe.live.test.ts` with `INFINITARY_VIBE_LIVE=1` and `INFINITARY_VIBE_LIVE_ACCOUNT_DIR` naming the signed-in account folder; `INFINITARY_VIBE_LIVE_SIGN_IN=1` signs in to that folder and writes the browser URL to `INFINITARY_VIBE_LIVE_URL_FILE`.
