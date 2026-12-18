`inf:integrations:rules` sets every action of one MCP server to Always allow, Asks you, or Always allow for reads and Asks you for the rest.
Actions switched Off stay Off, and an Always allow of an editable local server needs the same `runsRevision` as `inf:integrations:rule`.
An MCP row of the integrations view carries the optional `actionsRevision`, a digest of its on actions as the view lists them.
The request's arguments are id, rule, expected and seen; the fourth, `seen`, is that digest, and an Always allow or reads that omits it or differs from the server's current actions is refused with nothing saved.
The `actionsRevision` digest also binds the connection and its sign-in, so a replaced connection or a fresh sign-in refuses an old request.
A paired view can send null for an absent revision to a home that lists this change.
An older home lacks the request, so a view draws no Every action line then.
