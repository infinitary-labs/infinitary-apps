Adds an optional `taskKeys` boolean to `usageConnectionViewSchema` and `usageConnectionSaveSchema` so a person's reporting connection can opt into attaching `infinitary.task.key` and `infinitary.project.key` on trace spans.
An older window omits `taskKeys`, which leaves the switch off.
An older home omits `taskKeys` in the view and ignores it on save.
