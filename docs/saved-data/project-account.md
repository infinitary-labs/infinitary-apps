# A project's account

A project may fix the one account its work runs on (`docs/subscriptions-tab.md`, "A project's Account").
It is the `account` column of `projects`, the account's key as Use on names accounts: an account's id for one on the home, and the id with `@` and the computer's id for one on a computer.
The column is null on every project saved before it, which reads as any account its Use on allows.
`ProjectStore.setAccount` is its only writer, and dropping the column returns a database to the version before.
An older build ignores it and routes the project's work by Use on alone, so it may run that work on another account until the build is updated.
A removed account stays in the column, and the project's work waits until another is chosen.
