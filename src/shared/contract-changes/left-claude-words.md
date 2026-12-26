# Words from outside a moved task left in the Claude client's files

A task that moves to another computer starts a new conversation there and its folder goes with it, while the Claude client's own files of the conversation it left stay, and with them what that conversation held from an integration whose words are kept for a while, such as Google's (`src/shared/outsideWordsSetAside.ts`; docs/task-retention.md, "Words from outside").
`inf:computer:set-aside-words` gains an optional `left`: each task that ran on more than one computer with the Claude sessions it had and when each last ran (`ranAt`), less those a run on the asked computer can open.
The computer keeps when it read one and reads it again only once words in it are due or it ran since.
The computer replaces what is due in its client's files for each one, leaves a session open there to its own pass until it closes, and names those tasks too in `tasks` when a file changed.
A session it holds no files for changes nothing, so a home names one wherever the task may have run.
A home sends `left` only to a computer that lists this change; one without it keeps those words until it is updated, and a delete says so.
A computer whose home is older gets no `left` and keeps them.
