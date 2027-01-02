# Links between custom connections

The first mate's computer keeps links between its custom API connections and a work computer's own in the `custom-links` settings row (`SettingsStore.setCustomLinks`,
its one writer;
docs/custom-api.md,
"Linked connections").
No work computer stores a copy of a link or reads a link file.
The row does not exist before a link is saved, and an older build ignores it, so it moves a task by exact provider and model ids.
The format revision stays at 1.
