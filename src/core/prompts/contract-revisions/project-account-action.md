# The first mate fixes a project's account when asked

A project can fix the one account its work runs on (`docs/subscriptions-tab.md`, "A project's Account").
The first mate sets or clears it with a new asked action, `project-account`, served in the `projects` area's action lines: `projectId` and an `account`, null for any account the account's Use on allows.
Only an account whose Use on includes the project is taken, and the refusal names what passes, so the first mate needs no rule of its own about which account may be fixed.
Its home: the action's own line in `src/shared/actions.ts`; no prompt sentence is added or changed, and no served sentence is removed.
A computer whose build does not list `project-account` serves nothing of a project that fixed an account, so the home sends that project's work only to computers that list it.

The fixed context of the first mate grows by the one action line, about 90 tokens.

First mate, removed or altered sentences: 0.
Crewmate, removed or altered sentences: 0.
