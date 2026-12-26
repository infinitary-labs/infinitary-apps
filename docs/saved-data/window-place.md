# The main window's place

The main window's last size,
place and maximized state are `window-place.json` in the data folder (`src/main/windowPlace.ts`),
written by that file's one writer:
`{ x?, y?, width, height, maximized }`,
without `x` and `y` under Wayland.
A missing or unreadable file opens the window at its default size and place, so an older build, which never reads it, and a newer one with a file it cannot read lose nothing else.
