# A self-hosted System One decision server

The decision model setting may hold a new answerer, `{ kind: "self-hosted", endpoint, model, abstainBelow }`, naming a server the person runs themselves that speaks the same System One protocol as Jev; its key is optional and lives in the decision key store.
The Decisions view may carry `selfHosted`, the server's row state while it is the named answerer.
The decision key channels accept the self-hosted server's id beside a pinned row's.
A home sends the new answerer and the `selfHosted` row only to a view that lists this change.
To a view from before, it sends the view as that view read it: a self-hosted pick as auto, and no `selfHosted` row.
A view from before that writes the setting back writes auto for that pick.