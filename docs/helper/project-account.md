# A project's fixed account on a computer

A project that fixed an account sends it on the binding as `projectAccount`: the account's id as this computer names it, or empty when the account lives elsewhere.
Only that account binds, the home's pick and every fallback alike, and a conversation held here is checked against it as it is held (`bindHere`, `servesProjectWork`).
The home sends such work only to a computer that lists the `project-account` contract change; a computer that does not list it serves nothing of that project.
The first mate sets the account with the asked `project-account` action; the rule, the waits and the project page are in `docs/subscriptions-tab.md`, "A project's Account".
