# Daybreak Blue

Daybreak Blue is an optional account policy for supported OpenAI Responses requests, carried by the existing Pi runtime.
It is off by default, and off leaves the provider's normal selection untouched rather than requesting Standard.
The policy is not an entitlement: OpenAI must approve the account, or the direct API connection's organization or project, separately.
A model name, advertised program or successful request on another account does not establish that approval.

## Account choice and ownership

The account's menu in Settings → Intelligence exposes Daybreak Blue and the account row exposes Daybreak Blue details.
`AccountVault.setDaybreakBlue` owns the saved choice, through the existing account-settings routes; a view controlling another computer uses that computer's sign-in route.
The choice belongs to one account on one computer, not to a project, model slot, task or all accounts of a provider.
The account's own runtime carries the policy without changing Pi's shared provider registry or a shared model object.
`AccountDaybreak` owns transient generations, pending-setting identities, wrapped runtimes and request readings; its callbacks leave account metadata writes with `AccountVault`.
Its final identity check and the vault's commit have no asynchronous gap, and turning off still invalidates an enable waiting for credentials.
Changing a login clears its choice and latest request, advances its generation and invalidates requests prepared under the previous login.
Removing and reconnecting an account does not transfer its choice to the replacement.

`supportsDaybreak` in `src/shared/daybreak.ts` accepts Codex's `openai-codex-responses` route and direct OpenAI `openai-responses` connections at `https://api.openai.com/v1`.
It does not infer support from a model id or inject the field into other providers, compatible gateways, Chat Completions or Anthropic Messages.
A retained enabled choice remains removable if a custom connection's route stops supporting it.

The first enable protects the account registry before saving the policy.
`AccountVault` remains the single writer: `accountRegistry.ts` moves the metadata record from `registry.json` to `policy-registry.json`, without moving credentials or changing account identities.
The registry's immutable choice proposal leaves live rows unchanged until the vault saves it successfully.
Conflicting legacy and protected registries are refused rather than merged or silently selected.
The saved-data and worker-pairing boundaries prevent an older reader from treating an enabled policy as absent; see `docs/saved-data-compatibility.md` and `docs/helper.md`, "Accounts with Daybreak policy".

## Each request owns its facts

`daybreakRuntime.ts` snapshots the account id, enabled choice and login generation before asynchronous request preparation.
A later toggle affects later requests, not an already prepared one.
A speed-only fallback retains that snapshot, but each adapter attempt has its own request identity and confirmation.
The wrapper supports both streaming and complete calls through the same request path.

`DaybreakRequest` owns these separate facts:

- **Requested** is the saved choice captured for this request.
- **Sent** means the adapter's payload callback attached `access_programs.cyber = "daybreak_blue"`; it does not prove the server received or accepted it.
- **Provider reported** comes from this response's completed event, not a model list, another response or an earlier request.
- **Confirmed** requires a sent override and a matching completed response reporting `daybreak_blue`.

When the response stream supplies a created-response id, completion must match it.
A missing completion report, another program, a refusal, an unsupported route, an invalid payload or a changed login cannot become confirmation.
Only bounded program identifiers enter diagnostics; provider prose is not used as an entitlement or failure classifier.
An interrupted request remains failed even if an earlier event mentioned Blue.
Partial text can remain inspectable, but it does not become a successful answer.

The latest request is an account-local diagnostic reading, not durable proof of access.
A completion from an older login cannot replace the new login's status.
Account rows and `DaybreakDetails` show the saved choice separately from the latest request's requested, sent and reported facts.

## Supporting calls and stopped operations

The account runtime applies to first-mate and crew turns, continuations, compaction, branch summaries and decision-model calls on that account.
Same-account Codex or supported direct Responses hosted search uses the same policy; unrelated search providers do not receive the field.
Request observers retain typed diagnostics, and tool-result adapters preserve a supporting call's typed failure even when its caller uses another backend.

`DaybreakSession` keeps the first failed request for one operation, not a global account failure.
It blocks that operation's remaining calls and tool continuations; it does not stop sibling sessions on the account.
The runtime disables automatic provider retries for an enabled request, and the session disables automatic retry and compaction after a Daybreak failure.
Decision adaptation retains a failed abstention and any partial text, without trying a weaker model or another account as a Daybreak recovery.
The saved preference stays enabled until the person changes it.

First-mate and crew failures retain request-bound holds through restart and remote reconciliation.
The person reviews the account setting and uses the offered Retry control; changing the setting alone does not release a hold.
Recovery checks the original request identity, waits for the old session to close and attaches the replacement before releasing held work.
A stale action, ordinary continuation or failed teardown cannot release the hold.
`docs/inbox.md`, "Daybreak recovery holds", owns that recovery sequence.

## Discovery is not confirmation

Codex model-list readings retain the account, model, read time and advertised programs separately from the selectable model catalog.
Absent fields, empty lists, recognized offers, unrecognized values and failed reads remain distinguishable.
A failed refresh preserves an earlier reading as stale and records the failure time rather than renewing its provenance.
No reading enables the preference or authorizes a probe request.
Direct API access and Codex subscription access remain separate even when their model names match.

## Other computers and phones

The `daybreak-blue` contract and optional `daybreak` computer capability gate changes and execution across computer links.
An older computer is named as needing an update instead of receiving a setting it cannot enforce.
Worker roster and session-state readings retain typed holds even if no live session or queued failure event remains.
Connection errors carry validated request details rather than relying on error-message text.

The phone contract keeps the optional account readings, typed failures and request-specific recovery effects compatible with the desktop.
The read-only phone Intelligence page shows Daybreak Blue details for each eligible account on its owning computer.
Its disclosure keeps the saved choice separate from the latest request's requested, sent, reported and outcome facts, using the desktop's translated words.
An older account owner with no policy reading does not appear as an account that chose off.
This change does not add a separate native phone account-toggle screen.
The shared contract revision is `src/shared/contract-changes/daybreak-blue.md`.

## Verification owners

`tests/daybreakRequest.test.ts` owns request-state and response-identity rules; `tests/daybreakRuntime.test.ts` owns the account-local runtime and request snapshots.
Discovery, persistence, refusal, decisions, first-mate and crew behavior have their corresponding `tests/daybreak*.test.ts` files.
The placed-session and helper Daybreak tests cover worker admission, typed error transport and reconciliation.
The browser details test and `daybreakSetting.test.ts` cover the displayed facts and the account menu's availability.
These checks use disposable accounts and provider readings; passing them is not proof of entitlement on a real subscription or API organization.

## Recovery on a work computer

The task's failure card offers the same request-specific Retry for local and remote work.
A remote Retry requires a worker that advertises the Daybreak contract and names the failed request and conversation explicitly.
The worker confirms failed-producer closure before replacement, keeps its hold on failed closure or attachment, and durably records successful attachment before the home releases retained input.
The saved recovery marker permits reattachment after a lost answer or restart, not an automatic provider request or account change.
A stale card, changed computer, mismatched request or session, or different account/model releases nothing.
