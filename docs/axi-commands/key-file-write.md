# The key file's write

`AxiChannel` (`src/core/axi/channel.ts`) writes task key files off the main thread,
since a new file can wait on the disk for as long as macOS holds it,
such as while a swap file grows (INF-20384).
It keeps `SPARE_KEYS` key files written ahead:
its open waits for the first ones,
a grant takes one that is already on the disk,
and writes the next in the background.
A spare opens nothing until a grant takes it.

With none left, a grant starts its own write,
and the task's session opens only once the file is there:
`AxiChannel.written` is awaited in `homeShell` (`src/core/orchestrator/crewToolHooks.ts`) and where a computer that runs work opens a conversation (`src/core/helper/sessionHostOpen.ts`).
A write that fails fails that open and its key opens nothing;
the next grant writes a new key.
Every key file is 0600 in the 0700 folder, as before.
A test that reads the folder waits for `keyFileWrites`.
