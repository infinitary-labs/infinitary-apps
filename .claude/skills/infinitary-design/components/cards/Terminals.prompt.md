The person's own terminals on the stage: a shell on any computer they paired, without leaving the window (the app's `docs/terminals.md`, "Your own terminals").

**Where it sits.**
A shell-held entry on the card stack, like a task record (`CardStack.prompt.md`): one for all terminals, as wide as a card and its full height, never a feed line and never in the top bar.
The message box stays under it, and the card's own corner holds the menu, Maximize and Hide.

**The head** is the tab strip (`../core/TabStrip.prompt.md`), one tab per terminal, then a 26 px `+`.
A tab reads its task's key and title, the project it started in, or its computer, with a number where two would read the same.
With none open the head reads `Terminals`.
Find takes the head's place while it is open, as on every card.

**The terminal** fills the card edge to edge on `--bg-0` in `--font-mono`, with no frame of its own.
A lost link dims it to 0.6.
With personal details hidden, one this window did not open is covered, with `Show terminal` in its middle.

**The line under it** is `--text-sm`, its facts kept apart by space alone: the computer in `--fg-1`, then `Runs as you`, the shell in mono, and only when true what runs, how long keys take and how to leave.
A problem takes the facts' place in `--warn`.
For a terminal in a task's working copy, `Show` and the task's key (ghost) leads back to the task's record.
`Send selection to first mate` (secondary) shows only while something is selected; `End terminal` (ghost) stays last.
A running command turns the line into the question, with `Keep it open` focused and `End terminal` in the danger tone.

**The places** are one list: each computer's name in `--fg-1` at weight 500, its home folder and projects under it, a project's path in mono at the end of its row.
The lit row is `--accent-dim`; the first is lit, so Return is enough.
Its open tasks' working copies come last, each by key and title with its folder in the same mono.
A computer closed to this window gives its reason in place of its rows, and is never lit; so does a task whose work runs in an environment of its own.

**On its way** to a task's working copy the view says so in one line, `--text-sm` in `--fg-3`, and never shows the places or another terminal first.

**The record's Working copy row** (Info tab, after Project and Tags) reads the computer, the folder in `--font-mono` at `--text-xs` in `--fg-3`, `Terminal open` in `--fg-2` only while true, then one ghost button: `Open terminal here` or `Show terminal`.
Where none can open, the reason alone stands there in `--fg-3`.
