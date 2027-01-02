# Containers a change of first mate left

As the first mate changes, a task's container that may hold work stays (`docs/worker-environments.md`, "When the first mate changes"), and two files say so.

`containers-left.json` in the first mate's data folder holds a line for each container of a work service whose tasks it took over, as a saved message and its values.
The next start of the first mate says them in Activity and deletes the file.
A file that does not read says nothing.
An older build neither reads nor deletes it.

`stepped-down.json` lists such a container before the feed lines that never reached the new home.
One of its lines may be up to 600 characters (`STEPPED_DOWN_CHARS`), so that a container's folder is named whole.
It has a line for every container that stays and every task whose work is only there, and only the feed lines after them stop at 20 (`STEPPED_DOWN_LINES`).
An older build takes at most 20 lines of at most 300 characters, and shows none of a list that has more; nothing is rewritten, and a later build shows it again.

Each container's own record stays in `moved-away/`, where an older build does not look, so its next start there deletes the container.
