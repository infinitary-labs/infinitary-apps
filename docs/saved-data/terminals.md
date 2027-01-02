# The person's terminals

`terminals.json`,
in the data folder,
holds the computers whose Terminal from your other devices is off,
and each terminal of the person's own that is open now:
its computer, folder, shell, project, when it opened and the device it was opened from (`TerminalFile`, `src/core/terminals/terminalFile.ts`).
It never holds what a terminal shows or hears (`docs/terminals.md`, "What is kept").
A missing file means every switch is on and none is open.
One that cannot be read turns every switch off and is never written over, so a switch turned off stays off until the file is repaired or removed.
At start the first mate's computer asks its own holder and each other computer which of the listed ones still run, and ends in the file the ones that do not.
A build from before terminals neither reads nor changes the file, and opens no terminal.

## The holders' files

`terminal-holders/` in the data folder holds one private file,
`<id>.json`,
for each program that holds terminals here,
and `window-terminal-holders/` the same for a computer that only controls (`docs/terminals.md`,
"The holder").
Each names the line's version (`protocol`),
the app's version,
the process and when it began,
its loopback port,
the key a service proves it read,
and the program's path (`holderRecordSchema`,
`src/core/terminals/holder/holderLine.ts`).
On a Mac `<id>.plist` beside it is the launchd job that started it.
None holds anything typed or shown, and none outlasts its holder: a holder removes its own, and the next start removes one whose program is gone.
A service that starts ends the program of a holder whose `protocol` it does not speak, since nothing could reach its terminals.
A build from before holders reads neither folder: after going back to one, a holder left running goes by itself after 15 minutes.
