# Pi shells moved to the background

`src/core/pi/bashBackground.integration.test.ts` runs the real Pi SDK against a local provider and holds a Bash process while Pi receives captain guidance, an interrupt or an update's safe stop.
A controlled clock checks both sides of the guidance grace and the safe stop's saved output within the default 5 s test budget.
A held provider reply lets guidance arrive before a shell starts and checks that the shell gets the grace but the next shell, started after Pi reads the guidance, does not.
`src/core/placed/placedPiBackground.test.ts` sends captain guidance from the home to a real Pi shell on a work host and waits for the job's exit to reach the home.
It has a 15 s budget.
`src/core/axi/piAppCommandJobs.integration.test.ts` uses the shipped launcher and the real command process to check duplicate refusal and the original job's full browser reply.
It checks that switching from Pi to Claude clears a due reply when Claude reads input, both at home and on a work host, including after Interrupt leaves a saved reply unanswered.
