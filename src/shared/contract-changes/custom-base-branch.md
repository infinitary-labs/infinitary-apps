Adds optional `workingBranch` and `askBaseBranch` fields to `RepoView` and `RepoPolicyPatch` (`inf:repos:configure`), an optional `baseBranch` request field and optional `recoveredBase` response field to `inf:working-copy:prepare`, and an optional `resolvedBase` request field to `inf:working-copy:move-in`.
A home without the change sends neither project field, so a view leaves them empty or off, and refuses a view patch that sends them; it ignores `recoveredBase` and sends no `resolvedBase`.
A view without the change ignores `workingBranch` and `askBaseBranch`.
A paired computer without the change is refused a task that names a custom base branch until updated, ignores `resolvedBase` on moves, and keeps starting ordinary tasks on the repository default branch.
