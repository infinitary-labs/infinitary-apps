# The Linux git process's real-git test

`src/core/workspace/gitRunner.integration.test.ts` runs real git in one throwaway folder, at the run's own priority.
Its gits run both from the test and through the built process the app starts them from on Linux, forked with Node: one past a SIGINT, and one whose process ends under it.
Its budget is 20 s; on a loaded Linux computer its slowest case takes 0.31 s.
