# A task can name its own base branch, and a project can ask for one

From an outside request: a team that keeps a working branch still ships some changes onto another branch, such as a release branch, and wants each change's base chosen before it starts.
This builds on the project's working branch and adds two things the captain approved for a new pull request: one task's own base branch, and a project setting that asks for that choice before any change starts.

- `spawn_crewmate`, `create_task` and `update_task` gain `base_branch`, on the captain's words: the branch that task starts from and offers its pull request onto, in place of the project's working branch. A branch other than the project's working branch opens a pull request of its own, never a batch's, while one naming the working branch itself stays in the batch; it applies only to work going out as numbered pull or merge requests, never on a plain Git host, never goes with `branch_from` or `start_at_approval`, and changes only before the task starts. Its one home is `spawn_crewmate`'s parameter; the other two tools point to it.
- The same three tools gain `use_default_base`: the captain chose the project's own branch for that task. Its one home is `spawn_crewmate`'s parameter.
- `app_change project-settings` gains `askBaseBranch`, named in the project-settings action line, its one home, and read back as `askBaseBranch` in the project's settings value while it is on.
- What to do about a held task is said where the first mate meets it, never in the core: a spawn into such a project answers that the task waits and what to ask, a filed plan part says it waits for the choice, and a start of a held task is refused with the same steps. A named branch that no longer fits the project, after its delivery or repository changed, holds the start: where the project still takes a choice the refusal gives the same steps, and where it takes none any more it says to clear `base_branch` with an empty value.
- The tool answers the crew meets on the task's own pull request name a base moved off the task's choice: `check_change` says it is not ready, a merge review of it is refused, and a merge of it is refused, each saying to change the base back where the project lives.

No served sentence was removed or altered.
The fixed part grows by about 170 tokens, an estimate from the added words' length, since the app's count was not run on this change.
