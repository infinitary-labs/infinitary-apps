Adds the request `inf:settings:runbooks:files`, which answers one runbook's files, each with its path and its text, for the in-app viewer.
It reads and changes nothing, and a view may send it to its home like `inf:settings:runbooks:get`.
A home without it refuses the request, so an older home's window keeps the View button that opens a folder.
