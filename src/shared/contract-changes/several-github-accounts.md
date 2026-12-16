# Several GitHub accounts

A host can keep more than one sign-in, and each repository acts as one of them.
`inf:forges:add-account` starts the sign-in flow that adds another account on a host.
`inf:forges:make-default` takes a host and a login and makes that account the host's default.
`inf:forges:repo-account` takes a host, an owner and name, and a login or null, and saves or clears the account a repository acts as.
`inf:forges:sign-out` and `inf:forges:commit-identity` take an optional trailing login that names one account; without it they act on the default account.
With a login, the computer slot before it may be null, which reads as this Mac.
`ForgeSignInView` gains an optional `extra`, true on a row that is not the host's default account.
`ForgesView` gains an optional `repoAccounts`, the saved account login for each repository on each host.
`ForgeSignInFlow` gains an optional `add`, `ForgeSignInEnd` gains optional `already` and `add`, and `ForgeKeySignIn` gains an optional `add`.
`ForgeKeyProblem` and `ForgeCliProblem` gain the member `same-account`, for a login the host already holds.
A side without the change sends none of these, sees only the default account's row, and is answered `refused` where the others say `same-account`.
