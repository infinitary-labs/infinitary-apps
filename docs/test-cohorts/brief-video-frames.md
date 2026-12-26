# The video frames test's FFmpeg

`src/core/orchestrator/briefVideoFrames.integration.test.ts` is an integration file:
the system's FFmpeg, found on the host search path, makes QuickTime movies and pictures and reads the brief's frame sheets back.
`.github/actions/linux-test-tools` installs FFmpeg on Linux runners that lack it, and the file's tests are skipped on a computer without it.
It keeps the 5 s default.
