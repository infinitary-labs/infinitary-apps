# One key for a connection and the crew

A key a person types for a connection is an ordinary Secrets entry,
and the connection's own hidden entry names it in the `source` field a given key's copy already carries (`docs/secrets.md`,
"One key for a connection and your crewmates").
No record gains a field,
and every connection's saved file names the same hidden entry it named before.

The first opening after the update gives each typed key kept hidden before its visible secret,
once every connection's file is read.
A step stopped part way repeats at the next opening onto the same secret,
found by its value inside the protected owner.

An older build reads every file as written:
each connection goes on with its hidden entry,
and the visible secrets are rows as any other.
There a key typed again leaves the earlier secret holding the earlier value and a new hidden entry with no `source`,
and Forget on a secret leaves its copies in use,
as that build always did.
The next newer build gives each such entry a visible secret at its opening,
so a secret forgotten in an older build while a connection still used it is listed again.
Forget clears a decision model's and a Live voice source's reference,
and the settings row `forgotten-keys` lists the setting until it gets another key (`SettingsStore.setKeyForgotten`),
so its row goes on saying the key was forgotten.
An older build ignores that row and shows a setting with no key.
A key typed there leaves the setting in the row,
and a newer build passes over a listed setting that names a key again (`KeyPlaces.unkeyed`);
a missing or unreadable row only leaves that line unsaid.
No database migration or saved-data format revision is needed.
