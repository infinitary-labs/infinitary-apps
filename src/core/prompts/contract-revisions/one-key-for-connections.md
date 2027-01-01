# One key for a connection and the crew

A key a person typed for a connection was hidden from every crewmate, so a crewmate told them it could not use it and they kept a second one.
It is now an ordinary secret (`docs/secrets.md`, "One key for a connection and your crewmates"), and each secret a connection uses names it in `usedBy`.

The one served home is the description of `infinitary-secrets-axi list` (`src/core/axi/secretsCommands.ts`), read only when asked for, so no fixed context grows.

## Served sentence ledger

- Added: usedBy names the connections that use a secret too: ask to use that one for the same key, never the captain for another.

No served sentence is removed or altered.
