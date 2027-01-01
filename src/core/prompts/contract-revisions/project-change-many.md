# One card for the same change in several projects

From GitHub issue 3290: one choice applied to every project raised a confirmation card for each.
`project-settings` and `project-runs-on` take `repoIds` in place of `repoId`, and the app writes one card that lists every project with its value now and after the click.
A project that has the value already or cannot take it is listed as not changed, and no card goes up when none would change.
Apply change reads each project again, skips one that changed or is refused, and names it with its reason on a note and in the `project-change` wake; the wake's own wording is unchanged.
`origin`, `path` and `contributionDestination` stay one project at a time.
The rule's home is each of the two catalog lines.
