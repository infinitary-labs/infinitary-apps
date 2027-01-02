# A stop that cannot reach its computer says so

A turn finished on another computer could stay shown running while interrupts answered that the task was interrupted.

- A tool answer: `interrupt_crewmate` in `interrupt` mode, when the task's computer is out of reach or updating while its turn still shows running, answers that the task is not stopped yet, names the computer, and says the stop goes once it is back (`stopWaitsWords`).

The fixed first mate context does not grow: the words arrive only in a tool answer when the case happens.
