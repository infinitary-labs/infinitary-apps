# The key file's write

`AxiChannel.grant` (`src/core/axi/channel.ts`) writes a task's key file off the main thread,
since a new file can wait on the disk for as long as macOS holds it,
such as while a swap file grows (INF-20384).
Its session opens only once the file is there:
`AxiChannel.written` is awaited in `homeShell` (`src/core/orchestrator/crewToolHooks.ts`) and where a computer that runs work opens a conversation (`src/core/helper/sessionHostOpen.ts`).
A write that fails fails that open and its key opens nothing;
the next grant writes a new key.
The file is 0600 in the 0700 folder, as before.
