# What each direction asks of a merge

On an accepted recommendation,
`source.asks` in a `merge` row of `decisions.facts_json` keeps what the author said each current direction leaves to the person:
`yes` for this merge,
`careful` for all Careful work,
reviewed or not,
or `no` (`mergeSourceSchema`,
`src/shared/authorMerge.ts`).
The row's verdict `ask:d:<id>` names the direction that holds the merge for the person's click.
Both use columns the table already has, so no migration adds them.
An `author1` row, from before each direction was answered for, approves nothing: the app asks the author again about a merge that still waits.
An older build reads an `author2` row the same way and asks again.
