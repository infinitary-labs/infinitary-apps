# Browser gone

`inf:work:browser-event` takes a new event kind, `gone-waiting`, with the wake's once-name and whether the window was closed: a task browser on a computer that runs work went while its crewmate's hand-off card still waited for the captain, which wakes the crewmate once from the home.
A computer that runs work sends `gone-waiting` only to a home that lists this change, so an older home hears nothing and its crewmate is not woken, as before.
