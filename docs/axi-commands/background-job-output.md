# Background job output

A background job completes when its shell exits, even when a program it started still holds the output pipe.
A 50 ms quiet window gives pending pipe reads time to arrive without delaying a result for long.
Before finishing on that timer, Infinitary lets pending I/O run, so a due timer does not discard a line already in the pipe when the app is busy.
New reads extend the quiet window, up to two seconds from shell exit so a program that keeps writing cannot postpone completion indefinitely.
An ordinary pipe close completes the job without waiting for the window.
After completion, Infinitary drains the pipe without saving later output or stopping the program.

An explicit stop can finish even after its shell leaves the running list.
On a Mac or Linux, if the process list is unavailable, Infinitary looks for the original group's members independently and checks their process number, birth and group before escalating.
It never escalates on a group number alone, and it reports unconfirmed cleanup if it cannot verify the remaining processes.
