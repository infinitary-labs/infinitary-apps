# A task read sends only the asked part

A crewmate here reads a task by key through the home, and the home answers with only what the crewmate is shown (`servedTaskRead`, `src/core/pi/taskTools.ts`).
A field read gets a row of that field, `task_id` and `key`.
A row without the asked field comes whole, since the tool's refusal lists the row's field names.
An overview read names the tool's overview form in `overview`, and the home answers with the overview's words in place of the row.
So a long record does not cross the link for each read, as it did when a crewmate read its own record again and again.

- **Older sides.**
  A home without `tasks-overview-answer` drops `overview` and answers the whole row, which the tool here turns into the overview itself.
  A computer without it names no form, so the home answers an overview read with the whole row, and reads a field from the one-field row as from the whole row.
- **The home's own crew.**
  A crewmate on the home asks the same way and is answered by the same code, so both read alike.
