A crewmate's `open_change` gains the optional `draft: true`, which asks the home to open an upstream contribution's new pull request from its fork as a draft (docs/forge.md, "Contributing through an owned fork").
The home saves `delivery.askedDraft` before sending the opening request and never marks that draft ready.
A home without this change would drop the unknown field and open the pull request ready for review, so a computer refuses `draft` to it and sends nothing.
A computer without this change never sends it.
`WorkPosture` gains the optional boolean `contributionDraft`, set on an upstream contribution whose draft the app leaves to the person to mark ready on the host.
An older desktop window or phone app ignores `contributionDraft` and shows the posture's `reason` words (`Waiting for checks` while checks run, or paused on the person once idle) without breaking.
