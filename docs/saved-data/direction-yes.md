# A direction as the yes for an action

Two files in `integrations/` serve a direction named as an action's yes (`docs/integrations.md`, "A direction as the yes").
`mcp-keeps.json` names the MCP tools whose server marks them as deleting nothing, beside `mcp-destructive.json`.
While it is missing or cannot be read no direction lets such a tool run, until the server lists its tools again.
`direction-emails.json`, 0600, holds how many emails each direction sent today: the day's start and a count by direction id.
A file that cannot be read lets no such email go, so a lost count never sends more than the limit.
An older build ignores both files and asks for every such action, as it did before.
