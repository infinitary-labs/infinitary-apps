# The computer use record

`computer-use/record.json` in the app's data folder,
and in the work folder of a computer that runs work,
holds which app each task uses and an action still unanswered (`docs/computer-use.md`,
"One owner");
`ComputerUseRecord` is its only writer.
A file that is missing, unreadable or of another version reads as no task using an app.
An older build never reads the folder.
The format revision stays at 1.

`home-computer-use.json`,
in the work folder alone,
holds the first mate's computer's last word on `disableComputerUse` and the grant it was said under (`docs/computer-use.md`,
"On a computer that runs work");
`startWorkComputerUse` (`src/core/helper/computerUse.ts`) is its only writer.
A file that is missing, unreadable, of another version or under another grant reads as nothing said yet, which refuses every command until the first mate's computer says it again.
An older build never reads it, and removing the computer deletes it with the folder.
