Pi crewmates are told in `crewmateBackendNote` to end the turn or keep working while a background shell job runs, and never poll it with `sleep`, `pgrep` or an until-loop.
The job exit wakes the session with its output, including when a slow app command outlasts the shell's foreground wait (outside issue #2737).
The first mate and the other backends' guidance is unchanged.
