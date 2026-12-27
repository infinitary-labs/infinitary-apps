"Working copies folder": one line under the projects folder's in Settings -> Projects, shown once Add project is open, where the person chooses the folder their tasks work in.
```jsx
<FolderLine words="Tasks work in" folder={{path:"~/Library/Application Support/infinitary/worktrees",custom:false}}/>   // the app's own folder
<FolderLine words="Tasks work in" folder={{path:"/Users/ana/worktrees",custom:true}}/>                                      // a folder she chose
<FolderLine words="Tasks work in" folder={FOLDER} error="/Volumes/Photos is on another disk. Choose a folder on the disk Infinitary's data is on."/>
```
It is the projects folder's line (`ProjectsFolder.prompt.md`) with its own words: the same type, path, "default", buttons, picker, typed path from another computer's window and inline refusal.
Its path wraps where the projects folder's ellipsizes, so the whole of it always shows.
A folder the app refuses is one that is not there, is inside its own data or a project, is a project or a whole disk, is on another disk, or cannot be written to.
A saved choice the app cannot read shows that reason in the same place, with Choose folder and Use default still on.
Never a move of copies already made, and never the words worktree, checkout or userData.
