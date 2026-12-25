# Your asks on Android

Tasks has the iPhone's switch between Tasks and Your asks on a computer that lists `task-asks-read` (`docs/ios.md`, "Your asks").
It sits beside the search button and stays above an open search, except while the keyboard is up, which leaves a small phone room for little more than the search (`TasksSwitch`, `AsksList.kt`).
Your asks lists, narrows, folds and opens as on the iPhone: `PhoneAskList` holds the rows, and `PhoneSessionAsks` reads them while they show.
Both sides share one search and one pressed tag.

`PhoneAskListTest` replays the Mac board's own reading, `YourAsksTest` draws the switch and the list, and the `tasks-rest` part drives them on the emulators.
