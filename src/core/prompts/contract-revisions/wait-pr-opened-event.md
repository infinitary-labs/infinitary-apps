# Work can hear when a task it waits on opens a pull request

A task that needs only another task's code could start on that task's branch once it has a pull request, but Automation told only a close and a tag, so nothing said when that moment came except a timer that checked.
The task record already writes that moment: a `pr_opened` event concerns each task its opener blocks (`docs/task-record.md`, "Whom an event concerns").

What the first mate is now told:

- The Tasks events gain `wait_pr_opened`, "A task it waits on opens a pull request", with an optional `task` filter naming the waiting task; it runs once for each open task the opener blocks, naming that task, the task it waits on and the pull request, or the pushed branch where a project's changes have no pull request of their own. Home: the event's description, served where the agents read events.

What a crewmate is now told: nothing new.

The fixed context does not grow: the event's description is served only when the agents read the Tasks events.
