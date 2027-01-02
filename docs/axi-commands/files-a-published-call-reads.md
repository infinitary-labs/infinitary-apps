# Files a published call reads

What some commands are given reaches people outside the app: a card's page, a change's story, a write where the project lives, a feedback report and a share.
Such a command reads a file only from the task's own folders (`containedFolders`) and its working copy,
in every form a flag takes a file,
and refuses any other with exit 1 (`REFUSED`),
saying where to write it instead (`ownFile`,
`src/core/axi/ownFile.ts`).
Another task may have written a file anywhere else, such as the computer's shared temporary folder, and its words would be published as this one's.
The file is judged by its real path, so neither a link nor `..` leads out.

- `publishes` in `APP_TOOL_COMMANDS` marks the verbs: `infinitary-card-axi emit`, every `infinitary-change-axi` verb and `infinitary-forge-axi write`.
  A new verb whose words leave the app is marked too.
- `infinitary-feedback-axi draft` holds its body file to the same rule, and `infinitary-share-axi draft` its folder.
- The folders come with the task's grant (`TaskTools.folders`).
  A grant with none reads no file for these commands.
- A command whose words stay in the app, such as `report` or `progress`, reads a file from anywhere.
- `git commit -F <file>` is git's own, and the app does not see the file it reads.

`ownFile.bounded.test.ts` tries every marked verb, file flag and kind of path.
