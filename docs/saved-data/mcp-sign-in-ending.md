# An MCP server's sign-in that is ending

A sign-in that Remove or Sign in again is ending stays in `integrations/mcp-sign-ins.json`,
under an id no server has,
until the server was asked to revoke it and its keys left Secrets (`endSignIn` in `mcpSignIns.ts`;
`docs/integrations.md`,
"MCP servers that sign in").
The file keeps the shape it had, so it needs no migration.
An app that closed before then forgets that record's keys at its next start,
except one another sign-in still names.
An older build does the same without that exception:
where the new sign-in shares the secret of an app of the person's own,
it forgets that secret too,
and the server then asks for a sign-in with the app again.
