# A Windows PC that runs work updates by itself

A Windows PC that runs work and lists this change takes the download order (`fm:firstmate:update-download`) with the home's version's own Windows installer and its SHA-256.
It downloads the installer itself, keeps it only when its bytes match, answers `{ restarts: true }`, and once its run let go hands the installer over: the installer replaces the app for that person, and the PC's work entry in Task Scheduler starts the new version, as does any window of the app that was open there.
One that could not get or check the installer answers `fallback`, and changes nothing.
A home on this change sends such a PC the download order and never the update order, since it has no copy of its own to send a Windows PC; a home with no published installer for its version refuses the update.
A PC that does not list this change is never sent either order, and its home's Devices row says to install the newer Infinitary on that PC, as before.
An app open on a Windows PC that runs a home's work leaves following that home's version to this update when the home lists this change.
