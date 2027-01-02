# The Filter sheet's order

The Filter sheet lists the projects with something waiting or working before the quiet ones, in the Mac's order (`docs/project-focus.md`, "Which projects get a pill").
Its rows keep the order and the counts they opened with until the sheet closes, so none moves under a finger.
A sheet brought back before the board is read offers no row, only a spinner, until the first board arrives.
A project archived or removed meanwhile keeps its row, dimmed, and cannot be picked.
Once only one project is left, the sheet stays open with that project dimmed too.
`PhoneProjectFocusTest` replays the Mac's order, and `PhoneScreensTest` holds the open rows still while the board changes.
