# A window reports work Windows has not started

A Windows PC's window may report its work half blocked with the new reason `not-started`: Task Scheduler took the start of the work and keeps it waiting, and the app there could not start the work itself (`workSetupReasonSchema`, `src/shared/workSetup.ts`).
A home gives a Windows PC's row the same reason once the start its window asked for has passed its wait with no run found.
A window sends it only to a home that lists this change; to a home from before it sends `background-off`, whose line says the work cannot start.
A view from before reads `not-started` on a device as `not-reached`, as it reads any reason it does not know.
