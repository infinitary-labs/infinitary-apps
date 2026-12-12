# A quiet wake is a stall to settle, with the facts of what the turn's work is doing

On December 11 a crewmate started a 22-minute benchmark with `nohup` in a foreground call, then waited with `until ! pgrep -f ...; do sleep 30; done`, whose `pgrep` matched its own shell, so the call could never return.
The first mate answered the one quiet wake "Nothing needed" because the job was expected to take that long.
The captain asked for the long-term fix; the plan's second part, built here, tells the first mate what the turn's work is doing and says a quiet wake is never dismissed on length alone.

What the first mate is now told:

- The `quiet` and `long-turn` wakes name, for each open call, the command it runs (cut to 200 characters, from a shell call's `command` only), and add the task's programs by name, their processor use over the last 10 minutes and the last program to end after living a minute, how long ago. Where no reading of the task's programs reached the home, the wake says nothing of them.
- A new `work-stopped` wake, once per quiet stretch, ten minutes after a program of the task ended while a call was open with no event since and the programs left used under 0.05 of a core, or after the programs that had worked used under 0.05 of a core for ten minutes with the turn quiet that long; never while the task's run waits in its computer's heavy-run line. It says what the call waits on may never end, to look read-only or interrupt and steer, and that a program that only waits on the network can look the same.
- The prompt says a quiet or work-stopped wake is a stall to settle, never dismissed because the job is expected to take that long.

Claude crewmates are told to start a long command with their bash tool's background option, never with `&` or `nohup` in a foreground call, so the app sees the job and wakes them when it ends.

Homes: the facts come from the sampler of the computer that runs the task; an older computer gives none and its wakes are as before. Fixed context grows by about 100 tokens (the one first mate bullet).
