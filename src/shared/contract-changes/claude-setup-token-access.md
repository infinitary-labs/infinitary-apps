# A Claude account can be signed in by a setup token

An account's `access` (the source of a Claude account's access when it is not a subscription sign-in) gains the value `setup-token`: a long-lived token a run was given through its settings file, which the client signs in with in place of an interactive sign-in.
The account's `gateway` (who set the address requests go to) keeps its two values, `organization` and `claude-settings`.
A side without this change fails to read an account view whose `access` is `setup-token`, so a computer that runs with a setup token and a window that does not know the value must update together.
