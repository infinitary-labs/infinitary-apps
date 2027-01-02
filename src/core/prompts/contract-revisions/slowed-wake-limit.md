# Slowing wakes only a task holding much of the memory, at most hourly

Outside request #2950: when a computer's task programs reached their shared memory ceiling, the `crew-memory` wake went to every slowed task, and most of them held little of that memory.

What changes in what a crewmate is told:

- The `crew-memory` wake about slowing goes only to a task whose programs together hold at least 1 GiB or a quarter of the shared ceiling, whichever is smaller, at most once an hour for each task. A task slowed below that limit becomes eligible when it reaches it, still subject to the hour.
- The wakes about a program the system stopped, or refused more memory, are unchanged: each is told at once.
- The wake's words are unchanged, and every slowed task still gets one Activity line for each stretch.

Home: `CrewMemoryNotices` in `src/core/placed/crewMemoryNotices.ts`, and the watch that reports a stretch again, `CrewMemory` in `src/core/placed/crewMemory.ts`.
The first mate's prompt, tools and wakes are unchanged, so its fixed context does not grow.
