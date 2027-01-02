# A program's parts that start from saved work

`src/core/orchestrator/crewPrograms.from.git.test.ts` runs each part in a real working copy of a real git project, and each program's own child process, at the run's own priority.
Each case has a budget of 15 s: the longest one's fastest run was 2.5 s on the Linux check.

It is a file of its own, apart from `crewPrograms.test.ts`, for its time.
The longest case starts about 370 gits, and on Linux a start copies the page tables of the process that makes it.
A small program took 1.9 ms to start from a process holding 54 MB and 18.8 ms from one holding 1,053 MB.
A test process holds more with every case its file has run, so the same case took 4.0 s at the end of the whole file and 2.7 s alone.
On a Mac a start takes the same time however much the process holds.
