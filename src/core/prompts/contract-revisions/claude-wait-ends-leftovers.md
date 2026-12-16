# A Claude crewmate hears what its wait ends

A waiting Claude crewmate's client lets go after about 5 minutes, and the app now ends every program its commands left running in their own process groups, as it does at the task's close (`docs/leftover-programs.md`, "When a waiting crewmate's client lets go").
A crewmate that started a program with `&` or nohup and meant to keep it through a wait for rework would lose it without being told why.

What a crewmate is now told:

- A Claude crewmate's backend note, in both its tools and commands forms, adds after the background command sentence: "A program your bash leaves running with & or nohup ends once you have waited about 5 minutes with no background command of yours running, and at task close. Start one rework needs past a wait through its own daemon mode or in a session of its own, and register its stop: setsid <program> & on Linux, perl -MPOSIX -e 'setsid; exec @ARGV' <program> & on a Mac. On Windows, all a command starts ends with the wait."
  A Mac ships no `setsid` command, so the sentence names perl's call, which macOS ships; on Windows the job the app makes for a command holds every program it starts, so no escape is promised there.

Home: the Claude case of `crewmateBackendNote` (`src/core/pi/piResources.ts`), since only a Claude client lets go while its crewmate waits; the stops line every crewmate reads, Pi's and Antigravity's notes, and the first mate's text are unchanged.
A Claude crewmate's fixed context grows by about 100 tokens; the first mate's is unchanged.

Served sentences altered: none; the sentence is added.
