# Pi guidance and app replies

A captain message or card reply gives a waiting Pi shell up to one second without extending its foreground deadline.
A shell that starts while guidance is unread gets the same grace from its own start.
Interrupt and heavy-run warnings can move the shell to the background immediately.
A routine first-mate message does not move it.
A safe stop for an update lets the admitted shell settle within its limit and records the result before ending the turn.

An app command in a shell that moves to the background keeps running.
The job exit carries the command's answer with the foreground shell's output budget.
While the operation is pending, an identical app request from the same task and working folder answers `BUSY` with the original job id.
