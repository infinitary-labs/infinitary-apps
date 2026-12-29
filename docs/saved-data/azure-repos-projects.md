# Azure Repos projects and their sign-ins

A project whose origin is an Azure Repos address is stamped `repos.forge_kind = 'azure'` with the organization's host (`<org>.visualstudio.com`) in `forge_host`,
when it is added and at start for a project saved before the kind existed with `git` or none (`docs/forge.md`,
"Azure DevOps sign-in and projects").
An Azure DevOps sign-in is `forges/<org>.visualstudio.com/sign-in.json` with `kind: "azure"` and the token, in the same shape as every other host's.

A build from before the kind reads both and changes neither.
It does not know `azure` as a host kind,
so it shows the project as a host that opens no pull requests,
delivers it by pushing its branch as the project already did,
and finds no sign-in for it:
git there uses the person's own sign-in,
as before the sign-in existed.
Its start leaves the `azure` stamp alone, since it only restamps `git` and unstamped rows, so a newer build finds the project as it left it.
A build that does not know the sign-in's kind never rewrites or deletes its file.
No migration and no format revision are needed.
