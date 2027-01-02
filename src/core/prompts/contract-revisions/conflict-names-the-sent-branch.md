# A conflict names the branch sent to another computer

Work on another computer that merges on the home can conflict with a merge that computer does not hold, so the home now sends it the branch first (outside issue #1087, `docs/helper/landing-branch-on-other-computers.md`).

The homes are the `merge-card-behind` wake, the brief, a builder's or a reviewer's, the `conversation-restart` wake after a move, and a reviewer's later assignment.
For the first mate's own merge card, that wake now gives the words to pass to the crewmate: the commit the branch stands at, which the crewmate's repository holds, or why it could not be sent.
A task whose working copy is at the home hears the wake as before, and neither the prompt nor a tool changes, so the fixed context does not grow.

## Served sentence ledger

- Added to the wake: "telling it: "Your work merges on the first mate's computer, where main stands at <commit>. That commit is in your working copy's repository now: bring your branch onto it by its id, since origin's main may be older. If git stops there on a Git LFS file origin does not have, abort that and start it again, both with GIT_LFS_SKIP_DOWNLOAD_ERRORS=1, which leaves that file's pointer in its place.""
- Added to the wake when it could not be sent: "Your work merges on the first mate's computer, and its main, which your working copy may not hold, could not be sent: <why> Prepare the story again to have it sent."
- Added to the brief, a builder's or a reviewer's, to what a crewmate reads first once its task moved to another computer, and to a reviewer's assignment at a newer version, only where the working copy holds Git LFS pointers in place of files origin lacks: "Your working copy holds work from the first mate's computer that origin does not have, and origin did not give the content of these Git LFS files: <files>. A pointer stands in place of each. Leave the pointers as they are; if your task needs their content, report that as a blocker naming the files. If git stops on one, run that command with GIT_LFS_SKIP_DOWNLOAD_ERRORS=1."

No served sentence is removed.
