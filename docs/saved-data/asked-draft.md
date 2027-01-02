# A draft the person asked for

Two optional fields on a task's delivery record why its pull request is a draft (`docs/forge.md`, "A draft the person asked for" and "A project whose merges need a review"):

- `draftAsked`: the person asked for drafts only, so only their own merge click marks the pull request ready or merges it.
- `reviewDraft.rulesUnread`: why the rules of the branch it goes into could not be read, when that alone made it a draft.

A record without them reads as before.
An older build ignores both: it keeps the draft as the crew's review draft, and its merge follows the project's own settings.
Nothing is migrated, so there is nothing to undo.
