# Pi's foreground shell wait

Pi waits up to 15 seconds for a shell command (`SYNC_CAP_MS`).
A captain message or card reply gives a waiting shell up to one second to finish before it moves to the background, without extending the 15-second limit.
A shell that starts while the guidance is still queued gets the same grace from its own start.
Interrupt and heavy-run warnings can move it at once.
Routine first-mate messages do not move it.
A safe stop for an update lets the admitted shell finish within its existing limit and records the result before ending the turn.
An app command inside a shell that moves keeps running, and the job's exit carries its answer with the same output budget as the foreground shell.
While that job's app command is running, an identical command from the same task and working folder answers `BUSY` with the original job id.
The same rules apply on the home computer and on a computer that runs work.
