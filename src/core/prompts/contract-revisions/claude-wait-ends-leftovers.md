# A Claude crewmate hears what its wait ends

A waiting Claude crewmate's client lets go after about a minute, and the app now ends every program its commands left running in their own process groups, as it does at the task's close (`docs/leftover-programs.md`, "When a waiting crewmate's client lets go").
A program stays through the wait when the command that started it also registered its stop, as the stops line already tells every crewmate to do in the same command.
A crewmate that started a program with `&` or nohup and registered its stop in a later command would lose it without being told why.

What a crewmate is now told:

- A Claude crewmate's backend note, in both its tools and commands forms, adds after the background command sentence: "A program your bash leaves running with & or nohup ends once you have waited about a minute with no background command of yours running, unless the same command registered its stop with `infinitary-stops-axi add`; at task close it ends either way."
  The app learns of a stop from the command group its launcher runs in, so only a stop registered in the same command keeps that command's programs.

Home: the Claude case of `crewmateBackendNote` (`src/core/pi/piResources.ts`), since only a Claude client lets go while its crewmate waits; the stops line every crewmate reads, Pi's and Antigravity's notes, and the first mate's text are unchanged.
A Claude crewmate's fixed context grows by about 60 tokens; the first mate's is unchanged.

Served sentences altered: none; the sentence is added.
