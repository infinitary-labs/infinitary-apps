# The skills a task's intent keeps

A task's saved intent (`task_specifications.intent_json`) may carry `skills`:
each skill the person's message named for it,
by `name`,
with the `arguments` a leading `/name` gave (`docs/named-skills.md`).
A part filed from an approved plan also carries `skillsFrom: "plan"`, saying its skills were named for the whole plan.
No migration adds it: an intent saved before it carries no skills, so its task serves none.
A build from before them ignores both fields, so a task it opens serves the skills its brief already holds.
An export carries the intent without `skills`, so a task imports with none.
