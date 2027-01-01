An entry of the Secrets view may carry `usedBy`, each connection or service that uses the secret through a copy of its own, as `{place, id, name}`; such a copy is no longer an entry of its own.
The Secrets view may carry `missingKeys`, the connections whose typed key was forgotten, as `{place, id}`.
The Secrets action `forget-unused` forgets a secret at the version and revision it names, unless a connection or service still uses it.
A secret in the list a computer that runs work reads from its home may carry `usedBy`, the names of the connections that use it.
A view offers to delete a connection's key with it only where the home sent `usedBy`, so an older home is never sent `forget-unused`.
An older home sends none of these fields, and its rows read as before.
