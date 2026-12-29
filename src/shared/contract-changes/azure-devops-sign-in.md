Adds the integration kind `azure-repos`, with its row in the integrations view and its chip in `addable`, and the project host kind `azure`.
A view without this change is never sent either: the home leaves the `azure-repos` row and chip out of the integrations answers and pushes, and answers a project whose host kind is `azure` as a plain `git` host of the same name, which delivers the same way.
Such a view shows no Azure DevOps sign-in row and no Azure DevOps chip until it updates.
The forges view names a server's kind as a string, so it needs no filter.
A computer that runs work without the change lists no `azure` server, so the home never sends it an Azure DevOps sign-in; its git keeps the person's own sign-in for those addresses as before.
