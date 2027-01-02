# Custom System One decision connections

The computer that runs Decisions keeps approved addresses and prices in `userData/decisions/custom.json`, in a private directory with file mode `0600` where supported.
For a form connection, it holds hidden Secrets references for the headers, or the values themselves on a computer without Secrets.
Disconnect removes the references and forgets the hidden values.
File approval keeps the source path, entry name and fingerprint of the exact definition; header values stay in the connection file.
Changing the address mode, endpoint path, headers, or any other part of a file definition requires approval again.
Previously saved `baseUrl` definitions keep their approval and still append `/systemone`.
If the saved file cannot be read in full, the app starts with any usable rows and refuses changes without replacing the file.
The saved file stays on that computer and is not part of a home move.
A build that supports custom decisions but predates full URLs treats saved `endpointUrl` rows as unrecognized and leaves the file intact.
A newer home shows Auto to an older view when a custom decision model is selected.
