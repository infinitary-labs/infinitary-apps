# Pi guidance and app replies

A captain message or card reply gives a waiting Pi shell up to one second without extending its foreground deadline.
A shell that starts while guidance is unread gets the same grace from its own start.
Interrupt and heavy-run warnings can move the shell to the background immediately.
A routine first-mate message does not move it.
A safe stop for an update lets the admitted shell settle within its limit and records the result before ending the turn.
Quit instead stops a waiting Pi shell and leaves its output for the job result on the next launch.
The turn gets a job receipt without a copy of the output.
A waiting Claude shell does not create a new recovery row.

An app command in a shell that moves to the background keeps running.
The job exit carries the original reply with the foreground shell's output budget.
The one-minute command process limit covers starting and formatting the command.
The operation keeps its own wait, such as a browser build's `--within`, and the task channel sends small pieces of padding so a launcher does not give up on a connection that is still alive.

An identical request from the same task grant and working folder gets `BUSY` with the original job id while the job runs or its result is due.
The result can reach Pi in a new turn or as a message in a running turn.
Once the Pi provider answers a request carrying that result, a later request can run again.
A home or work computer that does not support delivery acknowledgement blocks repeats only while the app command is running.
An older launcher that supplies a shell deadline can still park an answer for lookup.
