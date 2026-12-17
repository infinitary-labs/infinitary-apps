# A native decision pick may name the Gemini version

The `native` answerer in the `decisions` row may now carry an optional `version`, one of the Gemini versions this build lists.
A home sends it only to a view that lists this change; to a view from before, it sends the pick without the version.
A view from before that writes the setting back writes no version, which means the default version.
