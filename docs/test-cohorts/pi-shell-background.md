# Pi shells moved to the background

`src/core/pi/bashBackground.integration.test.ts` runs the real Pi SDK against a local provider and holds a Bash process while Pi receives a steer, abort or safe stop.
Its tests use the default 5 s budget.
`src/core/placed/placedPiBackground.test.ts` sends a steer from the home to a real Pi shell on a work host and waits for the job's exit to reach the home.
It has a 15 s budget.
