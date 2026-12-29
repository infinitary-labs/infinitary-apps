# A heavy run's unknown start

A hold in `load/holds.json` keeps `startedUnknownBefore` (wall-clock milliseconds at `attach`) when a host-launched run attached while the process table could not be read (`docs/heavy-runs.md`,
"Host-side admission").
The first readable process table fills in `started` and clears `startedUnknownBefore` only for a leader of that group born no later than that mark (allowing one second for whole-second birth stamps);
a leader born later is a reused process number and leaves the line with no signal sent.
It is additive:
a build from before it ignores `startedUnknownBefore`,
drops it on its next save,
and reads the placeholder `started` (`"unknown"`) as mismatching any real leader on the first readable table,
dropping the hold without signalling any reused process number.
