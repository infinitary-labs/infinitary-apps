# Custom System One decision connections

The computer that runs Decisions keeps approved custom connections in `userData/decisions/custom.json`, in a private directory and a file with mode `0600` where supported.
The file holds the address and model prices.
For a form connection, it holds hidden Secrets references for the headers, or the values themselves on a computer without Secrets.
Disconnect removes the references and forgets the hidden values.
For a file connection, the approval holds the source path, entry name and a fingerprint of the exact definition.
Header values stay in the connection file.
Any definition change, including a header value change, requires approval again.
If the saved file cannot be read in full, the app starts with any usable rows and refuses changes without replacing the file.
It stays on that computer and is not part of a home move.
Older builds ignore the file.
A newer home shows Auto to an older view when a custom decision model is selected.
