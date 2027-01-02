# Open an upstream contribution as a draft when asked

A person asked a crewmate to contribute a fix to a project they do not maintain as a draft pull request from their fork, and the crewmate found no way to ask for one: `open_change` had no draft field and left upstream contributions out of the project's own draft rule, so the only supported opening would have made the request ready for review.

The crewmate's `open_change` (`OPEN_CHANGE_TOOL`) gains a top-level `draft` parameter, its one home: "Open an upstream contribution's new PR/MR as a draft when the captain asked for one; the app never marks it ready."
The host saves the branch in `delivery.askedDraft` before talking to the host so a lost answer loses nothing, opens the request as a draft through the same saved-story publisher, keeps prerequisite readiness from marking an asked draft's branch ready (while unasked prerequisite contribution drafts still graduate automatically), and answers that it is a draft.
`CONTRIBUTION_DELIVERY_WORDS` (served only in a contribution task's conditional brief and publication answer) also tells the crewmate that a contribution waits for the maintainers once ready, and that an asked draft stays a draft until the captain marks it ready on the host.
Outside an upstream contribution, or onto its request already open and ready, the answer says nothing was sent and when `draft` applies (`DRAFT_OPEN_WORDS`, `src/core/orchestrator/contributionDraft.ts`).
A computer that runs work refuses `draft` to an older home, which would open the request ready, and says nothing was sent (`src/shared/contract-changes/open-change-draft.md`).
No first mate text changes, and no protected served sentence is removed or altered.
Because crew tools are reached as commands (`511b8844912`), `draft` adds 0 tokens to the served system prompt note and about 29 tokens to `open`'s command help (`tests/crewmate-fixed-context.test.ts` measures 15,139 tokens for `claude direct-pr/reviewed` and 14,977 for `pi direct-pr/reviewed` against the 43,760 budget and 65,640 hard line).
