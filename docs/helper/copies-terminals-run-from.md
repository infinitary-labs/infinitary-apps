# The copies a Windows PC's terminals run from

App change: where the program that holds a Windows PC's terminals runs from, beside "A Windows PC's own copy" in `docs/helper.md`.

The installer stops every program that runs from the installed app's folder, so the program that holds the terminals (`docs/terminals.md`, "The holder") never runs from there.
With the first terminal a version opens,
the service copies the installed app's folder with Windows' own `Robocopy.exe` into the copies' folder,
`InfinitaryWork`,
under the work folder's mark and that version (`copyForTerminals`,
`src/core/helper/windowsCopy.ts`).
A service that already runs from a copy there starts the holder from the same one.
A copies' folder whose access list cannot be made this user's alone keeps none, and no terminal opens.

A copy stays while a holder still runs from it, also when its version was replaced: both sweeps read which programs the live holders run from (`holderPrograms`).
Each start of the service takes away the others but its own version's (`sweepTerminalCopies`), and removing the computer takes them all.
Removing Infinitary in Windows Settings also leaves the last copy here, which holds the app alone and none of the person's work.
