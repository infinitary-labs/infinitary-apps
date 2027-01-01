# Azure Repos projects and their sign-ins

A project whose origin is an Azure Repos address is stored as plain Git:
`repos.forge_kind = 'git'`; `forge_host` holds whichever host the saving build stamped (`dev.azure.com` for projects saved by earlier builds).
Every reader takes both the Azure kind and the host from the address itself (`hostOf` in `src/core/workspace/repoHosts.ts`),
so the saved row never holds a value a build from before Azure Repos does not know,
and release and alpha installations, which share one data folder, read the same project list (`docs/forge.md`, "Azure DevOps sign-in and projects").
An Azure DevOps sign-in is `forges/<org>.visualstudio.com/sign-in.json` with `kind: "azure"` and the token, in the same shape as every other host's.

A build from before Azure Repos reads the project as a plain Git host:
it opens no pull requests, delivers by pushing its branch as the project already did,
and finds no sign-in for it, so git there uses the person's own sign-in as before.
A build that does not know the sign-in's kind never rewrites or deletes its file.
No migration and no format revision are needed.
