Adds an optional `mergeWay` field to a project (`RepoView`): the merge its pull requests take, `squash`, `rebase` or `merge`.
`inf:repos:configure` takes an optional `mergeWay`, one the project allows where it lives, or null for the default order.
Adds the read `inf:repos:merge-ways`: the merges a project allows where it lives, or null where its host has none to read.
A home without the change sends no `mergeWay`, takes no `mergeWay` and has no `inf:repos:merge-ways`, so a view shows no Merge method there.
