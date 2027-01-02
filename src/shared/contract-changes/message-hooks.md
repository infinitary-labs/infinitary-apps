Settings' Hooks list may hold a hook at the moment `UserPromptSubmit`, Claude Code's own name, which runs at each message a crewmate on the home gets (docs/hooks.md, "At a message").
`inf:settings:hooks:change` takes a written hook at `UserPromptSubmit`; an older home refuses it and lists a found one as not run.
`inf:settings:hooks:get` and `inf:settings:hooks:change` answer a view without the change with the list less those hooks, which it could not read.
A computer that runs work is never sent such a hook in a crewmate's `hooks` (`personal-hooks.md`), so no order to it changes.
