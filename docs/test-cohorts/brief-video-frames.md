# The video frames test's FFmpeg

`src/core/orchestrator/briefVideoFrames.integration.test.ts` is an integration file:
FFmpeg makes QuickTime movies and pictures and reads the brief's frame sheets back.
It takes the pinned build the demo recorder fetches on first use (`demoEncoder` in `tests/e2e/demoEncoder.ts`),
so only the job that runs the file downloads one,
a computer with no FFmpeg of its own runs it too,
and a failed download fails the file.
The pin has no Windows build, so its tests are skipped there.
It keeps the 5 s default.
