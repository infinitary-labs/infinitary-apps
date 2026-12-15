# Account Daybreak Blue

Adds `inf:accounts:daybreak` and `inf:sign-ins:daybreak` to save a computer's own account choice through the existing account-settings route.
Adds optional `daybreak` account metadata with route availability, the saved choice and the last request's own selection and confirmation.
Adds the optional `daybreak` computer capability; without it, a controlling view cannot change that computer's choice and names the required update.
A missing account setting is off, not a request for Standard.
An enabled policy remains on its owning account and computer; it never travels as a different account's preference.
Adds optional `daybreakFailure` request facts on `turn_failed` events, separate from allowance and context failures.
Failed connection results may carry optional `errorDetails`; Daybreak refusals use validated request facts there instead of classifying their message text.
Older readers ignore those details, so Daybreak execution requires a compatible peer rather than treating an older reader as enforcement.
Worker roster entries and live session state may carry a `daybreakHold`; a roster entry can retain it without a live session or retained failure event.
Decision answers may also retain `daybreakFailure` and failed-call `partialText`; they remain failed abstentions, never successful choices or fallback authorization.
A first-mate Daybreak failure uses the existing Retry label with a request-specific action ID and the same request ID in the `retry-firstmate` host operation's optional argument.
The host rejects missing or stale identities while that hold exists and waits for the old session to close before release; ordinary Retry without a Daybreak hold remains unchanged.
A task's request-specific Retry uses `continue-task` with its task ID in `arg` and an optional `daybreakRequestId` on the host effect; an ordinary continuation cannot release the hold.
The task hold remains in place through teardown and attachment, and failed recovery restores the same request-bound control.

Remote session opens may carry `daybreakRetry` with the failed request and session IDs; the worker accepts only its retained hold or unconsumed recovery marker on the same account and model.
Live state may carry `daybreakRecovered`, the saved hold whose explicit recovery completed, so a home can distinguish confirmed attachment from an older worker's ordinary open answer.
Neither field releases the home's inbox lane: its recovery owner still rechecks the matching hold after attachment.
A recovery marker survives a lost open answer and restart, and is consumed when a new prompt begins.
