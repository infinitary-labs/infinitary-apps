# A report that arrives after its turn ended

A report can reach the home while it follows nothing on the computer that ran the turn, such as one from a command that outlived its turn.
The crew opens a turn for it there (`CrewTurns.recordReportFromSession`).
On a computer that runs work,
the home's stand-in for that session follows the turn (`PlacedSession.followLateReport`) only when the record left it open (Claude's client with background work);
one the record ends at once stops following (`PlacedSession.stopFollowingReport`),
so the session's streaming ends with it.
The immediate end also spends the report's words (`PlacedLedger.spendReports` through `CrewMachines.reportEnded`), so a home restart gives them to no later turn, as for a turn the idle answer ends.
A turn left open still ends clean on the computer's idle answer, with no lost end to note, so an interrupt's or the twenty-minute check's question ends it.
An interrupt that finds the computer out of reach or updating answers that the turn still shows running and which computer it waits for (`stopWaitsWords`).
A kept report replayed after a home restart is given to the turn the home follows then: `replayReport` follows that boundary first, as `main` does, so the report and the turn's own end land on the same turn rather than opening a second one.
