Adds optional `workingBranch` and `askBaseBranch` fields to `RepoView` and `RepoPolicyPatch` (`inf:repos:configure`), and an optional `baseBranch` field to `inf:working-copy:prepare`.
A home without the change sends neither project field, so a view leaves them empty or off, and refuses a view patch that sends them.
A view without the change ignores `workingBranch` and `askBaseBranch`.
A paired computer without the change is refused a task that names a custom base branch until updated, and keeps starting ordinary tasks on the repository default branch.
