A crewmate's `open_change` gains the optional `draft: true`, which asks the home to open an upstream contribution's new pull request from its fork as a draft (docs/forge.md, "Contributing through an owned fork").
The home keeps that draft's number on the task as `delivery.askedDraft` and never marks it ready.
A home without this change would drop the unknown field and open the pull request ready for review, so a computer refuses `draft` to it and sends nothing.
A computer without this change never sends it.
