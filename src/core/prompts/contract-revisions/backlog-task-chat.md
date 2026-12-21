# A backlog task's chat

The captain asked for the same Chat button other cards have on a backlog task's window, with the chat kept with the task so its crewmate can read it once the task starts, and with chatting never starting the task (issue #1298).
The record's Chat raises a host note under `card-task-chat-<task id>` that the first mate answers; nothing about the task changes.

What changed for the first mate:

- While the task waits in the backlog (`takesBacklogChat`), a reply under that note carries one more clause on its `about:` line: it is the captain's chat about the task before it starts, the first mate answers there, leaves the task where it waits unless the captain asks to start it, and revises its goal with `update_task` when the captain's words change what it should do; the task's crewmate reads the thread in its brief when it starts.

What changed for a crewmate:

- A task whose chat has lines gets one brief section beside the captain's words: the chat card's id, then each line oldest first as `- <who>: <words>`, read with the captain's words above as a refinement of what they want.

Homes: the about line in `FirstmateContext.contextParts`, which is said only under a task's chat card, and `renderTaskChatSection` in the builder's brief.
The fixed context does not grow; the about line grows by about 60 tokens on a reply under a chat card, and the brief by the chat's own lines.
No served sentence is removed or altered.
