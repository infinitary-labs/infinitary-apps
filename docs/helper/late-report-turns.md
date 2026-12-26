# A report that arrives after its turn ended

A report can reach the home while it follows nothing on the computer that ran the turn, such as one from a command that outlived its turn.
The home's stand-in for that session follows it too (`PlacedSession.followLateReport`), since the crew opens a turn for it.
The computer's idle answer ends that turn clean, with no lost end to note, so an interrupt's or the twenty-minute check's question ends it.
A turn ended by the idle answer keeps its reports without their words (`PlacedLedger.spendReports`), so a home restart gives them to no later turn.
An interrupt that finds the computer out of reach or updating answers that the turn still shows running and which computer it waits for (`stopWaitsWords`).
