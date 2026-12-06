# Custom base branches

Adds per-task custom base branch selection and project-level base branch defaults (`workingBranch` and `askBaseBranch`).

- `spawn_crewmate`, `create_task` and `update_task` gain `base_branch` (an upstream branch name to start from and target pull requests against; mutually exclusive with `branch_from` and `start_at_approval`; empty clears on `update_task` before start) and `use_default_base` (true when the captain explicitly chose the repository default branch, clearing an `ask_base_branch` hold).
- `app_change project-settings` gains `workingBranch` (default custom base branch for new tasks and pull requests; null restores the repository default branch) and `askBaseBranch` (true to ask which base branch to use before starting change work in that project unless already named).
- Project rows in the first mate's context carry `working_branch` when set and `ask_base_branch: true` when enabled.
- The core prompt adds one sentence telling the first mate to ask for a base branch on a decision card before starting change work in a project with `ask_base_branch` true unless the captain already named one or asked for the default.

Homes: the parameter descriptions on `spawn_crewmate`, `create_task` and `update_task`; `app_change project-settings`' line; the project context row; and the single sentence in the core prompt. Roughly 95 additional fixed-context tokens.
