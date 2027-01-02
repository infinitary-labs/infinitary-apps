# A held task on Linux with no memory pressure file

Where a task's group has no `memory.pressure` file, as on some containers,
the held notice (`docs/helper.md`, "Task programs in groups of their own") takes the task's sign from its `workingset_refault_file` in `memory.stat`:
at least 5,000 file pages a second read again (about 20 MB/s with 4 KiB pages), in three looks in a row that each counted new `high` or `max` events.
A look that cannot read either count starts the three again, and the quiet before a new hold is measured to the first of them.
Both numbers are chosen, not measured.
On Linux without swap, three held runs of this project's unit tests and lint kept up about 48,800 pages a second.
Four unit test and lint runs that finished normally kept up 15 at most,
but none counted new `high` events three looks in a row,
so what a healthy build or test run reads again while held was not measured.
A held task whose disk reads more slowly than 5,000 pages a second hears nothing, and a task that reads few files can be held without that sign.
A pressure file that exists and cannot be read, as on a kernel before 6.1 with the figures built in but switched off, gives no notice.
