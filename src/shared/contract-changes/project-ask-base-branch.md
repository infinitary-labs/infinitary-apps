`inf:repos:configure` takes an optional `askBaseBranch`, and a project's view reads `askBaseBranch: true` while it is set: each new change in that project waits for a base branch choice before it starts.
An older side never sends the field and never reads it, and its projects start work as before.
