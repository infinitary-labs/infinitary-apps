# A crewmate's fresh conversations stop at a limit

Issue #547, "Option to continue in a fresh conversation instead of summarizing", lets a crewmate continue its task in a fresh conversation that starts from the handoff it wrote.
A task that hands off without end would spend the captain's allowance with no one looking, so the host stops it and says so.

What changed for the first mate:

- One wake, `renewals-stopped`, once per task: the task has had 20 fresh conversations, or two in a row brought no new commit on a task that delivers a change.
  It says the crewmate goes on in the same conversation, summarized as it usually is, and asks the first mate to read its record before letting it run further.

Home: the wake's words in `outageWakes.ts`.
The crewmate's `renew_conversation` tool is not served to the first mate, and the core is unchanged, so the first mate's fixed context does not grow.
A crewmate's prompt gives its command, `infinitary-task-axi renew`, no line either; the command's help lists it.
