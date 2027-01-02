# The runner calendar

The `pure`, `unit` and `unit-isolated` projects start each Vitest worker's calendar at noon UTC on a mid-month Wednesday.
It moves forward at real speed without changing timers, test limits or the load clock.
The browser, integration and probe projects, and the app and pages in journeys, keep their existing clocks.

A test for a date boundary sets its own date with Vitest's date-only fake timers rather than waiting for the host's calendar.
When a test compares with a native timestamp it cannot set, such as the filesystem's change time, its `beforeEach` returns `useRealTestDate` with that reason.
That case sees the host calendar; the next case returns to the running test date.
The default cannot show an app fault at a day, month or year boundary that no test explicitly exercises.
