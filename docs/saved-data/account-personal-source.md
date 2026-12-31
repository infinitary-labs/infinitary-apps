# An account's personal source

A Claude account record may carry `personalSource`,
the real path of a Claude Code folder its crewmates read the person's own instructions,
skills and plugins from (`docs/personal-resources.md`,
"A folder for an account").
A record without it reads Home exactly as before, with the same digest; no migration writes it.
SettingsStore's `personal-source-versions` keeps one set version per folder, and an older build ignores both.
