# Background job output

A background job completes when its shell exits, even when a program it started still holds the output pipe.
A 50 ms quiet window gives pending pipe reads time to arrive without delaying a result for long.
Before finishing on that timer, Infinitary lets pending I/O run, so a due timer does not discard a line already in the pipe when the app is busy.
New reads extend the quiet window, up to two seconds from shell exit so a program that keeps writing cannot postpone completion indefinitely.
An ordinary pipe close completes the job without waiting for the window.
After completion, Infinitary drains the pipe without saving later output or stopping the program.

An explicit stop can finish even after its shell leaves the running list.
On a Mac or Linux, Infinitary escalates only if the exact shell it started is still alive or a current lookup matches an original member by process number, birth and group.
If the full process list is unavailable, it tries a scoped lookup for the original group.
It does not promise a kill for an unverified group. A process group that is still present but has no verified surviving member is reported as unconfirmed, not empty.
