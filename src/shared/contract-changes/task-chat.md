`inf:task:chat` takes a task's id and opens that task's chat card from its record: a host note the first mate answers, raised or reopened under one id per task, while the task stays unstarted.
It answers `{ ok: true, cardId }`, or `{ ok: false, text }` with the refusal for a task that is missing, closed, started, not crew work or not waiting in the backlog.
A view's `ThisMac` says `taskChat` when its home lists this change, and only then offers Chat on a record; an older home has no such request.
