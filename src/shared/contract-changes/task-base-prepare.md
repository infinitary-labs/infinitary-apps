`inf:working-copy:prepare` takes an optional `taskBase: true` beside `workingBranch`: that branch is the task's own base branch, so a computer refuses the start when the host says it has no such branch, and takes the host's fresh tip over an unpublished local one.
A home sends a task's own base branch only to a computer that lists this change, and asks any other computer to update before that task starts there.
A computer without the change never receives the field, and still starts a project's working branch as `working-branch-prepare` says.
