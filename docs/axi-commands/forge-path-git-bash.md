# A forge path under Git Bash

Git Bash rewrites a value that starts with one slash into a Windows path before curl reads it,
so there the forge command sends its API path, given to `--path` or as `read`'s one bare word, without that slash.
The app reads a path with or without it,
and every other argument is left to the rewrite, which makes a file path readable.
