# The local theme file

For `local-file` the saved base is the fallback (`docs/saved-data-compatibility.md`, "The color theme").
An older build shows that base and ignores the private `last-theme-colors.json` cache in the app data folder.
The cache contains only the last six valid colors, is checked again before use, and is not needed to read a valid file.
