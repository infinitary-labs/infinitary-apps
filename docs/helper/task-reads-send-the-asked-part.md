# A task read sends only the asked part

A crewmate here reads a task by key through the home, and the home answers with the asked field or the overview (`servedTaskRead`, `src/core/pi/taskTools.ts`).
A field read gets a row of that field, `task_id` and `key`.
A row without the asked field keeps each field name with a null value beside `task_id` and `key`, since the tool's refusal lists the row's field names.
An overview read names the tool's overview form in `overview`, and the home answers with the overview's words in place of the row.
The tool pages a field here, so a field read still sends the whole field, while a long record's other fields stay home.

- **Older sides.**
  A home without `tasks-overview-answer` drops `overview` and answers the whole row, which the tool here turns into the overview itself.
  A computer without it names no form, so the home answers an overview read with the whole row, and reads a field from the one-field row as from the whole row.
- **The home's own crew.**
  A crewmate on the home asks the same way and is answered by the same code, so both read alike.
