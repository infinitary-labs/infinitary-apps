# Open an upstream contribution as a draft when asked

A person asked a crewmate to contribute a fix to a project they do not maintain as a draft pull request from their fork, and the crewmate found no way to ask for one: `open_change` had no draft field and left upstream contributions out of the project's own draft rule, so the only supported opening would have made the request ready for review.

The crewmate's `open_change` gains a top-level `draft` parameter, its one home: "Open an upstream contribution's new PR/MR as a draft when the captain asked for one; the app never marks it ready."
The host opens the request as a draft through the same saved-story publisher, keeps its number on the task (`delivery.askedDraft`) so prerequisite readiness never marks it ready, and answers that it is a draft.
Outside an upstream contribution, or onto its request already open and ready, the answer says nothing was sent and when `draft` applies (`DRAFT_OPEN_WORDS`, `src/core/orchestrator/changePublication.ts`).
A computer that runs work refuses `draft` to an older home, which would open the request ready, and says nothing was sent (`src/shared/contract-changes/open-change-draft.md`).
No first mate text changes, and no served sentence is removed or altered.
The parameter adds 43 tokens to each crewmate's fixed context on Pi and on Claude (a direct-pr Careful crewmate on Claude goes from 33,728 to 33,771 against its 33,792 budget).
