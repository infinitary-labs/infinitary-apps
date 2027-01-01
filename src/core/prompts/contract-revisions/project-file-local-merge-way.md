# A project's local merge way

From the request to let a project choose whether a local merge keeps a linear history.
A project now has a local merge way, settable by the first mate or in the repository's own `.infinitary/settings.json`: a merge commit (the default), one squashed commit, or each commit replayed.

`app_change project-settings` now takes `localMergeWay` and says a repository's settings file may set it, so a `localMergeWay` its `fileSettings.settings` names is refused there like the other keys.
The words live in the project-settings action line, its one home; the line grows by about 45 tokens.

- altered, kept: "A repository's own .infinitary/settings.json may set its scope, rigor, requireChecks and workingBranch: a value its fileSettings.settings names is refused here, so propose a change to that file instead, and fileSettings.pending is a change to it that applies only after the captain's Apply in Settings." now reads "A repository's own .infinitary/settings.json may set its scope, rigor, requireChecks, workingBranch and localMergeWay: a value its fileSettings.settings names is refused here, so propose a change to that file instead, and fileSettings.pending is a change to it that applies only after the captain's Apply in Settings." (the project-settings action line)
