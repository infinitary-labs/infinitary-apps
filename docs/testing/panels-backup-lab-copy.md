# The panels backup in a lab copy

This adds to `docs/testing.md`, "Copying a real record for a lab run".

A lab copy of a real data folder leaves out `panels-backup.json` (`docs/personal-panels.md`), which names the repository and branch the panels backup pushes to.
With it, a lab run would push to the person's real repository on the same branch, and the person's own next push could then be refused.
