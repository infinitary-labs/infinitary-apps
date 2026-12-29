The background order can carry `afterGuidance: true` to give Pi's waiting shells a one-second grace without holding the next order.
A shell started while the guidance is still queued gets one second from its own start; `moved` still reports an immediate move.
An older work computer ignores the field and moves the shell at once.
A job exit can carry `appCommand: true` so the home keeps the app reply within the foreground shell's output budget; an older home keeps the ordinary tail.
