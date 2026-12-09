# Adding an MCP server names plain http on a private network

Upstream issue #292, from the approved plan to let MCP servers on a private network connect over plain http.
The `integration-add-mcp` action's description now tells the first mate that `runs` may be a program and its arguments, the server's https address, or plain http for a server on this computer or a private network.
Its home is that one action description; no other rule changes, and a server reached over plain http beyond this computer still never signs in.
The description grows by about a dozen tokens; `tests/firstmate-fixed-context.test.ts` and `tests/crewmate-fixed-context.test.ts` pass unchanged.

## Served sentences

`node scripts/served-sentences.ts` could not unpack its base on a Windows computer (GNU tar reads the drive letter as a remote host), so this list is the change read by hand from `src/shared/integrationActions.ts`.

- Altered, kept with its meaning widened: "Add an MCP server when asked: name is the captain's word for it, runs is what it runs as they gave it - a program and its arguments (npx -y @scope/server), or its https address."
  Now: "... - a program and its arguments (npx -y @scope/server), its https address, or plain http for a server on this computer or a private network."
