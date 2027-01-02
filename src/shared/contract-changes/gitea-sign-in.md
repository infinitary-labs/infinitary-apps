# Gitea sign-in

The home integrations view admits the integration kind `gitea`, with the same row shape as the other servers on the person's own host.
A forges view lists a server of kind `gitea` in its `servers`, and a sign-in by key may name that kind; both are strings, so no shape changes there.
A computer without the change lists no `gitea` server, so the home offers it no Gitea sign-in and never sends it `inf:sign-ins:forge-key` for one.
A repository's `forge_kind` may read `gitea`; a build without the change refuses a profile this one opened (`docs/saved-data/gitea-projects.md`).
A project's `host.kind` and an integration's `kind` may read `gitea`, both closed lists an older view reads strictly.
The connection answers and pushes a view that did not list `gitea-sign-in` a Gitea project as a plain `git` host and leaves out the Gitea integration rows, so its other projects and integrations still read (`giteaCompatibility.ts`).
Its Settings sign-in lists carry the same closed capability: the connection leaves the Gitea sign-in rows, hosts and add chip out of `inf:forges:list`, `inf:forges:cancel`, `inf:forges:sign-out`, `inf:forges:commit-identity`, `inf:forges` and `inf:devices:sign-ins` (and each computer's forge list inside it) for such a view, so it is offered no key form it cannot finish.
A host card that asks the person to sign in to a Gitea server carries its button under the action id `sign-in-gitea` (or `sign-in-gitea-waiting` when raised by a waiting task) and a line, hidden, saying to sign in from a window running the latest Infinitary; the connection sends the host's own sign-in card (author `host`, id `card-forge-<host>`) to a view without the change with no button and the line shown, so the card never opens another provider's form, and leaves every other card, an agent's with the same button id included, whole (`taskAllow.ts`).
