A task's view gains the optional `modelSwitch`: a switch of its started work to another model that waits for its crewmate's turn to end, or runs now, with the models by their Settings names.
The request `inf:task:switch-model` asks a switch to a named model or a Difficulty level, or with null keeps the model, ending a switch still waiting.
A view without this change shows no waiting switch and offers no Keep; the switch still runs at the turn's end.
