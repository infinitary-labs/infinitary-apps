# A lost sign-in or a refusal says what the provider said

A typed cut-off (`cutOff` on a `turn_failed` event and on an account's view) of class `signed_out` or `refused` gains the optional `evidence`: the typed error the client named, the HTTP status, the provider's request id, the client's version, the session id, whether the client resumed that session, and when the turn began (`turnStartedAt`, epoch ms).
Each part is optional, and a spent allowance (`no_headroom`) never carries it.
A side without this change drops the field and reads the cut-off as before, naming no reason and unable to tell a refusal from before a sign-in from one after it.
