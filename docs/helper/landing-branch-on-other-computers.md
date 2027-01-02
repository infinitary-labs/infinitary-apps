# The home's branch on another computer

A project with an origin whose finished work merges on the home (`local-only`) may hold merges its origin never got.
So a computer that runs its tasks gets that branch from the home, at two moments (`LandingSeeds`, `src/core/placed/landingSeeds.ts`).

**When a task starts.**
While the branch the home would start a task from is its own and not the origin's (`dispatchBase`), the home sends that commit first, only the commits that computer lacks.
`inf:working-copy:seed` with `clone` puts it in that computer's clone of the project,
made then when there is none,
and sets the branch there to it unless a working copy there has the branch checked out.
`inf:working-copy:prepare` then names the commit as `seed`: the working copy starts at it when it is ahead of the origin's branch, just fetched, and at the origin's otherwise.
A seed that did not arrive is refused there, so no working copy starts from an older version in its place.
A merge that lands while it is being sent is sent instead, and the task starts at the version that arrived (`seedProject`).
A computer that does not list `landing-branch-seed.md` waits for its update,
saying "Mac mini must be updated before it can start from website's newest version,
which is on this computer and not at its origin."

When the home's branch and the origin's have each moved on, neither is ahead, so the task starts at the origin's, as a task at the home does, and the home's version reaches it at a conflict.
Where the home holds no version, because the project's folder is gone or it does not have the working branch yet, the task starts at the origin's too.
A home whose folder is there but whose branch cannot be read, or that has no branch to merge into, refuses the start and says so, so no task starts from an older version unnoticed.

**Files kept with Git LFS.**
A bundle holds a Git LFS file's pointer and not its content, and the origin may not have the content of a file merged only at the home.
A start that holds the sent commit therefore takes what the origin has and leaves a pointer in place of each other file, where git would otherwise stop (`src/core/workspace/sentLfsFiles.ts`).
The crewmate's brief and the feed name the first 20 such files and count the rest.
Bringing a branch onto a later version stops the same way, so the crewmate is told how git goes on there.
Every other start still fails on a file its origin cannot give.
The content itself does not cross between the computers.

A task that opens a pull request, and one whose project at the home is level with its origin or behind it, sends nothing and starts at the origin's branch.
A `prepare` with no `seed` does so whatever an earlier seed left on the clone's own branch, so a pull request never carries merges its origin does not have.

**When its change conflicts with a later merge.**
Neither the working copy nor the origin may hold that merge,
so the home sends the branch as it stands before the crewmate hears of the conflict:
when its story is prepared,
again when it prepares the same version's story a second time,
and when a merge at the home stops on a conflict.
A working copy in a container gets the commit in its own clone.
The crewmate is told the commit, and to bring its branch onto it by its id, since the origin's branch of that name may be older (`landingSentWords`, `src/core/workspace/localLand.ts`).
Where it could not be sent, because that computer is out of reach or older than the change, the crewmate is told why, and preparing the story again sends it.

A story prepared at the home for work that merges there keeps the later of the two starts: where the change meets the home's branch, or the origin's (`builtOnBranch`).
A review there measures the change from the sent commit where the change meets it later than the origin's branch (`seededReviewBase`).

`src/core/placed/placedLandingBranch.test.ts` drives both computers through each of these.
