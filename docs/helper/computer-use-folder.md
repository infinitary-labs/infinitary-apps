# The work folder's computer use

The work folder's `computer-use/` holds what computer use keeps on a Mac that runs work:
which app each task uses and this computer's own copy of the tool.
`home-computer-use.json` beside it is the home's last word on whether its organization allows computer use.
`docs/computer-use.md`, "On a computer that runs work", says what each rule does,
and `docs/saved-data/computer-use-record.md` says what each file reads as when it is missing or unreadable.

The file is made by the home's first word and the folder by the first app a task opens, neither by the service's start,
and a computer that is not a Mac makes neither.
Removing the computer deletes both (`src/core/helper/cleanUp.ts`).
