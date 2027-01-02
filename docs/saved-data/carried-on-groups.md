# The groups a carried-on task leaves to its successor

A task's `crewmates/<task>/stops.json`, or `tasks/<task>/stops.json` in the work folder of a computer that runs work, gains the optional `groups`:
the ids of the tasks this one carries on whose Linux groups its close ends with its own (`TaskStopsFile`,
`src/shared/leftoverPrograms.ts`;
`docs/leftover-programs.md`,
"A task carried on by another").
A file without it means none.
The close takes the ids once, also where the groups are off, and a file with no stop, keep or group left goes.
An older build ignores the field and drops it at its next write of the file,
so the programs of the earlier task run on there.
The format revision stays at 1.
