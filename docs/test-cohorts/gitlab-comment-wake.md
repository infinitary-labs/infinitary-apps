# GitLab comment wake with real git

A GitLab batch merge request's notes are routed by the files each change touches,
read from a real git project at the run's own priority.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/forge/providers/gitlab/commentWake.git.test.ts` | real git for a GitLab batch merge request's notes routed by the files each change touches, at the run's own priority | 5 s default |
