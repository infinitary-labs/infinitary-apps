A terminal step's card can carry a second run-terminal-step host action, Fill in iTerm, whose argument adds `fill: true` and names only the step's computers that are Macs listing this change.
The inf:computer:terminal-step order's run can carry `fill: true`: the computer opens a new iTerm window whose zsh prompt holds the step's command, unrun, and answers how it ended as for Run in Terminal.
The home sends a run with `fill` only to a computer that runs work, is a Mac and lists this change; a computer without it would open the ordinary wrapper instead.
A view that does not list this change reads the press as Run in Terminal's shape with an extra field, and shows the button only where it would open, as it does Run in Terminal.
