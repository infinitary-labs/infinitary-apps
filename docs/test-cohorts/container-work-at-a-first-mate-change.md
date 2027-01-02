# A container's work as the first mate changes

`src/core/homeMove/containerWork.integration.test.ts` runs real git over a real stream:
a first mate steps down on a computer whose one container holds each of five kinds of work, side by side,
or takes the work of that computer's service over,
and each is tried again for every answer after which the container's app stops,
with three later starts of a first mate there after each,
at the run's own priority.
It also removes a computer whose first mate came and left again, for the same kinds and answers.
Each has a budget of 180 s (Mac 45 s for the whole file).

`src/core/core.containersLeft.integration.test.ts` has a budget of 60 s, including both boots:
it starts the whole core twice over one home folder that holds a hand-over's note of a container that stayed.
