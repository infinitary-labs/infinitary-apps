# A secret use whose program could not load a library

The line in the Secrets journal that ends a use by a signal (`ended`) may carry an optional `libraryNotLoaded` (`docs/secrets.md`, "Why a run failed");
a line saved before it reads as a use without it.
An older build reads past the key,
and a history item never carries it,
so a recovery archive keeps its shape.
On a computer that runs work,
a task's kept receipts (`secret-receipts.json`) may carry it too;
an older build's strict receipt schema skips such a receipt,
so its `status` reads it from the home,
or not at all once the home no longer knows it.
