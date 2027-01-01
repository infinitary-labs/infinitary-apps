# Files that wait elsewhere

A picture or file attached to a card on another screen shows over the card's field as one quiet line for each device that holds some (`FilesElsewhere`,
`files-elsewhere`),
on the card's face and back and in its sheet over a browser page,
as the iPhone's does (`docs/ios.md`,
"Photos that wait here and elsewhere").
The phone tells the computer how many photos wait in each card's field here (`TellPhotosWaiting`,
`PhonePhotosWaiting`):
the whole list at every welcome,
an empty one included,
and again when a count changes.
The fields' photos live with the workspace, so leaving it drops them from the list.
Opening another computer ends the first one's connection before the workspace leaves,
so the first one hears that none wait at the phone's next welcome there.
While a choice held for Undo is still being sent, that connection stays for up to 2 seconds (`PhoneHome.letGo`),
and the first one hears it at once.
A connection with no card fields behind it,
as the one that reads each computer's cards again after Android dropped alerts (`PhoneHome.resync`),
sends no list,
so a photo that waits in the app in the background keeps its line.
From a computer that does not list the `files-waiting-elsewhere` change the phone shows no line, and sends it no list.
`PhoneFilesWaitingTest` checks the words and the list in every order of four events, with and without fields behind the connection, and `CardsDraftsJourney` both against the home's real core.
