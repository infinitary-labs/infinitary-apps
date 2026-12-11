# The panel action takes the projects a panel shows in

The captain asked that a panel can belong to some projects, so the project filter at the top of the window shows only the panels about the focused project, and approved a plan where the first mate can set it when asked as well as Settings → Panels.
The `app_change` `panel` action's line (its one home, `src/shared/panelActions.ts`) gains one sentence: `projects` is the projects the panel shows in, each by id, key or name, or `"all"` for every project, the default, and while the window is focused on another project the panel leaves its rail.
Its reset sentence now says a panel's projects stay through a reset, beside shown, hidden and collapsed.
The action's refusal for a value naming nothing now lists `projects` among what it takes, and an unknown project is refused with the list of the person's projects, never guessed.
The feed line for a change names the panel's projects ("shown only in acme-api", "shown in every project").
The window's panel answer says a panel is off for the project focus, which the "your surfaces" section reads as before.
The line grows by about 45 tokens.

## Served sentences

From `node scripts/served-sentences.ts`:

- Altered: "reset alone puts every panel back where it asks to be, as Settings → Panels' Reset to defaults; shown, hidden and collapsed stay." becomes "...; shown, hidden, collapsed and projects stay." Kept: it says everything it did, and adds that a panel's projects stay too.
- Added: "projects is the projects it shows in, each by id, key or name, or \"all\" for every project (the default): while the window is focused on another project it leaves its rail."
