# The rail widths

Each side rail's saved width is its share of the window, in the `rail-widths` settings row beside the `layout` row (`SettingsStore.getLayout` and `setLayout`).
The row names only the rails a width was set for, and is absent while both are at their default, so a profile without it needs no migration.
An older build reads `layout` strictly, so the widths never go in it; that build ignores the row and draws its own rail width.
A layout written without widths, as an older build writes it, keeps the row, and one written with none set removes it.
A window that controls another computer keeps its widths in `rail-widths.json` beside its saved look, for the same reason.
The layout a view receives carries `railWidths` only when its hello lists the `rail-widths` change (`unreadLook`).
