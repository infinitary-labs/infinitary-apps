# A wait_for job on a non-Pi conversation

A non-Pi conversation's `wait_for` watcher runs in the computer's `JobManager`,
and its count is added to the client's own background-work count (or counts alone when the client reports none,
as Antigravity does),
sent on each change and ending at the client's count,
or zero without one,
when the watcher ends.
