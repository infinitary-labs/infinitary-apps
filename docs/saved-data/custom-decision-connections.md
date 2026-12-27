# Custom System One decision connections

The computer that runs Decisions keeps approved custom connections in `userData/decisions/custom.json`, in a private directory and a file with mode `0600` where supported.
The file holds the address, optional header values, model prices, and the source of each file-backed approval.
It stays on that computer and is not part of a home move.
Older builds ignore the file.
A newer home shows Auto to an older view when a custom decision model is selected.
