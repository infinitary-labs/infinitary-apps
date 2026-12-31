Adds an optional `leaveMerges` boolean to a project (`RepoView`): true when the person chose Leave merges to me, so Infinitary offers no merge card and merges nothing in the project.
`inf:repos:configure` takes an optional `leaveMerges`: true stops every merge card and merge in that project, leaving finished work at ready for review with its change link, and false restores merge cards and merging; it is refused with Batched pull requests.
A home without the change sends no `leaveMerges`, so a view shows the switch off and keeps showing merge cards as before.
A home without the change reads the patch strictly, so it refuses a view's `leaveMerges` with its reason and changes nothing.
A view without the change ignores `leaveMerges` and shows no switch for it.
