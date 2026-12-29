A crewmate's `hooks` (`personal-hooks.md`) and Settings' Hooks list may hold a hook at the moment `Stop`, Claude Code's own name for it, which runs before a crewmate finishes (docs/hooks.md, "Before a crewmate finishes").
A computer that runs work with this change runs those hooks itself before a finished report, a hand-off to review or an outcome card leaves for the home, on every model, and a refusal keeps the step there.
It asks the home's action gate (`action-gate.md`) with `action.hook` for such a refusal, so the task's timeline keeps it, and holds the refusal whatever the home answers.
The home sends no message to a computer without the change while the task has such a hook, so the task waits there until that computer updates.
`inf:settings:hooks:change` takes a written hook at `Stop`; an older home refuses it and lists a found one as not run.
`inf:settings:hooks:get` and `inf:settings:hooks:change` answer a view without the change with the list less its `Stop` hooks, which it could not read.
