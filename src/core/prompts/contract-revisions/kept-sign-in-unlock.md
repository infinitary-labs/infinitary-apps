# A kept sign-in that will not open is an unlock, never a missing sign-in

Issue #2739: a computer whose secret store was locked kept its GitHub sign-in and could not open it, and everything the first mate and a crewmate heard said there was no sign-in, so the person was sent to sign in again.

What they hear while that lasts, each naming the computer and its unlock (`src/shared/unopenedSignIn.ts`):
- The refusal of anything that needs the sign-in opens with "Infinitary cannot open its kept sign-in to GitHub (github.com) on Studio now" in place of "Not signed in to GitHub (github.com)", and Open Secrets is its first way.
- A crewmate's answer says the same, and still has it report the blocker.
- A kept merge's wait on the sign-in says the merge runs once the unlock opens it, with no new sign-in.

The prompt and tools are unchanged, so the fixed context does not grow.
